import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  type ScryptOptions,
} from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  type EncryptedBackupEnvelope,
} from '../../src/core/cms/backup';
import { readCmsState, writeCmsState } from '../../src/core/cms/store';
import type { CmsState } from '../../src/core/cms/types';
import { closeDb, getDb } from '../../src/core/db';
import { apiTokens, sessions, telemetrySources, users } from '../../src/core/db/schema';
import {
  inspectStoredSecret,
  resolveStoredSecret,
  sealSecret,
} from '../../src/core/telemetry/server/secrets';

const MANAGED_ENV_KEYS = [
  'ISOPULSE_DB_FILE',
  'ISOPULSE_DATA_FILE',
  'ISOPULSE_SECRET_KEY',
  'ISOPULSE_ALLOW_PRIVATE_PROBES',
  'ISOPULSE_PROBE_ALLOWLIST',
  'ISOPULSE_PUBLIC_LANDING',
  'ISOPULSE_PUBLIC_DEMO',
  'PORTAINER_API_KEY',
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];
type AppDatabase = Awaited<ReturnType<typeof getDb>>;

const TEST_PASSPHRASE = 'correct-horse-battery-staple';
const WRONG_PASSPHRASE = 'this-is-the-wrong-passphrase';
const SECRET_KEY_A = 'instance-alpha-key-0123456789abcdef';
const SECRET_KEY_B = 'instance-bravo-key-fedcba9876543210';

const GLANCES_SOURCE_ID = 'src-glances-primary';
const PORTAINER_SOURCE_ID = 'src-portainer-edge';
const GLANCES_TOKEN = 'glances-live-token-8d3f1c2b';
const PORTAINER_ENV_VALUE = 'super-host-secret';

const SENTINEL_USERNAME = 'sentinel-user-9b71';
const SENTINEL_PASSWORD_HASH = 'scrypt$sentinel-salt$sentinel-password-hash-4c2a';
const SENTINEL_SESSION_HASH = 'sentinel-session-token-hash-31d7';
const SENTINEL_RAW_API_TOKEN = 'isp_live_sentinel_raw_api_token_5e9c';
const SENTINEL_TOKEN_HASH = 'sentinel-api-token-hash-77ab';

const AAD = Buffer.from('isopulse-encrypted-backup:v1', 'utf8');
const SCRYPT_OPTIONS: ScryptOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

interface DecryptedBackupPayload {
  format: string;
  version: number;
  exportedAt: string;
  cms: CmsState;
  sources: Array<{
    id: string;
    name: string;
    kind: string;
    enabled: boolean;
    pollIntervalSec: number;
    config: Record<string, string | number | boolean>;
    secret: { mode: string; ref?: string; value?: string } | null;
  }>;
}

let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};
let tmpDir = '';
let dbFileA = '';
let dbFileB = '';

function snapshotEnv(): void {
  envSnapshot = {};
  for (const key of MANAGED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) envSnapshot[key] = value;
    delete process.env[key];
  }
}

function restoreEnv(): void {
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
    const value = envSnapshot[key];
    if (value !== undefined) process.env[key] = value;
  }
  envSnapshot = {};
}

function ensure<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`);
  }
  return value;
}

/** Points the cached DB module at one isolated instance and master key. */
function useInstance(dbFile: string, secretKey: string | null): void {
  closeDb();
  process.env.ISOPULSE_DB_FILE = dbFile;
  // Never allow the repository's real data/cms-state.json to be read as a seed.
  process.env.ISOPULSE_DATA_FILE = path.join(tmpDir, 'never-created-cms-state.json');
  if (secretKey === null) delete process.env.ISOPULSE_SECRET_KEY;
  else process.env.ISOPULSE_SECRET_KEY = secretKey;
}

function flipBase64Byte(value: string): string {
  const bytes = Buffer.from(value, 'base64');
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  return bytes.toString('base64');
}

function buildSeedCms(): CmsState {
  return {
    version: 7,
    updatedAt: '2026-02-01T10:00:00.000Z',
    categories: [
      {
        id: 'cat-prod',
        name: 'Production',
        dimension: 'environment',
        color: '#34D399',
        description: 'Live workloads',
      },
    ],
    projects: [
      {
        id: 'proj-alpha',
        name: 'Alpha Platform',
        code: 'ALPHA',
        repoUrl: 'https://example.com/alpha',
        description: 'Primary platform',
        categoryIds: ['cat-prod'],
        docsMarkdown: '# Alpha Platform\n\nRunbook lives here.',
        links: [{ label: 'Docs', url: 'https://example.com/docs' }],
      },
    ],
    pages: [
      {
        id: 'page-runbook',
        title: 'Incident Runbook',
        summary: 'Triage steps',
        categoryIds: ['cat-prod'],
        projectIds: ['proj-alpha'],
        nodeIds: ['node-glances', 'node-portainer'],
        docsMarkdown: '# Incident Runbook\n\n- Check both sources',
        links: [{ label: 'Status', url: 'https://example.com/status' }],
        updatedAt: '2026-02-01T10:00:00.000Z',
      },
    ],
    topology: {
      groups: [
        {
          id: 'grp-core',
          label: 'CORE CLUSTER',
          color: '#2C3036',
          bounds: [-1, -1, 4, 4],
          categoryIds: ['cat-prod'],
          description: 'Core application tier',
        },
      ],
      nodes: [
        {
          id: 'node-glances',
          label: 'APP-NODE-01',
          type: 'server',
          groupId: 'grp-core',
          position: [0, 0],
          hostname: 'app-01.core.local',
          categoryIds: ['cat-prod'],
          projectIds: ['proj-alpha'],
          docsMarkdown: '## APP-NODE-01',
          telemetry: { glances: { sourceId: GLANCES_SOURCE_ID, containerName: 'isopulse-api' } },
        },
        {
          id: 'node-portainer',
          label: 'APP-NODE-02',
          type: 'server',
          groupId: 'grp-core',
          position: [1, 1],
          hostname: 'app-02.core.local',
          categoryIds: ['cat-prod'],
          projectIds: ['proj-alpha'],
          docsMarkdown: '## APP-NODE-02',
          telemetry: {
            portainer: { sourceId: PORTAINER_SOURCE_ID, serviceName: 'isopulse_api' },
          },
        },
      ],
      edges: [{ id: 'edge-glances-portainer', from: 'node-glances', to: 'node-portainer' }],
    },
  };
}

interface SeededInstance {
  cms: CmsState;
  glancesStoredSecret: string;
}

/** Seeds DB #1: CMS document plus an encrypted-secret and an env-ref source. */
async function seedPrimaryInstance(): Promise<SeededInstance> {
  useInstance(dbFileA, SECRET_KEY_A);

  const cms = buildSeedCms();
  await writeCmsState(cms, null, 'test seed');

  const glancesStoredSecret = ensure(sealSecret(GLANCES_TOKEN), 'sealed glances secret');
  const portainerStoredSecret = ensure(
    sealSecret(`\${PORTAINER_API_KEY}`),
    'sealed portainer env reference',
  );
  expect(portainerStoredSecret).toBe('env:PORTAINER_API_KEY');

  const now = new Date().toISOString();
  const database = await getDb();
  await database.insert(telemetrySources).values([
    {
      id: GLANCES_SOURCE_ID,
      name: 'Primary Glances',
      kind: 'glances',
      enabled: 1,
      pollIntervalSec: 20,
      configJson: JSON.stringify({
        baseUrl: 'http://10.20.4.11:61208',
        verifyTls: false,
      }),
      secretEnc: glancesStoredSecret,
      lastStatus: 'ok',
      lastError: null,
      lastCheckedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: PORTAINER_SOURCE_ID,
      name: 'Edge Portainer',
      kind: 'portainer',
      enabled: 1,
      pollIntervalSec: 30,
      configJson: JSON.stringify({
        baseUrl: 'https://10.20.4.12:9443',
        endpointId: 1,
      }),
      secretEnc: portainerStoredSecret,
      lastStatus: null,
      lastError: null,
      lastCheckedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  return { cms, glancesStoredSecret };
}

/** Independent envelope writer, used to craft payloads the API would never emit. */
function sealPayloadForTest(payload: unknown, passphrase: string): EncryptedBackupEnvelope {
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase.trim(), salt, 32, SCRYPT_OPTIONS);

  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      format: 'isopulse-encrypted-backup',
      version: 1,
      kdf: 'scrypt',
      kdfParams: { N: 32768, r: 8, p: 1, keyLen: 32 },
      cipher: 'aes-256-gcm',
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      exportedAt: new Date().toISOString(),
    };
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDecryptedBackupPayload(value: unknown): value is DecryptedBackupPayload {
  if (!isRecord(value)) return false;
  return (
    typeof value.format === 'string' &&
    typeof value.version === 'number' &&
    typeof value.exportedAt === 'string' &&
    isRecord(value.cms) &&
    Array.isArray(value.sources) &&
    value.sources.every((source) => isRecord(source))
  );
}

/** Independent envelope reader, used to inspect what the export really contains. */
function openEnvelopeForTest(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
): DecryptedBackupPayload {
  const key = scryptSync(
    passphrase.trim(),
    Buffer.from(envelope.salt, 'base64'),
    32,
    SCRYPT_OPTIONS,
  );

  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAAD(AAD);
  decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final(),
  ]);

  try {
    const parsed: unknown = JSON.parse(plaintext.toString('utf8'));
    if (!isDecryptedBackupPayload(parsed)) {
      throw new Error('Decrypted backup payload has an unexpected shape');
    }
    return parsed;
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}

function requireSourceList(database: AppDatabase) {
  return database.select().from(telemetrySources);
}

beforeEach(async () => {
  snapshotEnv();
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'isopulse-backup-'));
  dbFileA = path.join(tmpDir, 'instance-alpha.db');
  dbFileB = path.join(tmpDir, 'instance-bravo.db');
  process.env.PORTAINER_API_KEY = PORTAINER_ENV_VALUE;
  process.env.ISOPULSE_ALLOW_PRIVATE_PROBES = 'true';
  closeDb();
});

afterEach(async () => {
  closeDb();
  if (tmpDir.length > 0) {
    await rm(tmpDir, { recursive: true, force: true });
  }
  tmpDir = '';
  restoreEnv();
});

describe('backup passphrase policy', () => {
  it('rejects passphrases shorter than 12 characters on export', async () => {
    useInstance(dbFileA, SECRET_KEY_A);

    await Promise.all(
      ['', 'short-pass', 'elevenchars'].map(async (passphrase) => {
        await expect(createEncryptedBackup(passphrase)).rejects.toThrow(
          'Backup passphrase must be at least 12 characters',
        );
      }),
    );
  });

  it('measures the passphrase after trimming surrounding whitespace', async () => {
    useInstance(dbFileA, SECRET_KEY_A);

    await expect(createEncryptedBackup('    short-pw    ')).rejects.toThrow(
      /at least 12 characters/,
    );

    await writeCmsState(buildSeedCms(), null, 'test seed');
    const envelope = await createEncryptedBackup('   valid-passphrase-123   ');
    expect(envelope.format).toBe('isopulse-encrypted-backup');
  });

  it('rejects a short passphrase on restore before touching any state', async () => {
    useInstance(dbFileA, SECRET_KEY_A);

    await expect(restoreEncryptedBackup({}, 'short-pass', null)).rejects.toThrow(
      /at least 12 characters/,
    );
  });
});

describe('encrypted backup cross-instance roundtrip', () => {
  it('restores CMS, sources and re-seals secrets under a different master key', async () => {
    const { cms, glancesStoredSecret } = await seedPrimaryInstance();

    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);

    expect(envelope.format).toBe('isopulse-encrypted-backup');
    expect(envelope.version).toBe(1);
    expect(envelope.kdf).toBe('scrypt');
    expect(envelope.kdfParams).toEqual({ N: 32768, r: 8, p: 1, keyLen: 32 });
    expect(envelope.cipher).toBe('aes-256-gcm');
    expect(Buffer.from(envelope.salt, 'base64')).toHaveLength(32);
    expect(Buffer.from(envelope.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(envelope.authTag, 'base64')).toHaveLength(16);
    expect(envelope.exportedAt).toBeTruthy();
    expect(Number.isNaN(Date.parse(envelope.exportedAt))).toBe(false);

    const envelopeJson = JSON.stringify(envelope);
    expect(envelopeJson).not.toContain(GLANCES_TOKEN);
    expect(envelopeJson).not.toContain(PORTAINER_ENV_VALUE);

    // Fresh instance, different database, different master key.
    useInstance(dbFileB, SECRET_KEY_B);
    const summary = await restoreEncryptedBackup(envelope, TEST_PASSPHRASE, null);
    expect(summary).toEqual({ nodes: 2, edges: 1, groups: 1, sources: 2 });

    const restored = await readCmsState();
    expect(restored.topology).toEqual(cms.topology);
    expect(restored.categories).toEqual(cms.categories);
    expect(restored.projects).toEqual(cms.projects);
    expect(restored.pages).toEqual(cms.pages);

    const glancesNode = ensure(
      restored.topology.nodes.find((node) => node.id === 'node-glances'),
      'restored glances node',
    );
    expect(glancesNode.telemetry?.glances?.sourceId).toBe(GLANCES_SOURCE_ID);

    const portainerNode = ensure(
      restored.topology.nodes.find((node) => node.id === 'node-portainer'),
      'restored portainer node',
    );
    expect(portainerNode.telemetry?.portainer?.sourceId).toBe(PORTAINER_SOURCE_ID);

    const database = await getDb();
    const rows = await requireSourceList(database);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.id).toSorted()).toEqual(
      [GLANCES_SOURCE_ID, PORTAINER_SOURCE_ID].toSorted(),
    );

    const glancesRow = ensure(
      rows.find((row) => row.id === GLANCES_SOURCE_ID),
      'restored glances source row',
    );
    expect(glancesRow.secretEnc?.startsWith('enc:v1:')).toBe(true);
    // Re-sealed with the destination key, so the blob must differ from instance A.
    expect(glancesRow.secretEnc).not.toBe(glancesStoredSecret);
    expect(glancesRow.enabled).toBe(1);
    expect(glancesRow.pollIntervalSec).toBe(20);
    expect(JSON.parse(glancesRow.configJson)).toEqual({
      baseUrl: 'http://10.20.4.11:61208',
      verifyTls: false,
    });
    expect(resolveStoredSecret(glancesRow.secretEnc)).toBe(GLANCES_TOKEN);

    const portainerRow = ensure(
      rows.find((row) => row.id === PORTAINER_SOURCE_ID),
      'restored portainer source row',
    );
    expect(portainerRow.secretEnc).toBe('env:PORTAINER_API_KEY');
    expect(inspectStoredSecret(portainerRow.secretEnc)).toEqual({
      hasSecret: true,
      secretMode: 'env',
      secretEnvRef: '${PORTAINER_API_KEY}',
    });
    expect(resolveStoredSecret(portainerRow.secretEnc)).toBe(PORTAINER_ENV_VALUE);
    expect(JSON.parse(portainerRow.configJson)).toEqual({
      baseUrl: 'https://10.20.4.12:9443',
      endpointId: 1,
    });

    // The re-sealed blob is genuinely bound to key B: key A can no longer open it.
    process.env.ISOPULSE_SECRET_KEY = SECRET_KEY_A;
    expect(resolveStoredSecret(glancesRow.secretEnc)).toBeNull();
  });
});

describe('tamper and corruption rejection', () => {
  it('rejects a wrong passphrase with the shared corruption error', async () => {
    await seedPrimaryInstance();
    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);

    await expect(restoreEncryptedBackup(envelope, WRONG_PASSPHRASE, null)).rejects.toThrow(
      'Invalid passphrase or corrupted backup file',
    );
  });

  it('fails decryption when ciphertext, authTag, iv or salt is altered', async () => {
    await seedPrimaryInstance();
    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);

    const tamperedEnvelopes = (['ciphertext', 'authTag', 'iv', 'salt'] as const).map((field) => {
      const tampered = Object.assign({}, envelope, {
        [field]: flipBase64Byte(envelope[field]),
      });
      return { field, tampered };
    });

    await Promise.all(
      tamperedEnvelopes.map(async ({ field, tampered }) => {
        expect(tampered[field]).not.toBe(envelope[field]);
        await expect(restoreEncryptedBackup(tampered, TEST_PASSPHRASE, null)).rejects.toThrow(
          'Invalid passphrase or corrupted backup file',
        );
      }),
    );
  });

  it('rejects an unknown envelope format', async () => {
    await seedPrimaryInstance();
    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);

    await expect(
      restoreEncryptedBackup(
        { ...envelope, format: 'not-an-isopulse-backup' },
        TEST_PASSPHRASE,
        null,
      ),
    ).rejects.toThrow('Invalid backup file: unsupported format');
  });

  it('rejects an unsupported envelope version', async () => {
    await seedPrimaryInstance();
    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);

    await expect(
      restoreEncryptedBackup({ ...envelope, version: 2 }, TEST_PASSPHRASE, null),
    ).rejects.toThrow('Invalid backup file: unsupported version');
  });
});

describe('destination secret key requirements', () => {
  it('fails cleanly without ISOPULSE_SECRET_KEY and leaves existing state untouched', async () => {
    await seedPrimaryInstance();
    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);

    // Destination instance has no vault key at all.
    useInstance(dbFileB, null);
    expect(process.env.ISOPULSE_SECRET_KEY).toBeUndefined();

    await writeCmsState(buildSeedCms(), null, 'existing destination state');
    const now = new Date().toISOString();
    const database = await getDb();
    await database.insert(telemetrySources).values({
      id: 'src-existing-destination',
      name: 'Existing destination source',
      kind: 'glances',
      enabled: 1,
      pollIntervalSec: 15,
      configJson: JSON.stringify({ baseUrl: 'http://10.20.4.11:61208' }),
      secretEnc: null,
      lastStatus: null,
      lastError: null,
      lastCheckedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const cmsBefore = await readCmsState();
    const sourcesBefore = await requireSourceList(database);

    await expect(restoreEncryptedBackup(envelope, TEST_PASSPHRASE, null)).rejects.toThrow(
      /ISOPULSE_SECRET_KEY/,
    );

    expect(await readCmsState()).toEqual(cmsBefore);
    const sourcesAfter = await requireSourceList(database);
    expect(sourcesAfter).toEqual(sourcesBefore);
    expect(sourcesAfter.map((row) => row.id)).toEqual(['src-existing-destination']);
  });
});

describe('anti-SSRF on restore', () => {
  it('rejects a crafted backup whose source baseUrl targets cloud metadata', async () => {
    const { cms } = await seedPrimaryInstance();
    const cmsBefore = await readCmsState();

    const maliciousPayload = {
      format: 'isopulse-backup-payload',
      version: 1,
      exportedAt: new Date().toISOString(),
      cms,
      sources: [
        {
          id: 'src-evil-metadata',
          name: 'Metadata probe',
          kind: 'glances',
          enabled: true,
          pollIntervalSec: 15,
          config: { baseUrl: 'http://169.254.169.254/latest/meta-data' },
          secret: null,
        },
      ],
    };

    const envelope = sealPayloadForTest(maliciousPayload, TEST_PASSPHRASE);

    await expect(restoreEncryptedBackup(envelope, TEST_PASSPHRASE, null)).rejects.toThrow(
      /anti-SSRF/,
    );

    expect(await readCmsState()).toEqual(cmsBefore);
    const database = await getDb();
    expect(await requireSourceList(database)).toHaveLength(2);
  });
});

describe('zero user and token leakage', () => {
  it('never includes users, sessions, api tokens or resolved env secrets in the backup', async () => {
    await seedPrimaryInstance();

    const database = await getDb();
    const now = new Date().toISOString();
    await database.insert(users).values({
      id: 'usr-sentinel',
      username: SENTINEL_USERNAME,
      displayName: 'Sentinel User',
      role: 'admin',
      passwordHash: SENTINEL_PASSWORD_HASH,
      createdAt: now,
      updatedAt: now,
    });
    await database.insert(sessions).values({
      tokenHash: SENTINEL_SESSION_HASH,
      userId: 'usr-sentinel',
      expiresAt: Date.now() + 60_000,
      createdAt: now,
    });
    await database.insert(apiTokens).values({
      id: 'tok-sentinel',
      name: 'Sentinel token',
      prefix: 'isp_live_sentinel',
      tokenHash: SENTINEL_TOKEN_HASH,
      scope: 'admin',
      createdBy: SENTINEL_USERNAME,
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: now,
    });

    // Prove the auth material really exists in the source instance.
    expect(await database.select().from(users)).toHaveLength(1);
    expect(await database.select().from(sessions)).toHaveLength(1);
    expect(await database.select().from(apiTokens)).toHaveLength(1);

    const envelope = await createEncryptedBackup(TEST_PASSPHRASE);
    const payload = openEnvelopeForTest(envelope, TEST_PASSPHRASE);

    const envelopeJson = JSON.stringify(envelope);
    const payloadJson = JSON.stringify(payload);

    // Nothing secret reaches the serialized envelope, including the env value.
    for (const forbidden of [
      GLANCES_TOKEN,
      PORTAINER_ENV_VALUE,
      SENTINEL_RAW_API_TOKEN,
      SENTINEL_TOKEN_HASH,
      SENTINEL_PASSWORD_HASH,
      SENTINEL_SESSION_HASH,
    ]) {
      expect(envelopeJson).not.toContain(forbidden);
    }

    // Inside the encrypted payload only the source secret may appear (it is
    // re-sealed on restore); auth material and resolved env values never do.
    for (const forbidden of [
      PORTAINER_ENV_VALUE,
      SENTINEL_USERNAME,
      SENTINEL_PASSWORD_HASH,
      SENTINEL_SESSION_HASH,
      SENTINEL_RAW_API_TOKEN,
      SENTINEL_TOKEN_HASH,
    ]) {
      expect(payloadJson).not.toContain(forbidden);
    }

    expect(Object.keys(payload).toSorted()).toEqual([
      'cms',
      'exportedAt',
      'format',
      'sources',
      'version',
    ]);
    for (const authTable of ['users', 'sessions', 'api_tokens', 'password_hash', 'token_hash']) {
      expect(payloadJson).not.toContain(`"${authTable}"`);
    }

    const portainerSource = ensure(
      payload.sources.find((source) => source.id === PORTAINER_SOURCE_ID),
      'backed up portainer source',
    );
    // Env references travel verbatim; the resolved host secret never does.
    expect(portainerSource.secret).toEqual({ mode: 'env', ref: '${PORTAINER_API_KEY}' });
    expect(payload.sources).toHaveLength(2);
  });
});
