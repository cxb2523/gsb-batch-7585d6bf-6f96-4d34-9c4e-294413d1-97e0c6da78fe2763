import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
  type BinaryLike,
  type ScryptOptions,
} from 'node:crypto';
import { promisify } from 'node:util';
import type { AuthUser } from '../auth';
import { getDb } from '../db';
import { auditLogs, cmsDocuments, telemetrySources } from '../db/schema';
import { resolveStoredSecret, sealSecret } from '../telemetry/server/secrets';
import { validateTargetUrl } from '../telemetry/server/ssrf';
import type {
  TelemetrySourceKind,
  TopologyEdge,
  TopologyGroup,
  TopologyNode,
  TopologySchema,
} from '../telemetry/types';
import { readCmsState } from './store';
import type { CategoryDimension, CmsCategory, CmsDocPage, CmsProject, CmsState } from './types';

const DEFAULT_DOC_ID = 'default';
const ENVELOPE_FORMAT = 'isopulse-encrypted-backup';
const ENVELOPE_VERSION = 1;
const PAYLOAD_FORMAT = 'isopulse-backup-payload';
const PAYLOAD_VERSION = 1;
const KDF_NAME = 'scrypt';
const CIPHER_NAME = 'aes-256-gcm';
const SALT_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const AAD = Buffer.from('isopulse-encrypted-backup:v1', 'utf8');
const INVALID_BACKUP_ERROR = 'Invalid passphrase or corrupted backup file';
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const ENV_REF_PATTERN = /^\$\{([A-Z0-9_]+)\}$/;
const SOURCE_ID_PATTERN = /^src-[A-Za-z0-9-]{1,60}$/;
const ENV_PREFIX = 'env:';
const ENCRYPTED_PREFIX = 'enc:v1:';
const SOURCE_KINDS: ReadonlySet<string> = new Set([
  'active_probe',
  'glances',
  'portainer',
  'cloudflare',
  'zabbix',
]);
const SSRF_CHECKED_KINDS: ReadonlySet<TelemetrySourceKind> = new Set([
  'glances',
  'portainer',
  'zabbix',
]);
const NODE_TYPES: ReadonlySet<string> = new Set([
  'internet',
  'cdn',
  'lb',
  'frontend',
  'server',
  'db',
  'cache',
  'storage',
]);
const DEFAULT_POLL_INTERVAL_SEC = 15;
const MIN_POLL_INTERVAL_SEC = 5;
const MAX_POLL_INTERVAL_SEC = 300;
const IMPORT_FAILURE_LIMIT = 5;
const IMPORT_FAILURE_WINDOW_MS = 10 * 60 * 1000;

/** Minimum passphrase length, measured after trimming surrounding whitespace. */
export const MIN_BACKUP_PASSPHRASE_LENGTH = 12;
/** Upper bound for an encrypted backup payload (raw ciphertext bytes). */
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

export interface EncryptedBackupEnvelope {
  format: 'isopulse-encrypted-backup';
  version: 1;
  kdf: 'scrypt';
  kdfParams: { N: 32768; r: 8; p: 1; keyLen: 32 };
  cipher: 'aes-256-gcm';
  salt: string;
  iv: string;
  authTag: string;
  ciphertext: string;
  exportedAt: string;
}

export interface RestoreBackupSummary {
  nodes: number;
  edges: number;
  groups: number;
  sources: number;
}

export interface BackupRateLimitStatus {
  allowed: boolean;
  retryAfterSec: number;
}

export type BackupSourceSecret =
  | { mode: 'env'; ref: string }
  | { mode: 'raw'; value: string }
  | null;

export type BackupSourceConfig = Record<string, string | number | boolean>;

export interface BackupSourceRecord {
  id: string;
  name: string;
  kind: TelemetrySourceKind;
  enabled: boolean;
  pollIntervalSec: number;
  config: BackupSourceConfig;
  secret: BackupSourceSecret;
}

/** Plaintext document sealed inside the envelope (never contains auth material). */
interface BackupPayload {
  format: typeof PAYLOAD_FORMAT;
  version: typeof PAYLOAD_VERSION;
  exportedAt: string;
  cms: CmsState;
  sources: BackupSourceRecord[];
}

interface DecodedEnvelope {
  salt: Buffer;
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
}

interface ParsedBackupPayload {
  cms: CmsState;
  sources: BackupSourceRecord[];
}

interface PreparedSource {
  id: string;
  name: string;
  kind: TelemetrySourceKind;
  enabled: boolean;
  pollIntervalSec: number;
  config: BackupSourceConfig;
  sealedSecret: string | null;
}

const KDF_PARAMS: EncryptedBackupEnvelope['kdfParams'] = { N: 32768, r: 8, p: 1, keyLen: 32 };

type ScryptCallback = (err: Error | null, derivedKey: Buffer) => void;
type ScryptWithOptions = (
  password: BinaryLike,
  salt: BinaryLike,
  keylen: number,
  options: ScryptOptions,
  callback: ScryptCallback,
) => void;

const scryptAsync = promisify(scrypt as ScryptWithOptions);

const importFailures = new Map<string, { count: number; resetAt: number }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizePassphrase(passphrase: string): string {
  const normalized = passphrase.trim();
  if (normalized.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`,
    );
  }
  return normalized;
}

async function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  // The derived key only ever lives in memory and is zeroed by the caller.
  return await scryptAsync(passphrase, salt, KDF_PARAMS.keyLen, {
    N: KDF_PARAMS.N,
    r: KDF_PARAMS.r,
    p: KDF_PARAMS.p,
    maxmem: SCRYPT_MAXMEM,
  });
}

function encryptWithAad(key: Buffer, plaintext: Buffer): Omit<DecodedEnvelope, 'salt'> {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER_NAME, key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { iv, authTag, ciphertext };
}

function decryptWithAad(key: Buffer, decoded: DecodedEnvelope): Buffer {
  const decipher = createDecipheriv(CIPHER_NAME, key, decoded.iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(decoded.authTag);
  return Buffer.concat([decipher.update(decoded.ciphertext), decipher.final()]);
}

function decodeFixedBase64(value: unknown, expectedBytes: number): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(value)) return null;
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === expectedBytes ? decoded : null;
}

function decodeCiphertextBase64(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(value)) return null;
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 0) return null;
  if (decoded.length > MAX_BACKUP_BYTES) {
    throw new Error(
      `Invalid backup file: encrypted payload exceeds the ${MAX_BACKUP_BYTES / (1024 * 1024)} MB limit`,
    );
  }
  return decoded;
}

/**
 * Strict envelope validation. Every field is checked before any crypto runs so
 * unknown formats, weak KDF parameters or oversized payloads are rejected.
 */
function parseEncryptedEnvelope(value: unknown): DecodedEnvelope {
  if (!isRecord(value)) {
    throw new Error('Invalid backup file: expected a JSON object');
  }
  if (value.format !== ENVELOPE_FORMAT) {
    throw new Error('Invalid backup file: unsupported format');
  }
  if (value.version !== ENVELOPE_VERSION) {
    throw new Error('Invalid backup file: unsupported version');
  }
  if (value.kdf !== KDF_NAME) {
    throw new Error('Invalid backup file: unsupported key derivation function');
  }
  const kdfParams = value.kdfParams;
  if (
    !isRecord(kdfParams) ||
    kdfParams.N !== KDF_PARAMS.N ||
    kdfParams.r !== KDF_PARAMS.r ||
    kdfParams.p !== KDF_PARAMS.p ||
    kdfParams.keyLen !== KDF_PARAMS.keyLen
  ) {
    throw new Error('Invalid backup file: unsupported scrypt parameters');
  }
  if (value.cipher !== CIPHER_NAME) {
    throw new Error('Invalid backup file: unsupported cipher');
  }

  const salt = decodeFixedBase64(value.salt, SALT_BYTES);
  if (salt === null) throw new Error('Invalid backup file: malformed salt');

  const iv = decodeFixedBase64(value.iv, IV_BYTES);
  if (iv === null) throw new Error('Invalid backup file: malformed IV');

  const authTag = decodeFixedBase64(value.authTag, AUTH_TAG_BYTES);
  if (authTag === null) throw new Error('Invalid backup file: malformed authentication tag');

  const ciphertext = decodeCiphertextBase64(value.ciphertext);
  if (ciphertext === null) throw new Error('Invalid backup file: malformed ciphertext');

  if (typeof value.exportedAt !== 'string' || Number.isNaN(Date.parse(value.exportedAt))) {
    throw new Error('Invalid backup file: malformed exportedAt timestamp');
  }

  return { salt, iv, authTag, ciphertext };
}

function isSourceKind(value: unknown): value is TelemetrySourceKind {
  return typeof value === 'string' && SOURCE_KINDS.has(value);
}

function parseConfig(raw: unknown, label: string): BackupSourceConfig {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) {
    throw new Error(`Invalid backup payload: ${label}.config must be an object`);
  }
  const config: BackupSourceConfig = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      config[key] = entry;
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      config[key] = entry;
    } else {
      throw new Error(`Invalid backup payload: ${label}.config.${key} has an unsupported value`);
    }
  }
  return config;
}

function parseSecret(raw: unknown, label: string): BackupSourceSecret {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) {
    throw new Error(`Invalid backup payload: ${label}.secret must be an object or null`);
  }
  if (raw.mode === 'env') {
    if (typeof raw.ref !== 'string' || !ENV_REF_PATTERN.test(raw.ref)) {
      throw new Error(
        `Invalid backup payload: ${label}.secret.ref must be an environment reference like \${NAME}`,
      );
    }
    return { mode: 'env', ref: raw.ref };
  }
  if (raw.mode === 'raw') {
    if (typeof raw.value !== 'string' || raw.value.trim().length === 0) {
      throw new Error(`Invalid backup payload: ${label}.secret.value must be a non-empty string`);
    }
    return { mode: 'raw', value: raw.value };
  }
  throw new Error(`Invalid backup payload: ${label}.secret.mode must be "env" or "raw"`);
}

function clampPollIntervalSec(value: number): number {
  return Math.min(MAX_POLL_INTERVAL_SEC, Math.max(MIN_POLL_INTERVAL_SEC, Math.round(value)));
}

function parseBackupSource(raw: unknown, index: number): BackupSourceRecord {
  const label = `sources[${index}]`;
  if (!isRecord(raw)) {
    throw new Error(`Invalid backup payload: ${label} must be an object`);
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!SOURCE_ID_PATTERN.test(id)) {
    throw new Error(`Invalid backup payload: ${label}.id must be a src-* identifier`);
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length === 0 || name.length > 120) {
    throw new Error(`Invalid backup payload: ${label}.name must be 1-120 characters`);
  }

  if (!isSourceKind(raw.kind)) {
    throw new Error(
      `Invalid backup payload: ${label}.kind must be active_probe, glances, portainer, cloudflare, or zabbix`,
    );
  }

  if (typeof raw.enabled !== 'boolean') {
    throw new Error(`Invalid backup payload: ${label}.enabled must be a boolean`);
  }

  let pollIntervalSec = DEFAULT_POLL_INTERVAL_SEC;
  if (raw.pollIntervalSec !== undefined) {
    const interval = raw.pollIntervalSec;
    if (
      typeof interval !== 'number' ||
      !Number.isInteger(interval) ||
      interval < 1 ||
      interval > 86_400
    ) {
      throw new Error(`Invalid backup payload: ${label}.pollIntervalSec must be an integer`);
    }
    pollIntervalSec = clampPollIntervalSec(interval);
  }

  return {
    id,
    name,
    kind: raw.kind,
    enabled: raw.enabled,
    pollIntervalSec,
    config: parseConfig(raw.config, label),
    secret: parseSecret(raw.secret, label),
  };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isNumberArray(value: unknown, length: number): boolean {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  );
}

function isTopologyGroup(value: unknown): value is TopologyGroup {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    isNumberArray(value.bounds, 4)
  );
}

function isTopologyNode(value: unknown): value is TopologyNode {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    typeof value.type === 'string' &&
    NODE_TYPES.has(value.type) &&
    typeof value.groupId === 'string' &&
    isNumberArray(value.position, 2)
  );
}

function isTopologyEdge(value: unknown): value is TopologyEdge {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.from === 'string' &&
    typeof value.to === 'string'
  );
}

function isTopologySchema(value: unknown): value is TopologySchema {
  return (
    isRecord(value) &&
    Array.isArray(value.groups) &&
    value.groups.every(isTopologyGroup) &&
    Array.isArray(value.nodes) &&
    value.nodes.every(isTopologyNode) &&
    Array.isArray(value.edges) &&
    value.edges.every(isTopologyEdge)
  );
}

function isCategoryDimension(value: unknown): value is CategoryDimension {
  return (
    value === 'environment' || value === 'provider' || value === 'service' || value === 'general'
  );
}

function isCmsCategory(value: unknown): value is CmsCategory {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.color === 'string' &&
    isCategoryDimension(value.dimension)
  );
}

function isCmsProject(value: unknown): value is CmsProject {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.code === 'string' &&
    typeof value.docsMarkdown === 'string' &&
    isStringArray(value.categoryIds)
  );
}

function isCmsPage(value: unknown): value is CmsDocPage {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.docsMarkdown === 'string' &&
    typeof value.updatedAt === 'string' &&
    isStringArray(value.categoryIds) &&
    isStringArray(value.projectIds) &&
    isStringArray(value.nodeIds)
  );
}

function parseTypedArray<T>(
  value: unknown,
  guard: (entry: unknown) => entry is T,
  label: string,
): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`Invalid backup payload: ${label} must be an array`);
  }
  return value.map((entry, index) => {
    if (!guard(entry)) {
      throw new Error(`Invalid backup payload: ${label}[${index}] is malformed`);
    }
    return entry;
  });
}

function parseCmsPayload(raw: unknown): CmsState {
  if (!isRecord(raw)) {
    throw new Error('Invalid backup payload: cms must be an object');
  }
  const topology = raw.topology;
  if (!isTopologySchema(topology)) {
    throw new Error(
      'Invalid backup payload: cms.topology must contain arrays of valid nodes, edges and groups',
    );
  }

  return {
    version: typeof raw.version === 'number' && Number.isInteger(raw.version) ? raw.version : 1,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0
        ? raw.updatedAt
        : new Date().toISOString(),
    topology,
    categories: parseTypedArray(raw.categories, isCmsCategory, 'cms.categories'),
    projects: parseTypedArray(raw.projects, isCmsProject, 'cms.projects'),
    pages: parseTypedArray(raw.pages, isCmsPage, 'cms.pages'),
  };
}

function parseBackupPayload(raw: unknown): ParsedBackupPayload {
  if (!isRecord(raw)) {
    throw new Error('Invalid backup payload: expected an object');
  }
  if (raw.format !== PAYLOAD_FORMAT) {
    throw new Error('Invalid backup payload: unsupported format');
  }
  if (raw.version !== PAYLOAD_VERSION) {
    throw new Error('Invalid backup payload: unsupported version');
  }
  if (!Array.isArray(raw.sources)) {
    throw new Error('Invalid backup payload: sources must be an array');
  }

  const cms = parseCmsPayload(raw.cms);
  const sources = raw.sources.map((entry, index) => parseBackupSource(entry, index));
  return { cms, sources };
}

function parseConfigJson(raw: string): BackupSourceConfig {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const config: BackupSourceConfig = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
        config[key] = entry;
      }
    }
    return config;
  } catch {
    return {};
  }
}

function toBackupSource(row: typeof telemetrySources.$inferSelect): BackupSourceRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled === 1,
    pollIntervalSec: row.pollIntervalSec,
    config: parseConfigJson(row.configJson),
    secret: exportStoredSecret(row.secretEnc, row.name),
  };
}

/**
 * Converts the stored secret marker into the backup representation.
 * `env:` references are exported as `${NAME}` and never resolved; encrypted
 * values are decrypted in memory only so they can be re-sealed on restore.
 */
function exportStoredSecret(stored: string | null, sourceName: string): BackupSourceSecret {
  if (typeof stored !== 'string' || stored.length === 0) return null;

  if (stored.startsWith(ENV_PREFIX)) {
    const envName = stored.slice(ENV_PREFIX.length);
    if (envName.length === 0) return null;
    return { mode: 'env', ref: `\${${envName}}` };
  }

  if (stored.startsWith(ENCRYPTED_PREFIX)) {
    const decrypted = resolveStoredSecret(stored);
    if (decrypted === null) {
      throw new Error(
        `Cannot export telemetry source "${sourceName}": its stored secret could not be decrypted (verify ISOPULSE_SECRET_KEY)`,
      );
    }
    return { mode: 'raw', value: decrypted };
  }

  return null;
}

/**
 * Re-runs the Anti-SSRF guard on every URL that will drive server-side
 * requests, so a hand-crafted backup cannot smuggle a metadata target in.
 */
async function assertRestorableConfig(
  kind: TelemetrySourceKind,
  config: BackupSourceConfig,
  label: string,
): Promise<void> {
  const rawBaseUrl = config.baseUrl;
  if (rawBaseUrl !== undefined && typeof rawBaseUrl !== 'string') {
    throw new Error(`Invalid backup payload: ${label}.config.baseUrl must be a string`);
  }
  const baseUrl = typeof rawBaseUrl === 'string' ? rawBaseUrl.trim() : '';

  if (SSRF_CHECKED_KINDS.has(kind) && baseUrl.length === 0) {
    throw new Error(`Invalid backup payload: ${label}.config.baseUrl is required for ${kind}`);
  }
  if (baseUrl.length === 0) return;

  const target = await validateTargetUrl(baseUrl);
  if (!target.ok) {
    throw new Error(
      `Invalid backup payload: ${label}.config.baseUrl rejected by the anti-SSRF policy (${target.error ?? 'unsafe target'})`,
    );
  }
}

function sealBackupSecret(secret: BackupSourceSecret, label: string): string | null {
  if (secret === null) return null;
  try {
    return sealSecret(secret.mode === 'env' ? secret.ref : secret.value);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'secret sealing failed';
    throw new Error(`Cannot restore ${label}: ${message}`, { cause: err });
  }
}

/**
 * Validates every restored source before any database write: SSRF checks run
 * first and secrets are sealed with the destination instance key, so a missing
 * ISOPULSE_SECRET_KEY fails the whole import without partial state.
 */
async function prepareSources(sources: BackupSourceRecord[]): Promise<PreparedSource[]> {
  const seen = new Set<string>();
  for (const source of sources) {
    if (seen.has(source.id)) {
      throw new Error(`Invalid backup payload: duplicate source id ${source.id}`);
    }
    seen.add(source.id);
  }

  return await Promise.all(
    sources.map(async (source) => {
      const label = `source ${source.id}`;
      await assertRestorableConfig(source.kind, source.config, label);
      return {
        id: source.id,
        name: source.name,
        kind: source.kind,
        enabled: source.enabled,
        pollIntervalSec: source.pollIntervalSec,
        config: source.config,
        sealedSecret: sealBackupSecret(source.secret, label),
      };
    }),
  );
}

/**
 * Writes the restored CMS document, telemetry sources and the audit entry in a
 * single transaction. Either every row lands or nothing does, so a partial
 * restore can never leave `cms_documents` and `telemetry_sources` inconsistent
 * (AUD1-04).
 */
async function persistRestore(
  cms: CmsState,
  sources: PreparedSource[],
  actor: AuthUser | null,
): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();

  const next: CmsState = {
    ...cms,
    version: typeof cms.version === 'number' ? cms.version : 1,
    updatedAt: now,
    pages: Array.isArray(cms.pages) ? cms.pages : [],
  };
  const payloadJson = JSON.stringify(next);
  const updatedBy = actor?.username ?? 'local';

  await db.transaction(async (tx) => {
    await tx
      .insert(cmsDocuments)
      .values({
        id: DEFAULT_DOC_ID,
        version: next.version,
        payloadJson,
        updatedAt: now,
        updatedBy,
      })
      .onConflictDoUpdate({
        target: cmsDocuments.id,
        set: { version: next.version, payloadJson, updatedAt: now, updatedBy },
      });

    for (const source of sources) {
      const values = {
        id: source.id,
        name: source.name,
        kind: source.kind,
        enabled: source.enabled ? 1 : 0,
        pollIntervalSec: source.pollIntervalSec,
        configJson: JSON.stringify(source.config),
        secretEnc: source.sealedSecret,
        lastStatus: null,
        lastError: null,
        lastCheckedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      // Preserve the original `src-...` id so every node telemetry binding keeps
      // pointing at the very same source after a restore. Statements stay
      // sequential: a single SQLite transaction handle is not safe to fan out.
      // oxlint-disable-next-line no-await-in-loop
      await tx
        .insert(telemetrySources)
        .values(values)
        .onConflictDoUpdate({
          target: telemetrySources.id,
          set: {
            name: values.name,
            kind: values.kind,
            enabled: values.enabled,
            pollIntervalSec: values.pollIntervalSec,
            configJson: values.configJson,
            secretEnc: values.secretEnc,
            lastStatus: null,
            lastError: null,
            lastCheckedAt: null,
            updatedAt: now,
          },
        });
    }

    await tx.insert(auditLogs).values({
      actorUserId: actor?.id ?? null,
      actorUsername: updatedBy,
      action: 'cms.save',
      summary: `Saved topology (${next.topology.nodes.length} nodes, ${next.topology.edges.length} edges, ${next.projects.length} projects)`,
      createdAt: now,
    });
  });
}

/**
 * Builds an encrypted backup of the real instance database: the CMS document
 * plus telemetry sources. Auth material (users, sessions, api tokens, audit
 * logs) is never part of the payload.
 */
export async function createEncryptedBackup(passphrase: string): Promise<EncryptedBackupEnvelope> {
  const normalizedPassphrase = normalizePassphrase(passphrase);

  // Always the instance database: the public demo dataset is never exported.
  const cms = await readCmsState();
  const db = await getDb();
  const rows = await db.select().from(telemetrySources);

  const exportedAt = new Date().toISOString();
  const payload: BackupPayload = {
    format: PAYLOAD_FORMAT,
    version: PAYLOAD_VERSION,
    exportedAt,
    cms,
    sources: rows.map((row) => toBackupSource(row)),
  };

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const salt = randomBytes(SALT_BYTES);
  let key: Buffer | null = null;

  try {
    key = await deriveKey(normalizedPassphrase, salt);
    const sealed = encryptWithAad(key, plaintext);
    return {
      format: ENVELOPE_FORMAT,
      version: ENVELOPE_VERSION,
      kdf: KDF_NAME,
      kdfParams: { ...KDF_PARAMS },
      cipher: CIPHER_NAME,
      salt: salt.toString('base64'),
      iv: sealed.iv.toString('base64'),
      authTag: sealed.authTag.toString('base64'),
      ciphertext: sealed.ciphertext.toString('base64'),
      exportedAt,
    };
  } finally {
    key?.fill(0);
    plaintext.fill(0);
  }
}

/**
 * Decrypts and restores a backup. All structural validation, Anti-SSRF checks
 * and secret re-sealing happen before the first database write, so a rejected
 * import leaves existing state untouched.
 */
export async function restoreEncryptedBackup(
  envelope: unknown,
  passphrase: string,
  actor: AuthUser | null,
): Promise<RestoreBackupSummary> {
  const normalizedPassphrase = normalizePassphrase(passphrase);
  const decoded = parseEncryptedEnvelope(envelope);

  let payload: ParsedBackupPayload;
  const key = await deriveKey(normalizedPassphrase, decoded.salt);
  let plaintext: Buffer | null = null;

  try {
    try {
      plaintext = decryptWithAad(key, decoded);
    } catch {
      // Wrong passphrase, tampered ciphertext/IV/salt/authTag: fail closed.
      throw new Error(INVALID_BACKUP_ERROR);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext.toString('utf8'));
    } catch {
      throw new Error(INVALID_BACKUP_ERROR);
    }

    payload = parseBackupPayload(parsed);
  } finally {
    key.fill(0);
    plaintext?.fill(0);
  }

  const preparedSources = await prepareSources(payload.sources);

  await persistRestore(payload.cms, preparedSources, actor);

  // The in-process telemetry poller keeps a short-TTL cache keyed by source id
  // and does not expose a reset helper; entries expire within pollIntervalSec
  // and are re-fetched with the restored configuration automatically.
  return {
    nodes: payload.cms.topology.nodes.length,
    edges: payload.cms.topology.edges.length,
    groups: payload.cms.topology.groups.length,
    sources: preparedSources.length,
  };
}

function pruneExpiredFailures(now: number): void {
  for (const [key, entry] of importFailures) {
    if (entry.resetAt <= now) importFailures.delete(key);
  }
}

/** Peek at the failed-import budget for an actor/IP without consuming it. */
export function checkBackupImportRateLimit(key: string): BackupRateLimitStatus {
  const now = Date.now();
  const entry = importFailures.get(key);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= IMPORT_FAILURE_LIMIT) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/** Counts one failed import attempt inside the current 10-minute window. */
export function recordBackupImportFailure(key: string): void {
  const now = Date.now();
  pruneExpiredFailures(now);
  const entry = importFailures.get(key);
  if (!entry) {
    importFailures.set(key, { count: 1, resetAt: now + IMPORT_FAILURE_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

/** Clears the failure budget after a successful import. */
export function clearBackupImportFailures(key: string): void {
  importFailures.delete(key);
}

/** Test hook: drops every rate limiter bucket. */
export function resetBackupRateLimiterForTests(): void {
  importFailures.clear();
}
