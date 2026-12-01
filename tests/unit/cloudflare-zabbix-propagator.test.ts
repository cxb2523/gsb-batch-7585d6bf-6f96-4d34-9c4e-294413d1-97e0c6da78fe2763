import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: async (hostname: string) => {
    if (hostname === 'unresolvable.invalid') {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: 'ENOTFOUND',
      });
    }
    return [{ address: '93.184.216.34', family: 4 }];
  },
}));

import {
  collectCloudflareMetrics,
  testCloudflareSource,
  type CloudflareNodeBinding,
} from '../../src/core/telemetry/server/connectors/cloudflare';
import {
  collectZabbixMetrics,
  discoverZabbixHosts,
  type ZabbixNodeBinding,
} from '../../src/core/telemetry/server/connectors/zabbix';
import { propagateGraphTelemetry } from '../../src/core/telemetry/propagator';
import type { RawTelemetrySource } from '../../src/core/telemetry/server/sources-store';
import type { NodeMetricUpdate, NodeType, TopologySchema } from '../../src/core/telemetry/types';

const CLOUDFLARE_TOKEN = 'cloudflare-test-token-123';
const ZABBIX_TOKEN = 'zabbix-test-token-123';

const MANAGED_ENV_KEYS = [
  'CLOUDFLARE_TEST_TOKEN',
  'ZABBIX_TEST_TOKEN',
  'ISOPULSE_ALLOW_PRIVATE_PROBES',
  'ISOPULSE_PROBE_ALLOWLIST',
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

type FetchHandler = (call: FetchCall) => Response | Promise<Response>;

const originalFetch = globalThis.fetch;
let fetchCalls: FetchCall[] = [];
let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`);
  }
  return value;
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  const record: Record<string, string> = {};
  if (headers === undefined) return record;

  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      record[key.toLowerCase()] = value;
    });
    return record;
  }

  if (Array.isArray(headers)) {
    for (const [key, value] of headers) record[key.toLowerCase()] = value;
    return record;
  }

  for (const [key, value] of Object.entries(headers)) record[key.toLowerCase()] = value;
  return record;
}

function installFetchMock(handler: FetchHandler): void {
  fetchCalls = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call: FetchCall = {
      url,
      method: init?.method ?? 'GET',
      headers: headerRecord(init?.headers),
      body: typeof init?.body === 'string' ? init.body : null,
    };
    fetchCalls.push(call);
    return handler(call);
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function parseJsonBody(call: FetchCall): Record<string, unknown> {
  if (call.body === null) throw new Error(`Expected a request body for ${call.url}`);
  const parsed: unknown = JSON.parse(call.body);
  if (!isRecord(parsed)) {
    throw new Error(`Expected ${call.url} to receive a JSON object`);
  }
  return parsed;
}

function createCloudflareSource(
  id: string,
  config: Record<string, string | number | boolean>,
): RawTelemetrySource {
  return {
    id,
    name: `Cloudflare ${id}`,
    kind: 'cloudflare',
    enabled: true,
    pollIntervalSec: 30,
    config,
    storedSecret: 'env:CLOUDFLARE_TEST_TOKEN',
    lastStatus: null,
    lastError: null,
    lastCheckedAt: null,
  };
}

function createZabbixSource(id: string, baseUrl: string): RawTelemetrySource {
  return {
    id,
    name: `Zabbix ${id}`,
    kind: 'zabbix',
    enabled: true,
    pollIntervalSec: 30,
    config: { baseUrl },
    storedSecret: 'env:ZABBIX_TEST_TOKEN',
    lastStatus: null,
    lastError: null,
    lastCheckedAt: null,
  };
}

interface CloudflareSum {
  requests: number;
  cachedRequests: number;
  threats: number;
  status4xx: number;
  status5xx: number;
}

function cloudflarePayload(
  dataset: 'httpRequests1mGroups' | 'httpRequests1hGroups',
  sum: CloudflareSum,
): unknown {
  return {
    data: {
      viewer: {
        zones: [
          {
            [dataset]: [
              {
                sum: {
                  requests: sum.requests,
                  cachedRequests: sum.cachedRequests,
                  threats: sum.threats,
                  responseStatusMap: [
                    {
                      edgeResponseStatus: 200,
                      requests: sum.requests - sum.status4xx - sum.status5xx,
                    },
                    { edgeResponseStatus: 404, requests: sum.status4xx },
                    { edgeResponseStatus: 502, requests: sum.status5xx },
                  ],
                },
              },
            ],
          },
        ],
      },
    },
  };
}

function cloudflareEmptyPayload(dataset: 'httpRequests1mGroups' | 'httpRequests1hGroups'): unknown {
  return { data: { viewer: { zones: [{ [dataset]: [] }] } } };
}

function cloudflareGraphQlHandler(
  sum: CloudflareSum,
  queries: string[],
  dataset: 'httpRequests1mGroups' | 'httpRequests1hGroups',
): FetchHandler {
  return (call) => {
    const body = parseJsonBody(call);
    const query = typeof body.query === 'string' ? body.query : '';
    queries.push(query);
    if (query.includes('httpRequests1hGroups')) {
      return jsonResponse(cloudflareEmptyPayload('httpRequests1hGroups'));
    }
    return jsonResponse(cloudflarePayload(dataset, sum));
  };
}

function node(
  id: string,
  type: NodeType,
  position: [number, number] = [0, 0],
): TopologySchema['nodes'][number] {
  return { id, label: id.toUpperCase(), type, groupId: 'core', position };
}

function nodeUpdate(nodeId: string, overrides: Partial<NodeMetricUpdate> = {}): NodeMetricUpdate {
  return {
    nodeId,
    status: 'healthy',
    sourceId: 'test-source',
    origin: 'measured',
    timestamp: 1000,
    ...overrides,
  };
}

beforeEach(() => {
  envSnapshot = {};
  for (const key of MANAGED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) envSnapshot[key] = value;
  }
  process.env.CLOUDFLARE_TEST_TOKEN = CLOUDFLARE_TOKEN;
  process.env.ZABBIX_TEST_TOKEN = ZABBIX_TOKEN;
  process.env.ISOPULSE_ALLOW_PRIVATE_PROBES = 'true';
  delete process.env.ISOPULSE_PROBE_ALLOWLIST;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  fetchCalls = [];
  vi.restoreAllMocks();

  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
    const value = envSnapshot[key];
    if (value !== undefined) process.env[key] = value;
  }
  envSnapshot = {};
});

describe('CloudflareConnector', () => {
  it('parses 1m aggregates into RPS, cache hit, origin RPS and error rate without PII fields', async () => {
    const queries: string[] = [];
    installFetchMock(
      cloudflareGraphQlHandler(
        { requests: 6000, cachedRequests: 4800, threats: 3, status4xx: 240, status5xx: 120 },
        queries,
        'httpRequests1mGroups',
      ),
    );

    const source = createCloudflareSource('cf-aggregate', { zoneTag: 'zone-abc' });
    const bindings: CloudflareNodeBinding[] = [{ nodeId: 'edge-cf' }];
    const updates = await collectCloudflareMetrics(source, bindings);

    expect(updates).toHaveLength(1);
    const update = requireValue(updates[0], 'cloudflare update');
    expect(update.nodeId).toBe('edge-cf');
    expect(update.status).toBe('healthy');
    expect(update.origin).toBe('measured');
    expect(update.sourceId).toBe(source.id);
    expect(update.rps).toBe(10);
    expect(update.errorRate).toBe(0.02);

    const metadata = requireValue(update.metadata, 'cloudflare metadata');
    expect(metadata.edgeRps).toBe(10);
    expect(metadata.originRps).toBe(2);
    expect(metadata.cacheHitPct).toBe(80);
    expect(metadata.status4xx).toBe(240);
    expect(metadata.status5xx).toBe(120);
    expect(metadata.threats).toBe(3);
    expect(metadata.planFallback).toBe(0);

    expect(queries).toHaveLength(1);
    const query = requireValue(queries[0], 'GraphQL query');
    expect(query).toContain('httpRequests1mGroups');
    expect(query).not.toContain('clientIP');
    expect(query).not.toContain('clientRequestUserAgent');

    expect(fetchCalls).toHaveLength(1);
    const request = requireValue(fetchCalls[0], 'cloudflare request');
    expect(request.headers.authorization).toBe(`Bearer ${CLOUDFLARE_TOKEN}`);
  });

  it('falls back to the hourly dataset when the 1m dataset is empty and marks planFallback', async () => {
    const queries: string[] = [];
    installFetchMock((call) => {
      const body = parseJsonBody(call);
      const query = typeof body.query === 'string' ? body.query : '';
      queries.push(query);
      if (query.includes('httpRequests1mGroups')) {
        return jsonResponse(cloudflareEmptyPayload('httpRequests1mGroups'));
      }
      return jsonResponse(
        cloudflarePayload('httpRequests1hGroups', {
          requests: 7200,
          cachedRequests: 3600,
          threats: 0,
          status4xx: 0,
          status5xx: 0,
        }),
      );
    });

    const source = createCloudflareSource('cf-fallback-empty', { zoneTag: 'zone-free' });
    const updates = await collectCloudflareMetrics(source, [{ nodeId: 'edge-free' }]);

    const update = requireValue(updates[0], 'fallback update');
    expect(update.status).toBe('healthy');
    expect(update.rps).toBe(2);
    expect(update.metadata?.planFallback).toBe(1);
    expect(update.metadata?.cacheHitPct).toBe(50);
    expect(update.metadata?.originRps).toBe(1);
    expect(queries).toHaveLength(2);
    expect(requireValue(queries[0], 'first query')).toContain('httpRequests1mGroups');
    expect(requireValue(queries[1], 'second query')).toContain('httpRequests1hGroups');
  });

  it('falls back to the hourly dataset when the 1m dataset is unauthorized', async () => {
    const queries: string[] = [];
    installFetchMock((call) => {
      const body = parseJsonBody(call);
      const query = typeof body.query === 'string' ? body.query : '';
      queries.push(query);
      if (query.includes('httpRequests1mGroups')) {
        return jsonResponse({ errors: [{ message: 'not authorized for httpRequests1mGroups' }] });
      }
      return jsonResponse(
        cloudflarePayload('httpRequests1hGroups', {
          requests: 3600,
          cachedRequests: 1800,
          threats: 1,
          status4xx: 0,
          status5xx: 0,
        }),
      );
    });

    const source = createCloudflareSource('cf-fallback-auth', { zoneTag: 'zone-auth' });
    const updates = await collectCloudflareMetrics(source, [{ nodeId: 'edge-auth' }]);

    const update = requireValue(updates[0], 'authorized fallback update');
    expect(update.status).toBe('healthy');
    expect(update.metadata?.planFallback).toBe(1);
    expect(queries).toHaveLength(2);
  });

  it('maps 5xx rates to degraded at 5% and down at 25%', async () => {
    const degradedQueries: string[] = [];
    installFetchMock(
      cloudflareGraphQlHandler(
        { requests: 1000, cachedRequests: 0, threats: 0, status4xx: 0, status5xx: 60 },
        degradedQueries,
        'httpRequests1mGroups',
      ),
    );
    const degradedSource = createCloudflareSource('cf-degraded', { zoneTag: 'zone-degraded' });
    const degradedUpdates = await collectCloudflareMetrics(degradedSource, [
      { nodeId: 'edge-degraded' },
    ]);
    const degraded = requireValue(degradedUpdates[0], 'degraded update');
    expect(degraded.errorRate).toBe(0.06);
    expect(degraded.status).toBe('degraded');

    const downQueries: string[] = [];
    installFetchMock(
      cloudflareGraphQlHandler(
        { requests: 1000, cachedRequests: 0, threats: 0, status4xx: 0, status5xx: 300 },
        downQueries,
        'httpRequests1mGroups',
      ),
    );
    const downSource = createCloudflareSource('cf-down', { zoneTag: 'zone-down' });
    const downUpdates = await collectCloudflareMetrics(downSource, [{ nodeId: 'edge-down' }]);
    const down = requireValue(downUpdates[0], 'down update');
    expect(down.errorRate).toBe(0.3);
    expect(down.status).toBe('down');
  });

  it('degrades a healthy zone when the load-balancer pool is unhealthy', async () => {
    const source = createCloudflareSource('cf-lb', {
      zoneTag: 'zone-lb',
      accountId: 'account-1',
    });
    installFetchMock((call) => {
      if (call.url.includes('/load_balancers/pools/pool-1/health')) {
        return jsonResponse({ success: true, result: { healthy: false } });
      }
      return jsonResponse(
        cloudflarePayload('httpRequests1mGroups', {
          requests: 1000,
          cachedRequests: 900,
          threats: 0,
          status4xx: 0,
          status5xx: 10,
        }),
      );
    });

    const updates = await collectCloudflareMetrics(source, [
      { nodeId: 'edge-lb', lbPoolId: 'pool-1' },
    ]);
    const update = requireValue(updates[0], 'lb update');
    expect(update.status).toBe('degraded');
    expect(update.metadata?.lbPoolHealthy).toBe(0);
    expect(fetchCalls).toHaveLength(2);
  });

  it('returns an ok test result with formatted RPS and cache HIT message', async () => {
    installFetchMock(
      cloudflareGraphQlHandler(
        { requests: 600, cachedRequests: 300, threats: 0, status4xx: 0, status5xx: 0 },
        [],
        'httpRequests1mGroups',
      ),
    );

    const source = createCloudflareSource('cf-test-result', { zoneTag: 'zone-test' });
    const result = await testCloudflareSource(source);

    expect(result.ok).toBe(true);
    expect(result.status).toBe('ok');
    expect(result.message).toBe('OK · Zone zone-test · 1.0 RPS · 50% cache HIT');
    expect(result.details?.zoneTag).toBe('zone-test');
    expect(result.details?.requests).toBe(600);
    expect(result.details?.rps).toBe(1);
    expect(result.details?.cacheHitPct).toBe(50);
    expect(result.details?.planFallback).toBe(false);
  });
});

interface ZabbixHostRow {
  hostid: string;
  host: string;
  name?: string;
  available?: string;
}

interface ZabbixItemRow {
  hostid: string;
  key_: string;
  lastvalue: string;
  units?: string;
}

interface ZabbixTriggerRow {
  priority: number;
  description: string;
  hosts: Array<{ hostid: string }>;
}

function zabbixRpcResult(result: unknown): Response {
  return jsonResponse({ jsonrpc: '2.0', id: 1, result });
}

function zabbixRpcError(code: number, message: string, detail: string): Response {
  return jsonResponse({ jsonrpc: '2.0', id: 1, error: { code, message, data: detail } });
}

function rpcMethod(call: FetchCall): string {
  const body = parseJsonBody(call);
  return typeof body.method === 'string' ? body.method : '';
}

describe('ZabbixConnector', () => {
  it('authenticates Zabbix 7.x with an Authorization Bearer header on the first try', async () => {
    const hosts: ZabbixHostRow[] = [
      { hostid: '101', host: 'web-01', name: 'Web 01', available: '1' },
    ];
    installFetchMock((call) => {
      if (rpcMethod(call) !== 'host.get') return zabbixRpcResult([]);
      return zabbixRpcResult(hosts);
    });

    const source = createZabbixSource('zbx-bearer', 'https://zabbix.example.net');
    const discovered = await discoverZabbixHosts(source);

    expect(discovered).toEqual([
      { hostId: '101', host: 'web-01', name: 'Web 01', available: true },
    ]);
    expect(fetchCalls).toHaveLength(1);

    const call = requireValue(fetchCalls[0], 'bearer call');
    expect(call.headers.authorization).toBe(`Bearer ${ZABBIX_TOKEN}`);
    expect(parseJsonBody(call).auth).toBeUndefined();
    expect(call.url).toBe('https://zabbix.example.net/api_jsonrpc.php');
  });

  it('retries with the legacy auth body when Bearer returns an auth error (Zabbix 6.x)', async () => {
    let bearerAttempts = 0;
    installFetchMock((call) => {
      if (call.headers.authorization === `Bearer ${ZABBIX_TOKEN}`) {
        bearerAttempts += 1;
        return zabbixRpcError(-32602, 'Invalid params.', 'Session terminated, re-login, please.');
      }
      return zabbixRpcResult([{ hostid: '202', host: 'db-01', name: 'DB 01', available: '1' }]);
    });

    const source = createZabbixSource('zbx-body-auth', 'https://zabbix6.example.net');
    const discovered = await discoverZabbixHosts(source);

    expect(discovered).toHaveLength(1);
    expect(requireValue(discovered[0], 'legacy host').hostId).toBe('202');
    expect(bearerAttempts).toBe(1);
    expect(fetchCalls).toHaveLength(2);

    const bodyCall = requireValue(fetchCalls[1], 'legacy call');
    expect(bodyCall.headers.authorization).toBeUndefined();
    expect(parseJsonBody(bodyCall).auth).toBe(ZABBIX_TOKEN);
  });

  it('discovers hosts with ids, names and availability flags', async () => {
    installFetchMock(() =>
      zabbixRpcResult([
        { hostid: '301', host: 'api-01', name: 'API 01', available: '1' },
        { hostid: '302', host: 'api-02', name: 'API 02', available: '2' },
        { hostid: '303', host: 'legacy-03', available: '0' },
      ]),
    );

    const source = createZabbixSource('zbx-discovery', 'https://zabbix.example.org');
    const discovered = await discoverZabbixHosts(source);

    expect(discovered).toEqual([
      { hostId: '301', host: 'api-01', name: 'API 01', available: true },
      { hostId: '302', host: 'api-02', name: 'API 02', available: false },
      { hostId: '303', host: 'legacy-03', name: 'legacy-03', available: false },
    ]);
  });

  it('maps CPU, RAM and network items plus active triggers to node status', async () => {
    const items: ZabbixItemRow[] = [
      { hostid: '401', key_: 'system.cpu.util', lastvalue: '42.5', units: '%' },
      { hostid: '401', key_: 'vm.memory.size[pused]', lastvalue: '63.2', units: '%' },
      { hostid: '401', key_: 'net.if.in[eth0]', lastvalue: '125000', units: 'B' },
      { hostid: '401', key_: 'net.if.in[lo]', lastvalue: '999999', units: 'B' },
      { hostid: '401', key_: 'net.if.out[eth0]', lastvalue: '50000', units: 'B' },
      { hostid: '402', key_: 'system.cpu.util', lastvalue: '91', units: '%' },
    ];
    const triggers: ZabbixTriggerRow[] = [
      { priority: 4, description: 'High CPU load', hosts: [{ hostid: '401' }] },
      { priority: 5, description: 'Host unreachable', hosts: [{ hostid: '402' }] },
    ];
    const hosts: ZabbixHostRow[] = [
      { hostid: '401', host: 'app-01' },
      { hostid: '402', host: 'app-02' },
    ];

    installFetchMock((call) => {
      switch (rpcMethod(call)) {
        case 'item.get':
          return zabbixRpcResult(items);
        case 'trigger.get':
          return zabbixRpcResult(triggers);
        case 'host.get':
          return zabbixRpcResult(hosts);
        default:
          return zabbixRpcError(-32601, 'Method not found.', 'unsupported test method');
      }
    });

    const source = createZabbixSource('zbx-metrics', 'https://zabbix.example.com');
    const bindings: ZabbixNodeBinding[] = [
      { nodeId: 'node-app-01', hostId: '401' },
      { nodeId: 'node-app-02', hostId: '402' },
    ];
    const updates = await collectZabbixMetrics(source, bindings);

    expect(updates).toHaveLength(2);
    const byNode = new Map(updates.map((update) => [update.nodeId, update]));

    const degraded = requireValue(byNode.get('node-app-01'), 'degraded zabbix update');
    expect(degraded.status).toBe('degraded');
    expect(degraded.origin).toBe('measured');
    expect(degraded.cpu).toBe(42.5);
    expect(degraded.metadata?.memPct).toBe(63.2);
    expect(degraded.metadata?.netRxKbps).toBe(1000);
    expect(degraded.metadata?.netTxKbps).toBe(400);
    expect(degraded.metadata?.activeTrigger).toBe('High CPU load');

    const down = requireValue(byNode.get('node-app-02'), 'down zabbix update');
    expect(down.status).toBe('down');
    expect(down.cpu).toBe(91);
    expect(down.metadata?.activeTrigger).toBe('Host unreachable');
  });

  it('blocks cloud metadata endpoints before any JSON-RPC request', async () => {
    installFetchMock(() => zabbixRpcResult([]));

    const source = createZabbixSource('zbx-ssrf', 'http://169.254.169.254');
    await expect(
      collectZabbixMetrics(source, [{ nodeId: 'metadata-node', hostId: '1' }]),
    ).rejects.toThrow(/Invalid Zabbix endpoint|Blocked cloud metadata/i);
    expect(fetchCalls).toHaveLength(0);
  });
});

describe('Graph propagator', () => {
  it('applies the CDN cache discount, splits evenly and skips down nodes', () => {
    const topology: TopologySchema = {
      groups: [],
      nodes: [
        node('cdn', 'cdn'),
        node('server-a', 'server', [1, 0]),
        node('server-b', 'server', [2, 0]),
        node('server-down', 'server', [3, 0]),
      ],
      edges: [
        { id: 'edge-a', from: 'cdn', to: 'server-a' },
        { id: 'edge-b', from: 'cdn', to: 'server-b' },
        { id: 'edge-down', from: 'cdn', to: 'server-down' },
      ],
    };
    const updates: NodeMetricUpdate[] = [
      nodeUpdate('cdn', { rps: 100, metadata: { cacheHitPct: 80 } }),
      nodeUpdate('server-a'),
      nodeUpdate('server-b'),
      nodeUpdate('server-down', { status: 'down' }),
    ];

    const edges = propagateGraphTelemetry(topology, updates, 1234);

    expect(edges).toHaveLength(2);
    const byId = new Map(edges.map((edge) => [edge.edgeId, edge]));
    expect(byId.has('edge-down')).toBe(false);

    for (const edgeId of ['edge-a', 'edge-b']) {
      const edge = requireValue(byId.get(edgeId), edgeId);
      expect(edge.rps).toBe(10);
      expect(edge.origin).toBe('derived');
      expect(edge.sourceId).toBe('graph-propagator');
      expect(edge.timestamp).toBe(1234);
    }
  });

  it('handles cycles without infinite loops', () => {
    const topology: TopologySchema = {
      groups: [],
      nodes: [node('a', 'server'), node('b', 'server', [1, 0]), node('c', 'server', [2, 0])],
      edges: [
        { id: 'a-b', from: 'a', to: 'b' },
        { id: 'b-c', from: 'b', to: 'c' },
        { id: 'c-a', from: 'c', to: 'a' },
      ],
    };
    const updates: NodeMetricUpdate[] = [
      nodeUpdate('a', { rps: 20 }),
      nodeUpdate('b'),
      nodeUpdate('c'),
    ];

    const edges = propagateGraphTelemetry(topology, updates, 5000);

    expect(edges).toHaveLength(3);
    for (const edge of edges) {
      expect(edge.origin).toBe('derived');
      expect(edge.rps).toBe(20);
      expect(edge.timestamp).toBe(5000);
    }
  });

  it('emits a zero-RPS heartbeat for healthy edges without measured or derived traffic', () => {
    const topology: TopologySchema = {
      groups: [],
      nodes: [node('n1', 'server'), node('n2', 'server', [1, 0])],
      edges: [{ id: 'n1-n2', from: 'n1', to: 'n2' }],
    };
    const updates: NodeMetricUpdate[] = [nodeUpdate('n1'), nodeUpdate('n2')];

    const edges = propagateGraphTelemetry(topology, updates, 777);

    expect(edges).toHaveLength(1);
    const heartbeat = requireValue(edges[0], 'heartbeat edge');
    expect(heartbeat.edgeId).toBe('n1-n2');
    expect(heartbeat.origin).toBe('heartbeat');
    expect(heartbeat.rps).toBe(0);
    expect(heartbeat.errorRate).toBe(0);
    expect(heartbeat.sourceId).toBe('topology-heartbeat');
    expect(heartbeat.timestamp).toBe(777);
  });
});
