import type { NodeMetricUpdate, NodeStatus } from '../../types';
import { resolveStoredSecret } from '../secrets';
import type { RawTelemetrySource, SourceTestResult } from '../sources-store';
import { safeFetch } from '../ssrf';

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';
const API_BASE_URL = 'https://api.cloudflare.com/client/v4';
const GRAPHQL_TIMEOUT_MS = 4000;
const LB_HEALTH_TIMEOUT_MS = 3000;
const WINDOW_MINUTES = 10;
const WINDOW_SECONDS_1M = WINDOW_MINUTES * 60;
const WINDOW_SECONDS_1H = 60 * 60;
const DEGRADED_ERROR_RATE = 0.05;
const DOWN_ERROR_RATE = 0.25;

export interface CloudflareNodeBinding {
  nodeId: string;
  zoneTag?: string;
  hostname?: string;
  lbPoolId?: string;
}

type HttpDataset = 'httpRequests1mGroups' | 'httpRequests1hGroups';

interface HttpAggregate {
  requests: number;
  cachedRequests: number;
  threats: number;
  status4xx: number;
  status5xx: number;
}

interface WindowAnalytics {
  aggregate: HttpAggregate;
  planFallback: boolean;
  windowSeconds: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function discardBody(response: Response): Promise<void> {
  return (response.body?.cancel() ?? Promise.resolve()).catch(() => {
    // The body may already be consumed or locked; nothing else to dispose.
  });
}

function readToken(source: RawTelemetrySource): string {
  const token = resolveStoredSecret(source.storedSecret);
  if (token === null) {
    throw new Error(
      'Cloudflare API token is not configured. Add an encrypted secret or a ${CLOUDFLARE_API_TOKEN} environment reference.',
    );
  }
  return token;
}

function readZoneTag(source: RawTelemetrySource, binding: CloudflareNodeBinding | null): string {
  const bindingTag = binding?.zoneTag?.trim() ?? '';
  if (bindingTag.length > 0) return bindingTag;

  const configTagValue = source.config.zoneTag;
  const configTag = typeof configTagValue === 'string' ? configTagValue.trim() : '';
  if (configTag.length > 0) return configTag;

  throw new Error('Cloudflare source is missing zoneTag');
}

function readAccountId(source: RawTelemetrySource): string | null {
  const accountIdValue = source.config.accountId;
  const accountId = typeof accountIdValue === 'string' ? accountIdValue.trim() : '';
  return accountId.length > 0 ? accountId : null;
}

/**
 * Zone-level rollup datasets (httpRequests1mGroups/httpRequests1hGroups) only
 * support time filters; hostname dimensions exist on adaptive datasets that
 * are unavailable or sampled on Free plans, so hostname is not used here.
 */
function buildQuery(dataset: HttpDataset): string {
  return `query ZoneHttpAnalytics($zoneTag: string!, $since: Time!, $until: Time!) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      ${dataset}(limit: 60, filter: { datetime_geq: $since, datetime_lt: $until }) {
        sum {
          requests
          cachedRequests
          threats
          responseStatusMap {
            edgeResponseStatus
            requests
          }
        }
      }
    }
  }
}`;
}

function describeGraphQlErrors(payload: Record<string, unknown>): string | null {
  if (!Array.isArray(payload.errors) || payload.errors.length === 0) return null;
  const messages: string[] = [];
  for (const entry of payload.errors) {
    const message = asString(asRecord(entry)?.message);
    if (message !== null) messages.push(message);
  }
  return messages.length > 0 ? messages.join('; ') : 'unknown GraphQL error';
}

function summarizeStatuses(statuses: unknown, aggregate: HttpAggregate): void {
  if (!Array.isArray(statuses)) return;
  for (const entry of statuses) {
    const record = asRecord(entry);
    if (!record) continue;
    const status = toNumber(record.edgeResponseStatus);
    const requests = toNumber(record.requests) ?? 0;
    if (status === null) continue;
    if (status >= 400 && status < 500) aggregate.status4xx += requests;
    else if (status >= 500 && status < 600) aggregate.status5xx += requests;
  }
}

function parseAggregate(payload: unknown, dataset: HttpDataset): HttpAggregate {
  const root = asRecord(payload);
  if (!root) throw new Error('Cloudflare GraphQL returned a malformed response');

  const graphQlError = describeGraphQlErrors(root);
  if (graphQlError !== null) throw new Error(`Cloudflare GraphQL error: ${graphQlError}`);

  const data = asRecord(root.data);
  const viewer = asRecord(data?.viewer);
  const zones = viewer?.zones;
  if (!Array.isArray(zones) || zones.length === 0) {
    throw new Error('Cloudflare zone was not found for this token');
  }

  const zone = asRecord(zones[0]);
  if (!zone) throw new Error('Cloudflare GraphQL returned an invalid zone payload');

  const aggregate: HttpAggregate = {
    requests: 0,
    cachedRequests: 0,
    threats: 0,
    status4xx: 0,
    status5xx: 0,
  };

  const groups = zone[dataset];
  if (!Array.isArray(groups)) return aggregate;

  for (const entry of groups) {
    const sum = asRecord(asRecord(entry)?.sum);
    if (!sum) continue;
    aggregate.requests += toNumber(sum.requests) ?? 0;
    aggregate.cachedRequests += toNumber(sum.cachedRequests) ?? 0;
    aggregate.threats += toNumber(sum.threats) ?? 0;
    summarizeStatuses(sum.responseStatusMap, aggregate);
  }

  return aggregate;
}

async function graphqlRequest(
  token: string,
  query: string,
  variables: Record<string, string>,
): Promise<unknown> {
  const response = await safeFetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'isoPulse-cloudflare/1.0',
    },
    body: JSON.stringify({ query, variables }),
    timeoutMs: GRAPHQL_TIMEOUT_MS,
  });

  if (!response.ok) {
    await discardBody(response);
    throw new Error(`Cloudflare GraphQL HTTP ${response.status}`);
  }

  const payload: unknown = await response.json();
  return payload;
}

async function runQuery(
  token: string,
  zoneTag: string,
  dataset: HttpDataset,
  since: Date,
  until: Date,
): Promise<HttpAggregate> {
  const variables: Record<string, string> = {
    zoneTag,
    since: since.toISOString(),
    until: until.toISOString(),
  };

  const payload = await graphqlRequest(token, buildQuery(dataset), variables);
  return parseAggregate(payload, dataset);
}

/**
 * Reads one aggregated window of zone traffic. Cloudflare Free plans often
 * reject the 1-minute dataset, so an empty or unauthorized 1m result falls
 * back to the hourly dataset. Only aggregate counters are ever requested.
 */
async function queryAnalytics(token: string, zoneTag: string): Promise<WindowAnalytics> {
  const until1m = new Date();
  const since1m = new Date(until1m.getTime() - WINDOW_MINUTES * 60_000);
  let primaryError: unknown = null;

  try {
    const aggregate = await runQuery(token, zoneTag, 'httpRequests1mGroups', since1m, until1m);
    if (aggregate.requests > 0) {
      return { aggregate, planFallback: false, windowSeconds: WINDOW_SECONDS_1M };
    }
  } catch (error) {
    primaryError = error;
  }

  const until1h = new Date();
  const since1h = new Date(until1h.getTime() - WINDOW_SECONDS_1H * 1000);
  try {
    const aggregate = await runQuery(token, zoneTag, 'httpRequests1hGroups', since1h, until1h);
    return { aggregate, planFallback: true, windowSeconds: WINDOW_SECONDS_1H };
  } catch (error) {
    const primarySuffix = primaryError === null ? '' : ` (1m probe: ${errorMessage(primaryError)})`;
    throw new Error(`Cloudflare GraphQL query failed: ${errorMessage(error)}${primarySuffix}`, {
      cause: error,
    });
  }
}

function parsePoolHealth(payload: unknown): boolean | null {
  const root = asRecord(payload);
  if (!root || root.success !== true) return null;

  const result = asRecord(root.result);
  if (!result) return null;

  if (typeof result.healthy === 'boolean') return result.healthy;

  const origins = result.origins;
  if (!Array.isArray(origins) || origins.length === 0) return null;

  let healthy = true;
  for (const entry of origins) {
    const origin = asRecord(entry);
    if (!origin) continue;
    if (origin.healthy === false || origin.enabled === false) healthy = false;
  }
  return healthy;
}

async function fetchPoolHealth(
  token: string,
  accountId: string,
  poolId: string,
): Promise<boolean | null> {
  const url = `${API_BASE_URL}/accounts/${encodeURIComponent(accountId)}/load_balancers/pools/${encodeURIComponent(poolId)}/health`;
  try {
    const response = await safeFetch(url, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'isoPulse-cloudflare/1.0',
      },
      timeoutMs: LB_HEALTH_TIMEOUT_MS,
    });
    if (!response.ok) {
      await discardBody(response);
      return null;
    }
    const payload: unknown = await response.json();
    return parsePoolHealth(payload);
  } catch {
    // Pool health is advisory: zone traffic still drives the node status.
    return null;
  }
}

function resolveStatus(errorRate: number, poolHealthy: boolean | null): NodeStatus {
  if (errorRate >= DOWN_ERROR_RATE) return 'down';
  if (errorRate >= DEGRADED_ERROR_RATE || poolHealthy === false) return 'degraded';
  return 'healthy';
}

/**
 * Collects aggregated Cloudflare zone analytics (never client IPs, user agents
 * or raw logs) and maps each binding to one measured node update.
 */
export async function collectCloudflareMetrics(
  source: RawTelemetrySource,
  bindings: CloudflareNodeBinding[],
): Promise<NodeMetricUpdate[]> {
  if (bindings.length === 0) return [];

  const token = readToken(source);
  const accountId = readAccountId(source);
  const analyticsCache = new Map<string, Promise<WindowAnalytics>>();
  const poolHealthCache = new Map<string, Promise<boolean | null>>();
  const timestamp = Date.now();

  const loadAnalytics = (zoneTag: string): Promise<WindowAnalytics> => {
    const cached = analyticsCache.get(zoneTag);
    if (cached) return cached;
    const promise = queryAnalytics(token, zoneTag);
    analyticsCache.set(zoneTag, promise);
    return promise;
  };

  const loadPoolHealth = (poolId: string): Promise<boolean | null> => {
    if (accountId === null) return Promise.resolve(null);
    const cached = poolHealthCache.get(poolId);
    if (cached) return cached;
    const promise = fetchPoolHealth(token, accountId, poolId);
    poolHealthCache.set(poolId, promise);
    return promise;
  };

  const resolved = await Promise.all(
    bindings.map(async (binding) => {
      const zoneTag = readZoneTag(source, binding);
      const [analytics, poolHealthy] = await Promise.all([
        loadAnalytics(zoneTag),
        binding.lbPoolId ? loadPoolHealth(binding.lbPoolId) : Promise.resolve(null),
      ]);
      return { binding, analytics, poolHealthy };
    }),
  );

  const updates: NodeMetricUpdate[] = [];
  for (const { binding, analytics, poolHealthy } of resolved) {
    const { aggregate } = analytics;
    const rps = aggregate.requests > 0 ? round(aggregate.requests / analytics.windowSeconds) : 0;
    const cacheHitPct =
      aggregate.requests > 0 ? (aggregate.cachedRequests / aggregate.requests) * 100 : 0;
    const originRps = round(rps * Math.max(0, 1 - cacheHitPct / 100));
    const errorRate = aggregate.requests > 0 ? aggregate.status5xx / aggregate.requests : 0;

    const metadata: Record<string, string | number> = {
      edgeRps: rps,
      originRps,
      cacheHitPct: round(cacheHitPct),
      status4xx: aggregate.status4xx,
      status5xx: aggregate.status5xx,
      threats: aggregate.threats,
      // 1 when the hourly dataset replaced the unavailable 1-minute dataset.
      planFallback: analytics.planFallback ? 1 : 0,
    };
    if (poolHealthy !== null) {
      // 1 = healthy pool, 0 = unhealthy pool; metadata cannot hold booleans.
      metadata.lbPoolHealthy = poolHealthy ? 1 : 0;
    }

    updates.push({
      nodeId: binding.nodeId,
      status: resolveStatus(errorRate, poolHealthy),
      rps,
      errorRate: round(errorRate, 4),
      metadata,
      sourceId: source.id,
      origin: 'measured',
      timestamp,
    });
  }

  return updates;
}

export async function testCloudflareSource(source: RawTelemetrySource): Promise<SourceTestResult> {
  const startedAt = Date.now();
  try {
    const token = readToken(source);
    const zoneTag = readZoneTag(source, null);

    const analytics = await queryAnalytics(token, zoneTag);
    const { aggregate } = analytics;
    const rps = aggregate.requests > 0 ? round(aggregate.requests / analytics.windowSeconds) : 0;
    const cacheHitPct =
      aggregate.requests > 0 ? (aggregate.cachedRequests / aggregate.requests) * 100 : 0;

    return {
      ok: true,
      status: 'ok',
      latencyMs: Date.now() - startedAt,
      message: `OK · Zone ${zoneTag} · ${rps.toFixed(1)} RPS · ${Math.round(cacheHitPct)}% cache HIT`,
      details: {
        zoneTag,
        requests: aggregate.requests,
        rps,
        cacheHitPct: round(cacheHitPct),
        planFallback: analytics.planFallback,
      },
    };
  } catch (error) {
    return {
      ok: false,
      status: 'error',
      latencyMs: Date.now() - startedAt,
      message: errorMessage(error),
    };
  }
}
