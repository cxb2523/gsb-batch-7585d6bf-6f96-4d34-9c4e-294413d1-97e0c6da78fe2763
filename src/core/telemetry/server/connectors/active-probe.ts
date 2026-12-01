import { isIP, createConnection } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { NodeMetricUpdate, NodeProbeBinding, NodeStatus } from '../../types';
import { safeFetch, validateTargetUrl } from '../ssrf';

export const MAX_CONCURRENCY = 8;
const PROBE_TIMEOUT_MS = 3000;
const TLS_WARNING_DAYS = 14;

export interface ActiveProbeTarget {
  nodeId: string;
  probe: NodeProbeBinding;
}

export interface ActiveProbeResult {
  ok: boolean;
  status: NodeStatus;
  latencyMs: number;
  message: string;
  tlsDaysLeft: number | null;
}

interface TlsInspection {
  daysLeft: number | null;
  error: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripBrackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Body already consumed or locked: nothing to release.
  }
}

function inspectTls(certificateUrl: URL): Promise<TlsInspection> {
  const host = stripBrackets(certificateUrl.hostname);
  const port = certificateUrl.port.length > 0 ? Number(certificateUrl.port) : 443;
  const servername = isIP(host) === 0 ? host : undefined;

  return new Promise((resolve) => {
    let settled = false;
    let socket: ReturnType<typeof tlsConnect> | null = null;

    const finish = (result: TlsInspection): void => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      resolve(result);
    };

    const connection = tlsConnect(
      {
        host,
        port,
        servername,
        rejectUnauthorized: false,
        timeout: PROBE_TIMEOUT_MS,
      },
      () => {
        const certificate = connection.getPeerCertificate();
        const validTo = typeof certificate.valid_to === 'string' ? certificate.valid_to : '';
        const expiresAt = Date.parse(validTo);
        if (Number.isNaN(expiresAt)) {
          finish({ daysLeft: null, error: 'TLS certificate has no valid_to date' });
          return;
        }
        const daysLeft = Math.round(((expiresAt - Date.now()) / 86_400_000) * 10) / 10;
        finish({ daysLeft, error: null });
      },
    );
    socket = connection;

    connection.once('timeout', () => {
      finish({ daysLeft: null, error: 'TLS handshake timed out' });
    });
    connection.once('error', (error: Error) => {
      finish({ daysLeft: null, error: error.message });
    });
  });
}

function tcpResult(
  target: URL,
  status: NodeStatus,
  latencyMs: number,
  message: string,
): ActiveProbeResult {
  return {
    ok: status === 'healthy',
    status,
    latencyMs,
    message: `${target.hostname} ${message}`,
    tlsDaysLeft: null,
  };
}

function probeTcp(target: URL): Promise<ActiveProbeResult> {
  const host = stripBrackets(target.hostname);
  const port = Number(target.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    return Promise.resolve(
      tcpResult(target, 'down', 0, 'TCP target requires a valid port (tcp://host:port)'),
    );
  }

  return new Promise((resolve) => {
    let settled = false;
    let socket: ReturnType<typeof createConnection> | null = null;
    const startedAt = Date.now();

    const finish = (status: NodeStatus, message: string): void => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      resolve(tcpResult(target, status, Date.now() - startedAt, message));
    };

    const connection = createConnection({ host, port });
    socket = connection;
    connection.setTimeout(PROBE_TIMEOUT_MS);
    connection.once('connect', () => {
      finish('healthy', 'TCP connect ok');
    });
    connection.once('timeout', () => {
      finish('down', 'TCP connect timed out');
    });
    connection.once('error', (error: Error) => {
      finish('down', `TCP connect failed: ${error.message}`);
    });
  });
}

async function probeHttp(target: URL, probe: NodeProbeBinding): Promise<ActiveProbeResult> {
  const startedAt = Date.now();
  const requestInit: RequestInit = {
    method: 'HEAD',
    headers: { Accept: '*/*', 'User-Agent': 'isoPulse-probe/1.0' },
    cache: 'no-store',
  };

  try {
    let response = await safeFetch(target.toString(), {
      ...requestInit,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    if (response.status === 405) {
      await discardBody(response);
      response = await safeFetch(target.toString(), {
        ...requestInit,
        method: 'GET',
        timeoutMs: PROBE_TIMEOUT_MS,
      });
    }

    const latencyMs = Date.now() - startedAt;
    const httpStatus = response.status;
    await discardBody(response);

    const expected = typeof probe.expectedStatus === 'number' ? probe.expectedStatus : null;
    const statusOk =
      expected !== null ? httpStatus === expected : httpStatus >= 200 && httpStatus < 400;

    let status: NodeStatus = statusOk ? 'healthy' : 'down';
    let tlsDaysLeft: number | null = null;
    let tlsNote = '';

    if (target.protocol === 'https:' && probe.checkTls !== false) {
      const inspection = await inspectTls(target);
      tlsDaysLeft = inspection.daysLeft;
      if (inspection.daysLeft !== null) {
        if (inspection.daysLeft <= 0 && status === 'healthy') status = 'down';
        else if (inspection.daysLeft < TLS_WARNING_DAYS && status === 'healthy') {
          status = 'degraded';
        }
        tlsNote = ` · TLS ${inspection.daysLeft}d left`;
      } else if (inspection.error !== null) {
        tlsNote = ` · TLS check failed: ${inspection.error}`;
      }
    }

    const message = statusOk
      ? `HTTP ${httpStatus}${tlsNote}`
      : `Unexpected HTTP ${httpStatus}${tlsNote}`;

    return {
      ok: status !== 'down',
      status,
      latencyMs,
      message,
      tlsDaysLeft,
    };
  } catch (error) {
    return {
      ok: false,
      status: 'down',
      latencyMs: Date.now() - startedAt,
      message: errorMessage(error),
      tlsDaysLeft: null,
    };
  }
}

/**
 * Probes one node binding. TCP targets measure the connect handshake; HTTP(S)
 * targets measure a HEAD request (GET fallback on 405) and inspect TLS expiry.
 */
export async function runActiveProbe(probe: NodeProbeBinding): Promise<ActiveProbeResult> {
  const rawUrl = probe.url.trim();
  const validation = await validateTargetUrl(rawUrl);
  if (!validation.ok || validation.url === null) {
    return {
      ok: false,
      status: 'down',
      latencyMs: 0,
      message: validation.error ?? 'Blocked probe target',
      tlsDaysLeft: null,
    };
  }

  if (validation.url.protocol === 'tcp:') {
    return probeTcp(validation.url);
  }

  return probeHttp(validation.url, probe);
}

function toNodeUpdate(
  target: ActiveProbeTarget,
  result: ActiveProbeResult,
  sourceId: string,
): NodeMetricUpdate {
  const metadata: Record<string, string | number> = {
    probeTarget: target.probe.url,
    probeLatencyMs: result.latencyMs,
  };
  if (result.tlsDaysLeft !== null) metadata.tlsDaysLeft = result.tlsDaysLeft;

  return {
    nodeId: target.nodeId,
    status: result.status,
    latencyMs: result.latencyMs,
    metadata,
    sourceId,
    origin: 'measured',
    timestamp: Date.now(),
  };
}

/**
 * Probes many nodes with a bounded pool (max 8 concurrent sockets/fetches).
 * Results are returned in the same order as the targets.
 */
export async function probeNodeTarget(
  target: ActiveProbeTarget,
  sourceId: string,
): Promise<NodeMetricUpdate> {
  const result = await runActiveProbe(target.probe);
  return toNodeUpdate(target, result, sourceId);
}

async function runProbeChunk(
  targets: ActiveProbeTarget[],
  sourceId: string,
  startIndex: number,
  updates: NodeMetricUpdate[],
): Promise<void> {
  if (startIndex >= targets.length) return;

  const chunk = targets.slice(startIndex, startIndex + MAX_CONCURRENCY);
  const chunkUpdates = await Promise.all(chunk.map((target) => probeNodeTarget(target, sourceId)));
  updates.push(...chunkUpdates);
  await runProbeChunk(targets, sourceId, startIndex + MAX_CONCURRENCY, updates);
}

export async function probeNodeTargets(
  targets: ActiveProbeTarget[],
  sourceId: string,
): Promise<NodeMetricUpdate[]> {
  const updates: NodeMetricUpdate[] = [];
  await runProbeChunk(targets, sourceId, 0, updates);
  return updates;
}
