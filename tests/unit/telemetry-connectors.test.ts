import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeDb } from '../../src/core/db';
import { probeNodeTarget } from '../../src/core/telemetry/server/connectors/active-probe';
import {
  collectGlancesMetrics,
  type GlancesNodeBinding,
} from '../../src/core/telemetry/server/connectors/glances';
import {
  collectPortainerMetrics,
  type PortainerNodeBinding,
} from '../../src/core/telemetry/server/connectors/portainer';
import {
  collectLiveTelemetryBatch,
  testTelemetrySourceById,
} from '../../src/core/telemetry/server/poller';
import {
  createTelemetrySource,
  getRawTelemetrySourceById,
  type RawTelemetrySource,
} from '../../src/core/telemetry/server/sources-store';
import type { TelemetrySourcePublic } from '../../src/core/telemetry/types';
import type { TopologySchema } from '../../src/core/telemetry/types';

interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
}

interface HttpMock {
  baseUrl: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

interface TcpMock {
  port: number;
  close: () => Promise<void>;
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`);
  }
  return value;
}

function first<T>(items: readonly T[], label: string): T {
  const value = items[0];
  if (value === undefined) throw new Error(`Expected ${label} to contain at least one entry`);
  return value;
}

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function requestPath(request: IncomingMessage): string {
  return new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
}

let tmpDir = '';
let databaseFile = '';
const mockClosers: Array<() => Promise<void>> = [];

async function startHttpMock(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<HttpMock> {
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method ?? 'GET',
      path: request.url ?? '/',
      headers: request.headers,
    });
    handler(request, response);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('HTTP mock did not bind to a TCP port');
  }

  const close = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });

  mockClosers.push(close);
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests, close };
}

async function startTcpMock(): Promise<TcpMock> {
  const sockets = new Set<Socket>();
  const server: TcpServer = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('TCP mock did not bind to a TCP port');
  }

  const close = (): Promise<void> =>
    new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });

  mockClosers.push(close);
  return { port: address.port, close };
}

async function createGlancesSource(baseUrl: string): Promise<TelemetrySourcePublic> {
  return createTelemetrySource(
    {
      name: `Glances ${randomUUID().slice(0, 8)}`,
      kind: 'glances',
      pollIntervalSec: 30,
      config: { baseUrl },
    },
    null,
  );
}

async function createPortainerSource(baseUrl: string): Promise<TelemetrySourcePublic> {
  return createTelemetrySource(
    {
      name: `Portainer ${randomUUID().slice(0, 8)}`,
      kind: 'portainer',
      pollIntervalSec: 30,
      config: { baseUrl },
      secret: '${PORTAINER_API_KEY}',
    },
    null,
  );
}

async function readRawSource(id: string): Promise<RawTelemetrySource> {
  return requireValue(await getRawTelemetrySourceById(id), `raw source ${id}`);
}

beforeEach(async () => {
  tmpDir = path.join(os.tmpdir(), `isopulse-connectors-${randomUUID()}`);
  databaseFile = path.join(tmpDir, 'isopulse.db');
  process.env.ISOPULSE_DB_FILE = databaseFile;
  process.env.ISOPULSE_ALLOW_PRIVATE_PROBES = 'true';
  process.env.PORTAINER_API_KEY = 'portainer-test-key-123';
  delete process.env.ISOPULSE_PROBE_ALLOWLIST;
});

afterEach(async () => {
  const closers = mockClosers.splice(0, mockClosers.length);
  await Promise.all(closers.map((close) => close()));
  closeDb();
  if (tmpDir.length > 0) {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

describe('active probe connector', () => {
  it('reports healthy, latency and measured origin for an HTTP 200 target', async () => {
    const mock = await startHttpMock((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('ok');
    });

    const update = await probeNodeTarget(
      { nodeId: 'probe-node-ok', probe: { url: `${mock.baseUrl}/health` } },
      'probe-source',
    );

    expect(update.nodeId).toBe('probe-node-ok');
    expect(update.status).toBe('healthy');
    expect(update.origin).toBe('measured');
    expect(typeof update.latencyMs).toBe('number');
    expect(requireValue(update.latencyMs, 'latencyMs')).toBeGreaterThanOrEqual(0);
    expect(requireValue(update.metadata, 'probe metadata').probeTarget).toBe(
      `${mock.baseUrl}/health`,
    );
    expect(update.metadata?.probeLatencyMs).toBe(update.latencyMs);
  });

  it('reports down for an HTTP 500 target', async () => {
    const mock = await startHttpMock((_request, response) => {
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end('boom');
    });

    const update = await probeNodeTarget(
      { nodeId: 'probe-node-err', probe: { url: `${mock.baseUrl}/health` } },
      'probe-source',
    );

    expect(update.status).toBe('down');
    expect(update.origin).toBe('measured');
  });

  it('reports healthy for an open TCP port and down for a refused one', async () => {
    const openMock = await startTcpMock();
    const openUpdate = await probeNodeTarget(
      { nodeId: 'probe-tcp-open', probe: { url: `tcp://127.0.0.1:${openMock.port}` } },
      'probe-source',
    );
    expect(openUpdate.status).toBe('healthy');
    expect(openUpdate.origin).toBe('measured');

    const closedMock = await startTcpMock();
    const closedPort = closedMock.port;
    await closedMock.close();

    const refusedUpdate = await probeNodeTarget(
      { nodeId: 'probe-tcp-closed', probe: { url: `tcp://127.0.0.1:${closedPort}` } },
      'probe-source',
    );
    expect(refusedUpdate.status).toBe('down');
    expect(refusedUpdate.origin).toBe('measured');
  });
});

describe('glances connector', () => {
  it('reads CPU, memory, disk, network and container metrics from API v4', async () => {
    const mock = await startHttpMock((request, response) => {
      switch (requestPath(request)) {
        case '/api/4/quicklook':
          sendJson(response, { cpu: 37.4, mem: 61.2 });
          return;
        case '/api/4/fs':
          sendJson(response, [{ mnt_point: '/', percent: 72.5 }]);
          return;
        case '/api/4/network':
          sendJson(response, [
            { interface_name: 'lo', rx: 999_999, tx: 999_999 },
            { interface_name: 'eth0', rx: 125_000, tx: 50_000 },
          ]);
          return;
        case '/api/4/containers':
          sendJson(response, [
            { name: '/web', status: 'running' },
            { name: '/db', status: 'exited' },
          ]);
          return;
        default:
          sendJson(response, { error: 'not found' }, 404);
      }
    });

    const source = await createGlancesSource(mock.baseUrl);
    const raw = await readRawSource(source.id);
    const bindings: GlancesNodeBinding[] = [{ nodeId: 'glances-node', containerName: 'web' }];

    const updates = await collectGlancesMetrics(raw, bindings);
    expect(updates).toHaveLength(1);

    const update = first(updates, 'glances updates');
    const metadata = requireValue(update.metadata, 'glances metadata');
    expect(update.nodeId).toBe('glances-node');
    expect(update.status).toBe('healthy');
    expect(update.origin).toBe('measured');
    expect(update.sourceId).toBe(source.id);
    expect(update.cpu).toBe(37.4);
    expect(metadata.apiVersion).toBe(4);
    expect(metadata.memPct).toBe(61.2);
    expect(metadata.diskPct).toBe(72.5);
    expect(metadata.netRxKbps).toBe(1000);
    expect(metadata.netTxKbps).toBe(400);
    expect(metadata.containerState).toBe('running');

    const testResult = requireValue(
      await testTelemetrySourceById(source.id),
      'glances test result',
    );
    expect(testResult.ok).toBe(true);
    expect(testResult.status).toBe('ok');
    expect(testResult.details?.apiVersion).toBe(4);
    expect(testResult.details?.containers).toBe(2);
  });

  it('falls back to API v3 when the v4 quicklook endpoint is unavailable', async () => {
    const mock = await startHttpMock((request, response) => {
      const pathname = requestPath(request);
      if (pathname.startsWith('/api/4/')) {
        sendJson(response, { error: 'v4 unavailable' }, 404);
        return;
      }
      switch (pathname) {
        case '/api/3/quicklook':
          sendJson(response, { cpu: { total: 55 }, memory: { percent: 70 } });
          return;
        case '/api/3/fs':
          sendJson(response, [{ mountpoint: '/', used: 50, size: 100 }]);
          return;
        case '/api/3/network':
          sendJson(response, [{ name: 'eth0', rx_rate: 10_000, tx_rate: 2000 }]);
          return;
        default:
          sendJson(response, { error: 'not found' }, 404);
      }
    });

    const source = await createGlancesSource(mock.baseUrl);
    const raw = await readRawSource(source.id);
    const updates = await collectGlancesMetrics(raw, [{ nodeId: 'glances-v3-node' }]);
    expect(updates).toHaveLength(1);

    const update = first(updates, 'glances v3 updates');
    const metadata = requireValue(update.metadata, 'glances v3 metadata');
    expect(metadata.apiVersion).toBe(3);
    expect(update.cpu).toBe(55);
    expect(metadata.memPct).toBe(70);
    expect(metadata.diskPct).toBe(50);
    expect(metadata.netRxKbps).toBe(80);
    expect(metadata.netTxKbps).toBe(16);
    expect(update.status).toBe('healthy');

    const v4Probes = mock.requests.filter((entry) => entry.path.startsWith('/api/4/'));
    expect(v4Probes.length).toBeGreaterThan(0);
  });
});

describe('portainer connector', () => {
  it('maps Swarm replicas to healthy, degraded and down plus replica metadata', async () => {
    const apiKey = 'portainer-test-key-123';
    const recordedKeys: string[] = [];

    const mock = await startHttpMock((request, response) => {
      const headerKey = request.headers['x-api-key'];
      recordedKeys.push(typeof headerKey === 'string' ? headerKey : '');
      if (headerKey !== apiKey) {
        sendJson(response, { error: 'unauthorized' }, 401);
        return;
      }

      const pathname = requestPath(request);
      switch (pathname) {
        case '/api/endpoints':
          sendJson(response, [{ Id: 1, Name: 'docker-prod', Type: 1, Status: 1 }]);
          return;
        case '/api/endpoints/1/docker/services':
          sendJson(response, [
            {
              ID: 'svc-web',
              Spec: {
                Name: 'web',
                TaskTemplate: { ContainerSpec: { Image: 'nginx:1.27' } },
                Mode: { Replicated: { Replicas: 2 } },
              },
            },
            {
              ID: 'svc-api',
              Spec: {
                Name: 'api',
                TaskTemplate: { ContainerSpec: { Image: 'api:9' } },
                Mode: { Replicated: { Replicas: 2 } },
              },
            },
            {
              ID: 'svc-worker',
              Spec: {
                Name: 'worker',
                TaskTemplate: { ContainerSpec: { Image: 'worker:3' } },
                Mode: { Replicated: { Replicas: 2 } },
              },
            },
          ]);
          return;
        case '/api/endpoints/1/docker/tasks':
          sendJson(response, [
            { ServiceID: 'svc-web', Status: { State: 'running' } },
            { ServiceID: 'svc-web', Status: { State: 'running' } },
            { ServiceID: 'svc-api', Status: { State: 'running' } },
            { ServiceID: 'svc-api', Status: { State: 'pending' } },
            { ServiceID: 'svc-worker', Status: { State: 'rejected' } },
          ]);
          return;
        case '/api/endpoints/1/docker/containers/json':
          sendJson(response, []);
          return;
        default:
          sendJson(response, { error: 'not found' }, 404);
      }
    });

    const source = await createPortainerSource(mock.baseUrl);
    const raw = await readRawSource(source.id);
    const bindings: PortainerNodeBinding[] = [
      { nodeId: 'swarm-web', serviceName: 'web' },
      { nodeId: 'swarm-api', serviceName: 'api' },
      { nodeId: 'swarm-worker', serviceName: 'worker' },
    ];

    const updates = await collectPortainerMetrics(raw, bindings);
    expect(updates).toHaveLength(3);

    const byNode = new Map(updates.map((update) => [update.nodeId, update]));

    const webUpdate = requireValue(byNode.get('swarm-web'), 'web update');
    expect(webUpdate.status).toBe('healthy');
    expect(webUpdate.origin).toBe('measured');
    expect(webUpdate.metadata?.replicas).toBe('2/2');
    expect(webUpdate.metadata?.runtime).toBe('swarm');
    expect(webUpdate.metadata?.image).toBe('nginx:1.27');

    const apiUpdate = requireValue(byNode.get('swarm-api'), 'api update');
    expect(apiUpdate.status).toBe('degraded');
    expect(apiUpdate.metadata?.replicas).toBe('1/2');

    const workerUpdate = requireValue(byNode.get('swarm-worker'), 'worker update');
    expect(workerUpdate.status).toBe('down');
    expect(workerUpdate.metadata?.replicas).toBe('0/2');

    expect(recordedKeys.length).toBeGreaterThan(0);
    expect(recordedKeys.every((key) => key === apiKey)).toBe(true);

    const testResult = requireValue(
      await testTelemetrySourceById(source.id),
      'portainer test result',
    );
    expect(testResult.ok).toBe(true);
    expect(testResult.details?.endpointId).toBe(1);
    expect(testResult.details?.services).toBe(3);
  });
});

describe('live telemetry poller', () => {
  it('emits measured nodes, heartbeat edges without fake RPS and caches per TTL', async () => {
    const mock = await startHttpMock((request, response) => {
      switch (requestPath(request)) {
        case '/api/4/quicklook':
          sendJson(response, { cpu: 21, mem: 44 });
          return;
        case '/api/4/fs':
          sendJson(response, [{ mnt_point: '/', percent: 30 }]);
          return;
        case '/api/4/network':
          sendJson(response, [{ interface_name: 'eth0', rx: 12_500, tx: 2500 }]);
          return;
        default:
          sendJson(response, { error: 'not found' }, 404);
      }
    });

    const source = await createGlancesSource(mock.baseUrl);
    const topology: TopologySchema = {
      groups: [],
      nodes: [
        {
          id: 'poll-node-a',
          label: 'POLL-A',
          type: 'server',
          groupId: 'core',
          position: [0, 0],
          telemetry: { glances: { sourceId: source.id } },
        },
        {
          id: 'poll-node-b',
          label: 'POLL-B',
          type: 'server',
          groupId: 'core',
          position: [1, 0],
          telemetry: { glances: { sourceId: source.id } },
        },
      ],
      edges: [{ id: 'poll-edge-a-b', from: 'poll-node-a', to: 'poll-node-b' }],
    };

    const firstBatch = await collectLiveTelemetryBatch(topology);
    const firstNodes = requireValue(firstBatch.nodes, 'first batch nodes');
    expect(firstNodes).toHaveLength(2);
    expect(firstNodes.every((update) => update.origin === 'measured')).toBe(true);
    expect(firstNodes.every((update) => update.status === 'healthy')).toBe(true);

    const firstEdges = requireValue(firstBatch.edges, 'first batch edges');
    expect(firstEdges).toHaveLength(1);
    const heartbeat = first(firstEdges, 'heartbeat edges');
    expect(heartbeat.edgeId).toBe('poll-edge-a-b');
    expect(heartbeat.origin).toBe('heartbeat');
    expect(heartbeat.sourceId).toBe('topology-heartbeat');
    expect(heartbeat.rps).toBe(0);
    expect(heartbeat.errorRate).toBe(0);

    const requestCountAfterFirstPoll = mock.requests.length;
    expect(requestCountAfterFirstPoll).toBeGreaterThan(0);

    const secondBatch = await collectLiveTelemetryBatch(topology);
    expect(requireValue(secondBatch.nodes, 'second batch nodes')).toHaveLength(2);
    expect(mock.requests.length).toBe(requestCountAfterFirstPoll);
  });
});
