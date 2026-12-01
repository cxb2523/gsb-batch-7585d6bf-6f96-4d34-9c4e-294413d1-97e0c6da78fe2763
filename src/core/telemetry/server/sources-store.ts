import { randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { recordAudit, type AuthUser } from '../../auth';
import { getDb } from '../../db';
import { telemetrySources } from '../../db/schema';
import type { TelemetrySourceKind, TelemetrySourcePublic, TelemetrySourceSummary } from '../types';
import { inspectStoredSecret, sealSecret } from './secrets';
import { validateTargetUrl } from './ssrf';

export interface TelemetrySourceWriteInput {
  name: string;
  kind: TelemetrySourceKind;
  enabled?: boolean;
  pollIntervalSec?: number;
  config?: Record<string, string | number | boolean>;
  /** Optional secret value: either "${ENV_VAR_NAME}" or a raw secret (requires ISOPULSE_SECRET_KEY) or "" to clear; omit/undefined on update to keep existing secret */
  secret?: string;
}

export interface SourceTestResult {
  ok: boolean;
  status: 'ok' | 'degraded' | 'error';
  latencyMs: number;
  message: string;
  details?: Record<string, string | number | boolean>;
}

export type SourceCheckStatus = 'ok' | 'degraded' | 'error';

export interface RawTelemetrySource {
  id: string;
  name: string;
  kind: TelemetrySourceKind;
  enabled: boolean;
  pollIntervalSec: number;
  config: Record<string, string | number | boolean>;
  /** Encrypted blob or `env:NAME`; never a plaintext secret. Resolve in memory only. */
  storedSecret: string | null;
  lastStatus: SourceCheckStatus | null;
  lastError: string | null;
  lastCheckedAt: string | null;
}

type TelemetrySourceRow = typeof telemetrySources.$inferSelect;
type SourceKind = TelemetrySourceKind;

const SOURCE_KINDS: readonly SourceKind[] = [
  'active_probe',
  'glances',
  'portainer',
  'cloudflare',
  'zabbix',
];
const DEFAULT_POLL_INTERVAL_SEC = 15;
const MIN_POLL_INTERVAL_SEC = 5;
const MAX_POLL_INTERVAL_SEC = 300;

function isSourceKind(value: string): value is SourceKind {
  return (SOURCE_KINDS as readonly string[]).includes(value);
}

function clampPollIntervalSec(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_POLL_INTERVAL_SEC;
  }
  return Math.min(MAX_POLL_INTERVAL_SEC, Math.max(MIN_POLL_INTERVAL_SEC, Math.round(value)));
}

function normalizeConfig(value: unknown): Record<string, string | number | boolean> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const config: Record<string, string | number | boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
      config[key] = entry;
    }
  }
  return config;
}

function parseConfigJson(raw: string): Record<string, string | number | boolean> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return normalizeConfig(parsed);
  } catch {
    return {};
  }
}

function summarize(row: TelemetrySourceRow): TelemetrySourceSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled === 1,
    pollIntervalSec: row.pollIntervalSec,
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    lastCheckedAt: row.lastCheckedAt ?? null,
  };
}

function toPublic(row: TelemetrySourceRow): TelemetrySourcePublic {
  const inspection = inspectStoredSecret(row.secretEnc);
  return {
    ...summarize(row),
    config: parseConfigJson(row.configJson),
    hasSecret: inspection.hasSecret,
    secretMode: inspection.secretMode,
    secretEnvRef: inspection.secretEnvRef,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toRaw(row: TelemetrySourceRow): RawTelemetrySource {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled === 1,
    pollIntervalSec: row.pollIntervalSec,
    config: parseConfigJson(row.configJson),
    storedSecret: row.secretEnc ?? null,
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    lastCheckedAt: row.lastCheckedAt ?? null,
  };
}

async function validateConfig(
  kind: SourceKind,
  config: Record<string, string | number | boolean>,
): Promise<void> {
  const baseUrlValue = config.baseUrl;
  const baseUrl = typeof baseUrlValue === 'string' ? baseUrlValue.trim() : '';

  const zoneTagValue = config.zoneTag;
  const zoneTag = typeof zoneTagValue === 'string' ? zoneTagValue.trim() : '';

  if (kind === 'cloudflare') {
    // Cloudflare always uses its fixed GraphQL endpoint, so baseUrl is not required.
    if (zoneTag.length === 0) {
      throw new Error('zoneTag is required for cloudflare telemetry sources');
    }
    return;
  }

  if (kind === 'glances' || kind === 'portainer' || kind === 'zabbix') {
    if (baseUrl.length === 0) {
      throw new Error(`baseUrl is required for ${kind} telemetry sources`);
    }
  }

  if (baseUrl.length === 0) return;

  const target = await validateTargetUrl(baseUrl);
  if (!target.ok) {
    throw new Error(`Invalid ${kind} baseUrl: ${target.error ?? 'unsafe target'}`);
  }
}

/**
 * Lists sources for the admin API. `includeConfig: false` returns summaries
 * only (safe for dashboards); config never contains secret material.
 */
export async function listTelemetrySources(
  includeConfig: boolean,
): Promise<Array<TelemetrySourcePublic | TelemetrySourceSummary>> {
  const db = await getDb();
  const rows = await db.select().from(telemetrySources).orderBy(asc(telemetrySources.name));
  return rows.map((row) => (includeConfig ? toPublic(row) : summarize(row)));
}

export async function getTelemetrySourceById(id: string): Promise<TelemetrySourcePublic | null> {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.id, id))
    .limit(1);
  return row ? toPublic(row) : null;
}

export async function createTelemetrySource(
  input: TelemetrySourceWriteInput,
  actor: AuthUser | null,
): Promise<TelemetrySourcePublic> {
  const name = input.name.trim();
  if (name.length === 0) throw new Error('Telemetry source name is required');

  const kindValue: string = input.kind;
  if (!isSourceKind(kindValue)) {
    throw new Error(`Unsupported telemetry source kind: ${kindValue}`);
  }
  const kind: SourceKind = kindValue;

  const config = normalizeConfig(input.config ?? {});
  await validateConfig(kind, config);

  let storedSecret: string | null = null;
  if (input.secret !== undefined) {
    storedSecret = sealSecret(input.secret);
  }

  const now = new Date().toISOString();
  const id = `src-${randomBytes(6).toString('hex')}`;
  const db = await getDb();
  await db.insert(telemetrySources).values({
    id,
    name,
    kind,
    enabled: input.enabled === false ? 0 : 1,
    pollIntervalSec: clampPollIntervalSec(input.pollIntervalSec),
    configJson: JSON.stringify(config),
    secretEnc: storedSecret,
    lastStatus: null,
    lastError: null,
    lastCheckedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  await recordAudit(actor, 'source.create', `Created telemetry source ${name} (${kind})`);

  const [row] = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.id, id))
    .limit(1);
  if (!row) throw new Error('Telemetry source was created but could not be read back');
  return toPublic(row);
}

export async function updateTelemetrySource(
  id: string,
  input: Partial<TelemetrySourceWriteInput>,
  actor: AuthUser | null,
): Promise<TelemetrySourcePublic | null> {
  const db = await getDb();
  const [existing] = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.id, id))
    .limit(1);
  if (!existing) return null;

  let nextKind: SourceKind = existing.kind;
  if (input.kind !== undefined) {
    const kindValue: string = input.kind;
    if (!isSourceKind(kindValue)) {
      throw new Error(`Unsupported telemetry source kind: ${kindValue}`);
    }
    nextKind = kindValue;
  }

  const nextConfig =
    input.config !== undefined
      ? normalizeConfig(input.config)
      : parseConfigJson(existing.configJson);
  await validateConfig(nextKind, nextConfig);

  let nextName = existing.name;
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length === 0) throw new Error('Telemetry source name is required');
    nextName = name;
  }

  const nextEnabled = input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0;
  const nextPollInterval =
    input.pollIntervalSec === undefined
      ? existing.pollIntervalSec
      : clampPollIntervalSec(input.pollIntervalSec);

  let nextSecret = existing.secretEnc;
  if (input.secret !== undefined) {
    nextSecret = sealSecret(input.secret);
  }

  const now = new Date().toISOString();
  await db
    .update(telemetrySources)
    .set({
      name: nextName,
      kind: nextKind,
      enabled: nextEnabled,
      pollIntervalSec: nextPollInterval,
      configJson: JSON.stringify(nextConfig),
      secretEnc: nextSecret,
      updatedAt: now,
    })
    .where(eq(telemetrySources.id, id));

  await recordAudit(actor, 'source.update', `Updated telemetry source ${nextName}`);

  const [row] = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.id, id))
    .limit(1);
  return row ? toPublic(row) : null;
}

export async function deleteTelemetrySource(id: string, actor: AuthUser | null): Promise<boolean> {
  const db = await getDb();
  const [existing] = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.id, id))
    .limit(1);
  if (!existing) return false;

  await db.delete(telemetrySources).where(eq(telemetrySources.id, id));
  await recordAudit(actor, 'source.delete', `Deleted telemetry source ${existing.name}`);
  return true;
}

/** Internal poller helper: enabled sources with their encrypted/env secret marker. */
export async function getEnabledRawSources(): Promise<RawTelemetrySource[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.enabled, 1))
    .orderBy(asc(telemetrySources.name));
  return rows.map(toRaw);
}

/** Internal connector test helper. */
export async function getRawTelemetrySourceById(id: string): Promise<RawTelemetrySource | null> {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(telemetrySources)
    .where(eq(telemetrySources.id, id))
    .limit(1);
  return row ? toRaw(row) : null;
}

/** Records the outcome of the most recent connector poll or admin test. */
export async function recordSourceCheckStatus(
  id: string,
  status: SourceCheckStatus,
  error: string | null,
): Promise<void> {
  const db = await getDb();
  await db
    .update(telemetrySources)
    .set({
      lastStatus: status,
      lastError: error,
      lastCheckedAt: new Date().toISOString(),
    })
    .where(eq(telemetrySources.id, id));
}
