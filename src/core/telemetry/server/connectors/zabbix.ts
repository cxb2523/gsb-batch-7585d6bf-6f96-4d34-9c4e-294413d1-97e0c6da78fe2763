import type { NodeMetricUpdate, NodeStatus } from '../../types';
import { resolveStoredSecret } from '../secrets';
import type { RawTelemetrySource, SourceTestResult } from '../sources-store';
import { safeFetch, validateTargetUrl } from '../ssrf';

const RPC_TIMEOUT_MS = 5000;
const AUTH_MODE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_HOST_LIMIT = 200;
const ITEM_LIMIT = 5000;
const MIN_SEVERITY = 3;
const HIGH_SEVERITY = 4;
const DISASTER_SEVERITY = 5;

const ITEM_OUTPUT = ['itemid', 'hostid', 'key_', 'lastvalue', 'units'];
const ITEM_KEY_PROPERTY = 'key_';
const ITEM_SEARCH_PREFIXES = [
  'system.cpu.util',
  'vm.memory.size[pused]',
  'vm.memory.util',
  'net.if.in',
  'net.if.out',
] as const;

const AUTH_FAILURE_PATTERN =
  /not authori[sz]ed|authori[sz]ation|session terminated|re-?login|login required|invalid (?:user|token|password)|user is not|access denied/i;

export interface ZabbixNodeBinding {
  nodeId: string;
  hostId: string;
  itemMap?: {
    cpuKey?: string;
    memKey?: string;
    netInKey?: string;
    netOutKey?: string;
  };
}

export interface ZabbixHostSummary {
  hostId: string;
  host: string;
  name: string;
  available: boolean;
}

interface ZabbixClient {
  sourceId: string;
  endpoint: string;
  token: string;
}

type ZabbixAuthMode = 'bearer' | 'body';

interface ZabbixItem {
  hostId: string;
  key: string;
  lastValue: number | null;
  unit: string;
}

interface ZabbixTriggerSummary {
  severity: number;
  description: string;
}

const authModeCache = new Map<string, { mode: ZabbixAuthMode; detectedAt: number }>();

class ZabbixRpcError extends Error {
  readonly code: number;
  readonly authFailure: boolean;
  readonly detail: string | null;

  constructor(code: number, message: string, detail: string | null) {
    super(detail === null ? message : `${message}: ${detail}`);
    this.name = 'ZabbixRpcError';
    this.code = code;
    this.detail = detail;
    this.authFailure = AUTH_FAILURE_PATTERN.test(`${message} ${detail ?? ''}`);
  }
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

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body may already be consumed or locked; nothing else to dispose.
  }
}

function resolveEndpoint(source: RawTelemetrySource): string {
  const baseUrlValue = source.config.baseUrl;
  const baseUrl = typeof baseUrlValue === 'string' ? baseUrlValue.trim().replace(/\/+$/, '') : '';
  if (baseUrl.length === 0) throw new Error('Zabbix source is missing baseUrl');
  if (baseUrl.endsWith('/api_jsonrpc.php')) return baseUrl;
  return `${baseUrl}/api_jsonrpc.php`;
}

async function createClient(source: RawTelemetrySource): Promise<ZabbixClient> {
  const token = resolveStoredSecret(source.storedSecret);
  if (token === null) {
    throw new Error(
      'Zabbix API token is not configured. Add an encrypted secret or a ${ZABBIX_API_TOKEN} environment reference.',
    );
  }

  const endpoint = resolveEndpoint(source);
  const validation = await validateTargetUrl(endpoint);
  if (!validation.ok) {
    throw new Error(`Invalid Zabbix endpoint: ${validation.error ?? 'unsafe target'}`);
  }

  return { sourceId: source.id, endpoint, token };
}

async function callOnce(
  client: ZabbixClient,
  method: string,
  params: unknown,
  mode: ZabbixAuthMode,
): Promise<unknown> {
  const body: Record<string, unknown> = { jsonrpc: '2.0', method, params, id: 1 };
  if (mode === 'body') body.auth = client.token;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json-rpc',
    'User-Agent': 'isoPulse-zabbix/1.0',
  };
  if (mode === 'bearer') headers.Authorization = `Bearer ${client.token}`;

  const response = await safeFetch(client.endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    timeoutMs: RPC_TIMEOUT_MS,
  });

  if (!response.ok) {
    await discardBody(response);
    throw new Error(`Zabbix HTTP ${response.status} from ${new URL(client.endpoint).pathname}`);
  }

  const payload: unknown = await response.json();
  const record = asRecord(payload);
  if (!record) throw new Error('Zabbix returned a malformed JSON-RPC response');

  const errorRecord = asRecord(record.error);
  if (errorRecord) {
    const code = toNumber(errorRecord.code) ?? -1;
    const message = asString(errorRecord.message) ?? 'Zabbix JSON-RPC error';
    const detail = asString(errorRecord.data);
    throw new ZabbixRpcError(code, message, detail);
  }

  if (!('result' in record)) {
    throw new Error('Zabbix JSON-RPC response is missing result');
  }
  return record.result;
}

/**
 * Zabbix 7 authenticates with an Authorization bearer header while Zabbix 6
 * expects the legacy `auth` field in the JSON-RPC body. Bearer is attempted
 * first and the detected mode is cached per source to avoid double calls.
 */
async function callRpc(client: ZabbixClient, method: string, params: unknown): Promise<unknown> {
  const cached = authModeCache.get(client.sourceId);
  if (cached && Date.now() - cached.detectedAt < AUTH_MODE_TTL_MS) {
    try {
      return await callOnce(client, method, params, cached.mode);
    } catch (error) {
      if (!(error instanceof ZabbixRpcError) || !error.authFailure) throw error;
      authModeCache.delete(client.sourceId);
    }
  }

  try {
    const result = await callOnce(client, method, params, 'bearer');
    authModeCache.set(client.sourceId, { mode: 'bearer', detectedAt: Date.now() });
    return result;
  } catch (error) {
    if (!(error instanceof ZabbixRpcError) || !error.authFailure) throw error;
  }

  const result = await callOnce(client, method, params, 'body');
  authModeCache.set(client.sourceId, { mode: 'body', detectedAt: Date.now() });
  return result;
}

function parseHosts(payload: unknown): ZabbixHostSummary[] {
  if (!Array.isArray(payload)) return [];
  const hosts: ZabbixHostSummary[] = [];

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const hostId = asString(record.hostid);
    if (hostId === null) continue;

    const host = asString(record.host) ?? hostId;
    hosts.push({
      hostId,
      host,
      name: asString(record.name) ?? host,
      available: toNumber(record.available) === 1,
    });
  }

  return hosts;
}

function parseItems(payload: unknown): ZabbixItem[] {
  if (!Array.isArray(payload)) return [];
  const items: ZabbixItem[] = [];

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const hostId = asString(record.hostid);
    const key = asString(record[ITEM_KEY_PROPERTY]);
    if (hostId === null || key === null) continue;

    items.push({
      hostId,
      key,
      lastValue: toNumber(record.lastvalue),
      unit: asString(record.units) ?? '',
    });
  }

  return items;
}

function parseTriggers(payload: unknown): Map<string, ZabbixTriggerSummary> {
  const byHost = new Map<string, ZabbixTriggerSummary>();
  if (!Array.isArray(payload)) return byHost;

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const severity = toNumber(record.priority) ?? 0;
    if (severity < MIN_SEVERITY) continue;

    const description = asString(record.description) ?? '';
    const hosts = record.hosts;
    if (!Array.isArray(hosts)) continue;

    for (const hostEntry of hosts) {
      const hostId = asString(asRecord(hostEntry)?.hostid);
      if (hostId === null) continue;

      const existing = byHost.get(hostId);
      const replaces =
        !existing ||
        severity > existing.severity ||
        (severity === existing.severity &&
          existing.description.length === 0 &&
          description.length > 0);
      if (replaces) byHost.set(hostId, { severity, description });
    }
  }

  return byHost;
}

function triggerStatus(trigger: ZabbixTriggerSummary | undefined): NodeStatus {
  if (!trigger) return 'healthy';
  if (trigger.severity >= DISASTER_SEVERITY) return 'down';
  if (trigger.severity >= HIGH_SEVERITY) return 'degraded';
  return 'healthy';
}

function collectCustomKeys(bindings: ZabbixNodeBinding[]): string[] {
  const keys = new Set<string>();
  for (const binding of bindings) {
    const itemMap = binding.itemMap;
    if (!itemMap) continue;
    for (const value of [itemMap.cpuKey, itemMap.memKey, itemMap.netInKey, itemMap.netOutKey]) {
      const key = value?.trim() ?? '';
      if (key.length > 0) keys.add(key);
    }
  }
  return Array.from(keys);
}

async function fetchItems(
  client: ZabbixClient,
  hostIds: string[],
  customKeys: string[],
): Promise<ZabbixItem[]> {
  const requests: Array<Promise<unknown>> = ITEM_SEARCH_PREFIXES.map((prefix) =>
    callRpc(client, 'item.get', {
      output: ITEM_OUTPUT,
      hostids: hostIds,
      search: { [ITEM_KEY_PROPERTY]: prefix },
      limit: ITEM_LIMIT,
    }),
  );

  if (customKeys.length > 0) {
    requests.push(
      callRpc(client, 'item.get', {
        output: ITEM_OUTPUT,
        hostids: hostIds,
        filter: { [ITEM_KEY_PROPERTY]: customKeys },
        limit: ITEM_LIMIT,
      }),
    );
  }

  const responses = await Promise.all(requests);
  const seen = new Set<string>();
  const items: ZabbixItem[] = [];

  for (const response of responses) {
    for (const item of parseItems(response)) {
      const identity = `${item.hostId}|${item.key}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      items.push(item);
    }
  }

  return items;
}

function groupItemsByHost(items: ZabbixItem[]): Map<string, ZabbixItem[]> {
  const byHost = new Map<string, ZabbixItem[]>();
  for (const item of items) {
    const list = byHost.get(item.hostId) ?? [];
    list.push(item);
    byHost.set(item.hostId, list);
  }
  return byHost;
}

function firstExactValue(items: ZabbixItem[], key: string): number | null {
  for (const item of items) {
    if (item.key === key && item.lastValue !== null) return item.lastValue;
  }
  return null;
}

function pickCpu(items: ZabbixItem[], overrideKey: string | null): number | null {
  if (overrideKey !== null) return firstExactValue(items, overrideKey);

  const exact = firstExactValue(items, 'system.cpu.util');
  if (exact !== null) return exact;

  let idlePct: number | null = null;
  for (const item of items) {
    if (item.lastValue === null || !item.key.startsWith('system.cpu.util')) continue;
    if (item.key.includes('idle')) {
      idlePct = item.lastValue;
      continue;
    }
    return item.lastValue;
  }

  return idlePct === null ? null : 100 - idlePct;
}

function pickMemoryPct(items: ZabbixItem[], overrideKey: string | null): number | null {
  if (overrideKey !== null) return firstExactValue(items, overrideKey);

  const pused = firstExactValue(items, 'vm.memory.size[pused]');
  if (pused !== null) return pused;
  return firstExactValue(items, 'vm.memory.util');
}

function interfaceFromKey(key: string): string | null {
  const start = key.indexOf('[');
  if (start < 0) return null;
  const rest = key.slice(start + 1);
  const end = rest.search(/[,]/);
  const closing = rest.indexOf(']');
  const stop = end < 0 ? closing : end;
  const name = stop < 0 ? rest : rest.slice(0, stop);
  return name.length > 0 ? name : null;
}

function isLoopbackInterface(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized === 'lo' || normalized === 'loopback' || /^lo\d+$/.test(normalized);
}

function sumNetworkKbps(
  items: ZabbixItem[],
  overrideKey: string | null,
  prefix: string,
): number | null {
  let totalKbps = 0;
  let found = false;

  for (const item of items) {
    const matches = overrideKey === null ? item.key.startsWith(prefix) : item.key === overrideKey;
    if (!matches || item.lastValue === null) continue;

    const interfaceName = interfaceFromKey(item.key);
    if (interfaceName !== null && isLoopbackInterface(interfaceName)) continue;

    // Zabbix net.if.* items report bytes per second.
    totalKbps += (item.lastValue * 8) / 1000;
    found = true;
  }

  return found ? totalKbps : null;
}

/**
 * Polls Zabbix once for every bound host: standard or custom items provide
 * CPU/RAM/network, and active triggers above Average severity drive status.
 */
export async function collectZabbixMetrics(
  source: RawTelemetrySource,
  bindings: ZabbixNodeBinding[],
): Promise<NodeMetricUpdate[]> {
  if (bindings.length === 0) return [];

  const client = await createClient(source);

  const hostIds: string[] = [];
  const seenHostIds = new Set<string>();
  for (const binding of bindings) {
    const hostId = binding.hostId.trim();
    if (hostId.length === 0 || seenHostIds.has(hostId)) continue;
    seenHostIds.add(hostId);
    hostIds.push(hostId);
  }
  if (hostIds.length === 0) return [];

  const customKeys = collectCustomKeys(bindings);
  const [items, triggerPayload, hostPayload] = await Promise.all([
    fetchItems(client, hostIds, customKeys),
    callRpc(client, 'trigger.get', {
      output: ['triggerid', 'description', 'priority', 'value', 'lastchange'],
      selectHosts: ['hostid'],
      hostids: hostIds,
      only_true: true,
      active: true,
      monitored: true,
      min_severity: MIN_SEVERITY,
      limit: 500,
    }),
    callRpc(client, 'host.get', { output: ['hostid'], hostids: hostIds }),
  ]);

  const itemsByHost = groupItemsByHost(items);
  const triggersByHost = parseTriggers(triggerPayload);
  const knownHostIds = new Set(parseHosts(hostPayload).map((host) => host.hostId));
  const timestamp = Date.now();
  const updates: NodeMetricUpdate[] = [];

  for (const binding of bindings) {
    const hostId = binding.hostId.trim();
    const itemsForHost = itemsByHost.get(hostId) ?? [];
    const trigger = triggersByHost.get(hostId);

    if (!knownHostIds.has(hostId)) {
      updates.push({
        nodeId: binding.nodeId,
        status: 'down',
        metadata: { match: 'not-found', hostId },
        sourceId: source.id,
        origin: 'measured',
        timestamp,
      });
      continue;
    }

    const itemMap = binding.itemMap;
    const cpu = pickCpu(itemsForHost, itemMap?.cpuKey?.trim() || null);
    const memPct = pickMemoryPct(itemsForHost, itemMap?.memKey?.trim() || null);
    const netRxKbps = sumNetworkKbps(itemsForHost, itemMap?.netInKey?.trim() || null, 'net.if.in');
    const netTxKbps = sumNetworkKbps(
      itemsForHost,
      itemMap?.netOutKey?.trim() || null,
      'net.if.out',
    );

    const metadata: Record<string, string | number> = {};
    if (memPct !== null) metadata.memPct = round(memPct);
    if (netRxKbps !== null) metadata.netRxKbps = round(netRxKbps);
    if (netTxKbps !== null) metadata.netTxKbps = round(netTxKbps);
    if (trigger && trigger.description.length > 0) {
      metadata.activeTrigger = trigger.description;
    }

    const update: NodeMetricUpdate = {
      nodeId: binding.nodeId,
      status: triggerStatus(trigger),
      metadata,
      sourceId: source.id,
      origin: 'measured',
      timestamp,
    };
    if (cpu !== null) update.cpu = round(cpu);
    updates.push(update);
  }

  return updates;
}

export async function discoverZabbixHosts(
  source: RawTelemetrySource,
): Promise<ZabbixHostSummary[]> {
  const client = await createClient(source);
  const payload = await callRpc(client, 'host.get', {
    output: ['hostid', 'host', 'name', 'status', 'available'],
    limit: DEFAULT_HOST_LIMIT,
  });
  return parseHosts(payload);
}

export async function testZabbixSource(source: RawTelemetrySource): Promise<SourceTestResult> {
  const startedAt = Date.now();
  try {
    const client = await createClient(source);

    const countPayload = await callRpc(client, 'host.get', { countOutput: true });
    const hostCount =
      toNumber(countPayload) ?? (Array.isArray(countPayload) ? countPayload.length : 0);

    let version: string | null = null;
    try {
      version = asString(await callRpc(client, 'apiinfo.version', []));
    } catch {
      // Version is informational; a successful authenticated host.get is enough.
    }

    return {
      ok: true,
      status: 'ok',
      latencyMs: Date.now() - startedAt,
      message:
        version === null
          ? `Zabbix connected · ${hostCount} hosts`
          : `Zabbix v${version} · ${hostCount} hosts`,
      details: {
        version: version ?? 'unknown',
        hosts: hostCount,
        endpoint: client.endpoint,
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
