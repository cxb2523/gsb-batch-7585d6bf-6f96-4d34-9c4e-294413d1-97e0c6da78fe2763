import { isIP } from 'node:net';
import type { NodeMetricUpdate, NodeProbeBinding, TelemetryBatch, TopologySchema } from '../types';
import { propagateGraphTelemetry } from '../propagator';
import {
  MAX_CONCURRENCY,
  probeNodeTarget,
  runActiveProbe,
  type ActiveProbeTarget,
} from './connectors/active-probe';
import {
  collectCloudflareMetrics,
  testCloudflareSource,
  type CloudflareNodeBinding,
} from './connectors/cloudflare';
import {
  collectGlancesMetrics,
  testGlancesSource,
  type GlancesNodeBinding,
} from './connectors/glances';
import {
  collectPortainerMetrics,
  testPortainerSource,
  type PortainerNodeBinding,
} from './connectors/portainer';
import {
  collectZabbixMetrics,
  testZabbixSource,
  type ZabbixNodeBinding,
} from './connectors/zabbix';
import {
  getEnabledRawSources,
  getRawTelemetrySourceById,
  recordSourceCheckStatus,
  type RawTelemetrySource,
  type SourceCheckStatus,
  type SourceTestResult,
} from './sources-store';

const NODE_PROBE_TTL_MS = 15_000;
const IDLE_PAUSE_MS = 120_000;
const FALLBACK_PROBE_SOURCE_ID = 'active-probe';
const MIN_SOURCE_TTL_MS = 5000;
/** Cloudflare GraphQL analytics are rate limited; never poll faster than this. */
const CLOUDFLARE_MIN_TTL_MS = 45_000;

interface SourceBindings {
  glances: GlancesNodeBinding[];
  portainer: PortainerNodeBinding[];
  cloudflare: CloudflareNodeBinding[];
  zabbix: ZabbixNodeBinding[];
}

interface SourceCacheEntry {
  fetchedAt: number;
  ttlMs: number;
  data: NodeMetricUpdate[];
  error: string | null;
}

interface ProbeCacheEntry {
  fetchedAt: number;
  update: NodeMetricUpdate;
}

const sourceCache = new Map<string, SourceCacheEntry>();
const sourceInFlight = new Map<string, Promise<SourceCacheEntry>>();
const probeCache = new Map<string, ProbeCacheEntry>();
const probeInFlight = new Map<string, Promise<NodeMetricUpdate>>();

let lastClientPollAt = 0;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pruneIdleCaches(now: number): void {
  if (lastClientPollAt === 0) return;
  if (now - lastClientPollAt <= IDLE_PAUSE_MS) return;
  sourceCache.clear();
  probeCache.clear();
}

async function safeRecordStatus(
  id: string,
  status: SourceCheckStatus,
  error: string | null,
): Promise<void> {
  try {
    await recordSourceCheckStatus(id, status, error);
  } catch {
    // Polling must continue even if this status write loses a DB race.
  }
}

async function fetchSourceEntry(
  source: RawTelemetrySource,
  bindings: SourceBindings,
): Promise<SourceCacheEntry> {
  const baseTtlMs = Math.max(source.pollIntervalSec * 1000, MIN_SOURCE_TTL_MS);
  const ttlMs =
    source.kind === 'cloudflare' ? Math.max(baseTtlMs, CLOUDFLARE_MIN_TTL_MS) : baseTtlMs;

  try {
    let data: NodeMetricUpdate[] = [];
    if (source.kind === 'glances' && bindings.glances.length > 0) {
      data = await collectGlancesMetrics(source, bindings.glances);
    } else if (source.kind === 'portainer' && bindings.portainer.length > 0) {
      data = await collectPortainerMetrics(source, bindings.portainer);
    } else if (source.kind === 'cloudflare' && bindings.cloudflare.length > 0) {
      data = await collectCloudflareMetrics(source, bindings.cloudflare);
    } else if (source.kind === 'zabbix' && bindings.zabbix.length > 0) {
      data = await collectZabbixMetrics(source, bindings.zabbix);
    }

    const entry: SourceCacheEntry = {
      fetchedAt: Date.now(),
      ttlMs,
      data,
      error: null,
    };
    sourceCache.set(source.id, entry);
    await safeRecordStatus(source.id, 'ok', null);
    return entry;
  } catch (error) {
    const message = errorMessage(error);
    const entry: SourceCacheEntry = {
      fetchedAt: Date.now(),
      ttlMs,
      data: [],
      error: message,
    };
    sourceCache.set(source.id, entry);
    await safeRecordStatus(source.id, 'error', message);
    return entry;
  }
}

function loadSource(
  source: RawTelemetrySource,
  bindings: SourceBindings,
): Promise<SourceCacheEntry> {
  const cached = sourceCache.get(source.id);
  if (cached && Date.now() - cached.fetchedAt < cached.ttlMs) {
    return Promise.resolve(cached);
  }

  const existing = sourceInFlight.get(source.id);
  if (existing) return existing;

  const promise = fetchSourceEntry(source, bindings).finally(() => {
    sourceInFlight.delete(source.id);
  });
  sourceInFlight.set(source.id, promise);
  return promise;
}

function autoProbeUrl(
  hostname: string | undefined,
  ip: string | undefined,
  config: Record<string, string | number | boolean>,
): string | null {
  const host = (hostname ?? ip ?? '').trim();
  if (host.length === 0) return null;

  const scheme = config.autoProbeScheme === 'https' ? 'https' : 'http';
  const rawPort = config.autoProbePort;
  let port: number | null = null;
  if (typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort > 0) {
    port = rawPort;
  } else if (typeof rawPort === 'string' && /^\d+$/.test(rawPort.trim())) {
    const parsed = Number(rawPort);
    if (parsed > 0) port = parsed;
  }

  const hostPart = isIP(host) === 6 ? `[${host}]` : host;
  return `${scheme}://${hostPart}${port === null ? '' : `:${port}`}/`;
}

function probeKey(nodeId: string, probe: NodeProbeBinding): string {
  return [
    nodeId,
    probe.url,
    probe.expectedStatus ?? '',
    probe.checkTls === false ? 'no-tls' : 'tls',
  ].join('|');
}

function probeStatusSummary(updates: NodeMetricUpdate[]): SourceCheckStatus {
  let healthy = 0;
  let degraded = 0;
  for (const update of updates) {
    if (update.status === 'healthy') healthy += 1;
    else if (update.status === 'degraded') degraded += 1;
  }
  if (healthy > 0) return 'ok';
  if (degraded > 0) return 'degraded';
  return 'error';
}

interface ProbeCollection {
  updates: NodeMetricUpdate[];
  executed: boolean;
}

async function collectProbeUpdates(
  targets: ActiveProbeTarget[],
  sourceId: string,
): Promise<ProbeCollection> {
  if (targets.length === 0) return { updates: [], executed: false };

  const now = Date.now();
  const updates: NodeMetricUpdate[] = [];
  const pending: ActiveProbeTarget[] = [];
  const pendingKeys: string[] = [];

  for (const target of targets) {
    const key = probeKey(target.nodeId, target.probe);
    const cached = probeCache.get(key);
    if (cached && now - cached.fetchedAt < NODE_PROBE_TTL_MS) {
      updates.push(cached.update);
      continue;
    }
    pending.push(target);
    pendingKeys.push(key);
  }

  if (pending.length === 0) return { updates, executed: false };

  const freshUpdates: NodeMetricUpdate[] = [];
  await runProbeChunk(pending, pendingKeys, sourceId, 0, freshUpdates);
  updates.push(...freshUpdates);

  return { updates, executed: true };
}

function runCachedProbe(
  key: string,
  target: ActiveProbeTarget,
  sourceId: string,
): Promise<NodeMetricUpdate> {
  const existing = probeInFlight.get(key);
  if (existing) return existing;

  const promise = probeNodeTarget(target, sourceId)
    .then((update) => {
      probeCache.set(key, { fetchedAt: Date.now(), update });
      return update;
    })
    .finally(() => {
      probeInFlight.delete(key);
    });
  probeInFlight.set(key, promise);
  return promise;
}

async function runProbeChunk(
  pending: ActiveProbeTarget[],
  keys: string[],
  sourceId: string,
  startIndex: number,
  updates: NodeMetricUpdate[],
): Promise<void> {
  if (startIndex >= pending.length) return;

  const chunk = pending.slice(startIndex, startIndex + MAX_CONCURRENCY);
  const chunkUpdates = await Promise.all(
    chunk.map((target, offset) => {
      const key = keys[startIndex + offset];
      return key === undefined
        ? probeNodeTarget(target, sourceId)
        : runCachedProbe(key, target, sourceId);
    }),
  );
  updates.push(...chunkUpdates);
  await runProbeChunk(pending, keys, sourceId, startIndex + MAX_CONCURRENCY, updates);
}

function mergeNodeUpdate(
  updatesByNode: Map<string, NodeMetricUpdate>,
  update: NodeMetricUpdate,
): void {
  const existing = updatesByNode.get(update.nodeId);
  if (!existing) {
    updatesByNode.set(update.nodeId, {
      ...update,
      metadata: update.metadata ? { ...update.metadata } : undefined,
    });
    return;
  }

  updatesByNode.set(update.nodeId, {
    ...existing,
    ...update,
    metadata: {
      ...existing.metadata,
      ...update.metadata,
    },
  });
}

/**
 * Returns one live batch for the viewer. All work is lazy: a source is only
 * polled when its TTL expired, concurrent callers share a single in-flight
 * request, and caches are dropped after two minutes without a client poll.
 */
export async function collectLiveTelemetryBatch(topology: TopologySchema): Promise<TelemetryBatch> {
  const now = Date.now();
  pruneIdleCaches(now);
  lastClientPollAt = now;

  const sources = await getEnabledRawSources();
  const sourcesById = new Map(sources.map((source) => [source.id, source]));

  const glancesBindings = new Map<string, GlancesNodeBinding[]>();
  const portainerBindings = new Map<string, PortainerNodeBinding[]>();
  const cloudflareBindings = new Map<string, CloudflareNodeBinding[]>();
  const zabbixBindings = new Map<string, ZabbixNodeBinding[]>();
  const explicitProbes: ActiveProbeTarget[] = [];
  const autoProbeTargets: ActiveProbeTarget[] = [];

  let autoProbeSource: RawTelemetrySource | null = null;
  for (const source of sources) {
    if (source.kind === 'active_probe' && source.config.autoProbeHostnames === true) {
      autoProbeSource = source;
      break;
    }
  }

  for (const node of topology.nodes) {
    const binding = node.telemetry;

    const glancesBinding = binding?.glances;
    if (glancesBinding && sourcesById.has(glancesBinding.sourceId)) {
      const list = glancesBindings.get(glancesBinding.sourceId) ?? [];
      const entry: GlancesNodeBinding = { nodeId: node.id };
      if (glancesBinding.containerName) entry.containerName = glancesBinding.containerName;
      list.push(entry);
      glancesBindings.set(glancesBinding.sourceId, list);
    }

    const portainerBinding = binding?.portainer;
    if (portainerBinding && sourcesById.has(portainerBinding.sourceId)) {
      const list = portainerBindings.get(portainerBinding.sourceId) ?? [];
      list.push({ nodeId: node.id, serviceName: portainerBinding.serviceName });
      portainerBindings.set(portainerBinding.sourceId, list);
    }

    const cloudflareBinding = binding?.cloudflare;
    if (cloudflareBinding && sourcesById.has(cloudflareBinding.sourceId)) {
      const list = cloudflareBindings.get(cloudflareBinding.sourceId) ?? [];
      const entry: CloudflareNodeBinding = { nodeId: node.id };
      if (cloudflareBinding.zoneTag) entry.zoneTag = cloudflareBinding.zoneTag;
      if (cloudflareBinding.hostname) entry.hostname = cloudflareBinding.hostname;
      if (cloudflareBinding.lbPoolId) entry.lbPoolId = cloudflareBinding.lbPoolId;
      list.push(entry);
      cloudflareBindings.set(cloudflareBinding.sourceId, list);
    }

    const zabbixBinding = binding?.zabbix;
    if (zabbixBinding && sourcesById.has(zabbixBinding.sourceId)) {
      const list = zabbixBindings.get(zabbixBinding.sourceId) ?? [];
      const entry: ZabbixNodeBinding = { nodeId: node.id, hostId: zabbixBinding.hostId };
      if (zabbixBinding.itemMap) entry.itemMap = { ...zabbixBinding.itemMap };
      list.push(entry);
      zabbixBindings.set(zabbixBinding.sourceId, list);
    }

    if (binding?.probe) {
      explicitProbes.push({ nodeId: node.id, probe: binding.probe });
    } else if (autoProbeSource !== null) {
      const url = autoProbeUrl(node.hostname, node.ip, autoProbeSource.config);
      if (url !== null) autoProbeTargets.push({ nodeId: node.id, probe: { url } });
    }
  }

  const sourceEntries = await Promise.all(
    sources.map(async (source) => {
      const bindings: SourceBindings = {
        glances: glancesBindings.get(source.id) ?? [],
        portainer: portainerBindings.get(source.id) ?? [],
        cloudflare: cloudflareBindings.get(source.id) ?? [],
        zabbix: zabbixBindings.get(source.id) ?? [],
      };
      const active =
        (source.kind === 'glances' && bindings.glances.length > 0) ||
        (source.kind === 'portainer' && bindings.portainer.length > 0) ||
        (source.kind === 'cloudflare' && bindings.cloudflare.length > 0) ||
        (source.kind === 'zabbix' && bindings.zabbix.length > 0);
      return active ? loadSource(source, bindings) : null;
    }),
  );

  const updatesByNode = new Map<string, NodeMetricUpdate>();
  for (const entry of sourceEntries) {
    if (entry === null) continue;
    for (const update of entry.data) mergeNodeUpdate(updatesByNode, update);
  }

  const probeSourceId =
    autoProbeSource?.id ??
    sources.find((s) => s.kind === 'active_probe')?.id ??
    FALLBACK_PROBE_SOURCE_ID;
  const allProbeTargets = [...explicitProbes, ...autoProbeTargets];
  const probeCollection = await collectProbeUpdates(allProbeTargets, probeSourceId);
  for (const update of probeCollection.updates) mergeNodeUpdate(updatesByNode, update);

  if (probeCollection.executed && autoProbeSource !== null) {
    await safeRecordStatus(autoProbeSource.id, probeStatusSummary(probeCollection.updates), null);
  }

  const nodes = Array.from(updatesByNode.values());
  const generatedAt = Date.now();

  return {
    nodes,
    edges: propagateGraphTelemetry(topology, nodes, generatedAt),
    mode: 'live',
    generatedAt,
  };
}

async function testActiveProbeSource(source: RawTelemetrySource): Promise<SourceTestResult> {
  const startedAt = Date.now();
  const baseUrlValue = source.config.baseUrl;
  const baseUrl = typeof baseUrlValue === 'string' ? baseUrlValue.trim() : '';

  if (baseUrl.length === 0) {
    return {
      ok: true,
      status: 'ok',
      latencyMs: 0,
      message: 'Active probe source ready · targets are defined per topology node',
    };
  }

  const result = await runActiveProbe({ url: baseUrl });
  const details: Record<string, string | number | boolean> = {};
  if (result.tlsDaysLeft !== null) details.tlsDaysLeft = result.tlsDaysLeft;

  return {
    ok: result.ok,
    status: result.status === 'down' ? 'error' : result.status === 'degraded' ? 'degraded' : 'ok',
    latencyMs: result.latencyMs === 0 ? Date.now() - startedAt : result.latencyMs,
    message: result.message,
    details,
  };
}

export async function testTelemetrySourceById(id: string): Promise<SourceTestResult | null> {
  const source = await getRawTelemetrySourceById(id);
  if (!source) return null;

  let result: SourceTestResult;
  if (source.kind === 'glances') {
    result = await testGlancesSource(source);
  } else if (source.kind === 'portainer') {
    result = await testPortainerSource(source);
  } else if (source.kind === 'cloudflare') {
    result = await testCloudflareSource(source);
  } else if (source.kind === 'zabbix') {
    result = await testZabbixSource(source);
  } else {
    result = await testActiveProbeSource(source);
  }

  await safeRecordStatus(id, result.status, result.ok ? null : result.message);
  return result;
}
