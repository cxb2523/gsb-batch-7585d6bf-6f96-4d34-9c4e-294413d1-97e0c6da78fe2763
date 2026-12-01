import type { NodeMetricUpdate, NodeStatus } from '../../types';
import { resolveStoredSecret } from '../secrets';
import type { RawTelemetrySource, SourceTestResult } from '../sources-store';
import { safeFetch } from '../ssrf';

const VERSION_CACHE_TTL_MS = 10 * 60 * 1000;
const CPU_DEGRADED_PCT = 92;
const MEM_DEGRADED_PCT = 95;

export interface GlancesNodeBinding {
  nodeId: string;
  containerName?: string;
}

interface GlancesConfig {
  baseUrl: string;
  username: string | null;
}

interface DetectedVersion {
  version: number;
  detectedAt: number;
}

const versionCache = new Map<string, DetectedVersion>();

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

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function readConfig(source: RawTelemetrySource): GlancesConfig {
  const baseUrlValue = source.config.baseUrl;
  const baseUrl = typeof baseUrlValue === 'string' ? baseUrlValue.trim().replace(/\/+$/, '') : '';
  if (baseUrl.length === 0) throw new Error('Glances source is missing baseUrl');

  const usernameValue = source.config.username;
  const username = typeof usernameValue === 'string' ? usernameValue.trim() : '';
  return { baseUrl, username: username.length > 0 ? username : null };
}

function buildHeaders(config: GlancesConfig, password: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'isoPulse-glances/1.0',
  };
  if (config.username !== null && password !== null) {
    headers.Authorization = `Basic ${Buffer.from(`${config.username}:${password}`, 'utf8').toString('base64')}`;
  }
  return headers;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Already consumed or locked.
  }
}

async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const response = await safeFetch(url, { headers, timeoutMs: 3000 });
  if (!response.ok) {
    await discardBody(response);
    throw new Error(`Glances HTTP ${response.status} from ${new URL(url).pathname}`);
  }
  const payload: unknown = await response.json();
  return payload;
}

async function detectApiVersion(
  source: RawTelemetrySource,
  config: GlancesConfig,
  headers: Record<string, string>,
): Promise<number> {
  const cached = versionCache.get(source.id);
  if (cached && Date.now() - cached.detectedAt < VERSION_CACHE_TTL_MS) {
    return cached.version;
  }

  const probeQuicklook = async (version: number): Promise<boolean> => {
    const response = await safeFetch(`${config.baseUrl}/api/${version}/quicklook`, {
      headers,
      timeoutMs: 3000,
    });
    const ok = response.ok;
    await discardBody(response);
    return ok;
  };

  if (await probeQuicklook(4)) {
    versionCache.set(source.id, { version: 4, detectedAt: Date.now() });
    return 4;
  }
  if (await probeQuicklook(3)) {
    versionCache.set(source.id, { version: 3, detectedAt: Date.now() });
    return 3;
  }

  throw new Error('Glances API v4/v3 quicklook endpoint is not reachable');
}

function extractCpu(payload: unknown): number | null {
  const record = asRecord(payload);
  if (!record) return null;
  const direct = toNumber(record.cpu);
  if (direct !== null) return direct;
  const nested = asRecord(record.cpu);
  return nested ? toNumber(nested.total) : null;
}

function extractMemPct(payload: unknown): number | null {
  const record = asRecord(payload);
  if (!record) return null;
  const direct = toNumber(record.mem);
  if (direct !== null) return direct;
  const memory = asRecord(record.memory);
  return memory ? toNumber(memory.percent) : null;
}

function extractRootDiskPct(payload: unknown): number | null {
  if (!Array.isArray(payload)) return null;
  const entries: Array<Record<string, unknown>> = [];
  for (const entry of payload) {
    const record = asRecord(entry);
    if (record) entries.push(record);
  }
  if (entries.length === 0) return null;

  const root =
    entries.find((entry) => {
      const mount = asString(entry.mnt_point) ?? asString(entry.mountpoint);
      return mount === '/';
    }) ?? entries[0];
  if (!root) return null;

  const percent = toNumber(root.percent);
  if (percent !== null) return percent;

  const used = toNumber(root.used);
  const size = toNumber(root.size);
  if (used !== null && size !== null && size > 0) return (used / size) * 100;
  return null;
}

function isLoopbackInterface(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized === 'lo' || normalized.startsWith('lo0') || normalized.startsWith('loopback');
}

interface NetworkRates {
  rxBytesPerSec: number;
  txBytesPerSec: number;
}

function extractNetwork(payload: unknown): NetworkRates | null {
  if (!Array.isArray(payload)) return null;
  let rxBytesPerSec = 0;
  let txBytesPerSec = 0;
  let found = false;

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const name =
      asString(record.interface_name) ??
      asString(record.interfaceName) ??
      asString(record.name) ??
      '';
    if (isLoopbackInterface(name)) continue;

    const rx = toNumber(record.rx) ?? toNumber(record.rx_rate) ?? 0;
    const tx = toNumber(record.tx) ?? toNumber(record.tx_rate) ?? 0;
    rxBytesPerSec += rx;
    txBytesPerSec += tx;
    found = true;
  }

  return found ? { rxBytesPerSec, txBytesPerSec } : null;
}

interface ContainerSnapshot {
  name: string;
  state: string;
}

function extractContainers(payload: unknown): ContainerSnapshot[] {
  if (!Array.isArray(payload)) return [];
  const containers: ContainerSnapshot[] = [];
  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const rawName = asString(record.name) ?? asString(record.Name) ?? asString(record.id);
    if (!rawName) continue;
    const name = rawName.startsWith('/') ? rawName.slice(1) : rawName;
    const state =
      asString(record.status) ?? asString(record.state) ?? asString(record.State) ?? 'unknown';
    containers.push({ name, state });
  }
  return containers;
}

function findContainer(
  containers: ContainerSnapshot[],
  containerName: string,
): ContainerSnapshot | null {
  const wanted = containerName.startsWith('/') ? containerName.slice(1) : containerName;
  return (
    containers.find((container) => container.name === wanted) ??
    containers.find((container) => container.name.endsWith(wanted)) ??
    null
  );
}

async function loadSnapshot(
  source: RawTelemetrySource,
  bindings: GlancesNodeBinding[],
): Promise<{ updates: NodeMetricUpdate[]; version: number }> {
  const config = readConfig(source);
  const password = resolveStoredSecret(source.storedSecret);
  const headers = buildHeaders(config, password);
  const version = await detectApiVersion(source, config, headers);

  const needsContainers = bindings.some(
    (binding) => typeof binding.containerName === 'string' && binding.containerName.length > 0,
  );

  const [quicklook, filesystems, network, containersPayload] = await Promise.all([
    fetchJson(`${config.baseUrl}/api/${version}/quicklook`, headers),
    fetchJson(`${config.baseUrl}/api/${version}/fs`, headers),
    fetchJson(`${config.baseUrl}/api/${version}/network`, headers),
    needsContainers
      ? fetchJson(`${config.baseUrl}/api/${version}/containers`, headers)
      : Promise.resolve(null),
  ]);

  const cpu = extractCpu(quicklook);
  const memPct = extractMemPct(quicklook);
  const diskPct = extractRootDiskPct(filesystems);
  const networkRates = extractNetwork(network);
  const containers = containersPayload === null ? [] : extractContainers(containersPayload);

  const degraded =
    (cpu !== null && cpu >= CPU_DEGRADED_PCT) || (memPct !== null && memPct >= MEM_DEGRADED_PCT);
  const status: NodeStatus = degraded ? 'degraded' : 'healthy';
  const timestamp = Date.now();

  const updates: NodeMetricUpdate[] = [];
  for (const binding of bindings) {
    const metadata: Record<string, string | number> = { apiVersion: version };
    if (memPct !== null) metadata.memPct = round(memPct);
    if (diskPct !== null) metadata.diskPct = round(diskPct);
    if (networkRates !== null) {
      metadata.netRxKbps = round((networkRates.rxBytesPerSec * 8) / 1000);
      metadata.netTxKbps = round((networkRates.txBytesPerSec * 8) / 1000);
    }

    if (binding.containerName) {
      const container = findContainer(containers, binding.containerName);
      metadata.containerState = container?.state ?? 'not-found';
    }

    const update: NodeMetricUpdate = {
      nodeId: binding.nodeId,
      status,
      metadata,
      sourceId: source.id,
      origin: 'measured',
      timestamp,
    };
    if (cpu !== null) update.cpu = round(cpu);
    updates.push(update);
  }

  return { updates, version };
}

/**
 * Reads Glances host metrics (quicklook/fs/network) and maps them to measured
 * node updates. Container names are only fetched when a topology node binds
 * one, so ordinary host monitoring stays at four lightweight requests.
 */
export async function collectGlancesMetrics(
  source: RawTelemetrySource,
  bindings: GlancesNodeBinding[],
): Promise<NodeMetricUpdate[]> {
  if (bindings.length === 0) return [];
  const snapshot = await loadSnapshot(source, bindings);
  return snapshot.updates;
}

export async function testGlancesSource(source: RawTelemetrySource): Promise<SourceTestResult> {
  const startedAt = Date.now();
  try {
    const config = readConfig(source);
    const password = resolveStoredSecret(source.storedSecret);
    const headers = buildHeaders(config, password);
    const version = await detectApiVersion(source, config, headers);

    const [quicklook, containersPayload] = await Promise.all([
      fetchJson(`${config.baseUrl}/api/${version}/quicklook`, headers),
      fetchJson(`${config.baseUrl}/api/${version}/containers`, headers).catch(() => null),
    ]);

    const cpu = extractCpu(quicklook);
    const memPct = extractMemPct(quicklook);
    const containers = containersPayload === null ? 0 : extractContainers(containersPayload).length;
    const latencyMs = Date.now() - startedAt;
    const degraded =
      (cpu !== null && cpu >= CPU_DEGRADED_PCT) || (memPct !== null && memPct >= MEM_DEGRADED_PCT);

    const cpuText = cpu === null ? 'CPU n/a' : `CPU ${Math.round(cpu)}%`;
    const memText = memPct === null ? 'MEM n/a' : `MEM ${Math.round(memPct)}%`;
    const details: Record<string, string | number | boolean> = {
      apiVersion: version,
      containers,
    };
    if (cpu !== null) details.cpu = Math.round(cpu);
    if (memPct !== null) details.memPct = Math.round(memPct);

    return {
      ok: true,
      status: degraded ? 'degraded' : 'ok',
      latencyMs,
      message: `Glances v${version} · ${cpuText} · ${memText} · ${containers} containers`,
      details,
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
