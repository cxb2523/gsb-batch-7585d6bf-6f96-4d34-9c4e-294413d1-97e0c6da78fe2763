import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeNextPath } from '../../src/core/auth';
import type { ApiTokenScope, VerifiedApiToken } from '../../src/core/auth/tokens';
import { resolveStoredSecret, sealSecret } from '../../src/core/telemetry/server/secrets';
import { validateTargetUrl } from '../../src/core/telemetry/server/ssrf';

const MANAGED_ENV_KEYS = [
  'ISOPULSE_DB_FILE',
  'ISOPULSE_PUBLIC_DEMO_DB_FILE',
  'ISOPULSE_DATA_FILE',
  'ISOPULSE_SECRET_KEY',
  'ISOPULSE_MCP_ENABLED',
  'ISOPULSE_MCP_TOKEN',
  'PORTAINER_API_KEY',
  'CLOUDFLARE_API_TOKEN',
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};

beforeEach(() => {
  envSnapshot = {};
  for (const key of MANAGED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) envSnapshot[key] = value;
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
    const value = envSnapshot[key];
    if (value !== undefined) process.env[key] = value;
  }
  envSnapshot = {};
});

describe('sanitizeNextPath open-redirect guard', () => {
  const allowedPaths = ['/es/cms', '/en/viewer?node=1', '/'];

  it.each(allowedPaths)('keeps the local path %s untouched', (candidate) => {
    expect(sanitizeNextPath(candidate)).toBe(candidate);
  });

  const blockedPaths = [
    '//evil.com',
    '/\\evil.com',
    '/\t/evil.com',
    '/\r\n/evil.com',
    'https://evil.com',
    'javascript:alert(1)',
  ];

  it.each(blockedPaths)('rejects %j and falls back to a local root path', (candidate) => {
    const sanitized = sanitizeNextPath(candidate);
    expect(sanitized).toBe('/');
    expect(sanitized).not.toBe(candidate);
    expect(sanitized.startsWith('//')).toBe(false);
  });

  it('falls back for missing or empty values', () => {
    expect(sanitizeNextPath(null)).toBe('/');
    expect(sanitizeNextPath(undefined)).toBe('/');
    expect(sanitizeNextPath('')).toBe('/');
  });
});

describe('secrets protected environment denylist', () => {
  const protectedReferences = [
    '${ISOPULSE_SECRET_KEY}',
    '${ISOPULSE_ADMIN_PASSWORD}',
    '${ISOPULSE_MCP_TOKEN}',
    '${AWS_SECRET_ACCESS_KEY}',
    '${PATH}',
  ];

  it.each(protectedReferences)('refuses to seal %s', (reference) => {
    expect(() => sealSecret(reference)).toThrow();
  });

  it('refuses to resolve a stored protected environment reference', () => {
    expect(() => resolveStoredSecret('env:ISOPULSE_SECRET_KEY')).toThrow();
    expect(() => resolveStoredSecret('env:AWS_SECRET_ACCESS_KEY')).toThrow();
    expect(() => resolveStoredSecret('env:PATH')).toThrow();
  });

  it('still seals and resolves ordinary connector environment references', () => {
    process.env.PORTAINER_API_KEY = 'portainer-connector-token';
    process.env.CLOUDFLARE_API_TOKEN = 'cloudflare-connector-token';

    const portainer = sealSecret('${PORTAINER_API_KEY}');
    const cloudflare = sealSecret('${CLOUDFLARE_API_TOKEN}');
    expect(portainer).toBe('env:PORTAINER_API_KEY');
    expect(cloudflare).toBe('env:CLOUDFLARE_API_TOKEN');
    expect(resolveStoredSecret(portainer)).toBe('portainer-connector-token');
    expect(resolveStoredSecret(cloudflare)).toBe('cloudflare-connector-token');
  });
});

describe('validateTargetUrl cloud metadata guard', () => {
  it('blocks the Oracle Cloud instance metadata endpoint', async () => {
    const result = await validateTargetUrl('http://192.0.0.192/opc/v2/instance/');
    expect(result.ok).toBe(false);
    expect(result.error).not.toBeNull();
    expect(result.error).toContain('192.0.0.192');
  });
});

interface RpcOutcome {
  status: number;
  payload: unknown;
}

let dbFile = '';
let dbModule: typeof import('../../src/core/db');
let tokensModule: typeof import('../../src/core/auth/tokens');
let storeModule: typeof import('../../src/core/cms/store');
let serverModule: typeof import('../../src/core/mcp/server');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`Expected ${label} to be an object`);
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Expected ${label} to be a finite number`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Expected ${label} to be a string`);
  return value;
}

function rpcBody(
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  const body: Record<string, unknown> = { jsonrpc: '2.0', id, method };
  if (params !== undefined) body.params = params;
  return body;
}

function toolCall(
  id: number,
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return rpcBody(id, 'tools/call', { name, arguments: args });
}

async function rpc(auth: VerifiedApiToken, body: unknown): Promise<RpcOutcome> {
  const response = await serverModule.handleMcpJsonRpc(body, auth);
  const text = await response.text();
  const payload: unknown = text.length === 0 ? null : JSON.parse(text);
  return { status: response.status, payload };
}

function rpcError(payload: unknown): { code: number; message: string } {
  const envelope = requireRecord(payload, 'JSON-RPC payload');
  const error = requireRecord(envelope.error, 'JSON-RPC error');
  return {
    code: requireNumber(error.code, 'error.code'),
    message: requireString(error.message, 'error.message'),
  };
}

function hasRpcError(payload: unknown): boolean {
  return isRecord(payload) && isRecord(payload.error);
}

async function createVerifiedToken(scope: ApiTokenScope): Promise<VerifiedApiToken> {
  const created = await tokensModule.createApiToken({
    name: `Security ${scope} agent`,
    scope,
    createdBy: 'security-hardening-test',
  });
  const auth = await tokensModule.verifyBearerToken(`Bearer ${created.rawToken}`);
  if (auth === null) throw new Error('Expected the freshly created token to verify');
  return auth;
}

async function removeDbFiles(filePath: string): Promise<void> {
  await Promise.all(
    ['', '-wal', '-shm'].map(async (suffix) => {
      const candidate = `${filePath}${suffix}`;
      if (existsSync(candidate)) await rm(candidate, { force: true });
    }),
  );
}

describe('MCP bind_node_telemetry scope and SSRF guard', () => {
  beforeEach(async () => {
    dbFile = path.join(os.tmpdir(), `isopulse-security-${randomUUID()}.db`);
    process.env.ISOPULSE_DB_FILE = dbFile;
    process.env.ISOPULSE_PUBLIC_DEMO_DB_FILE = `${dbFile}-demo`;
    // Never read the repository's data/cms-state.json during tests.
    process.env.ISOPULSE_DATA_FILE = path.join(
      os.tmpdir(),
      `isopulse-security-legacy-${randomUUID()}.json`,
    );
    process.env.ISOPULSE_SECRET_KEY = 'security-hardening-test-key-0123456789';
    process.env.ISOPULSE_MCP_ENABLED = 'true';

    vi.resetModules();
    dbModule = await import('../../src/core/db');
    tokensModule = await import('../../src/core/auth/tokens');
    storeModule = await import('../../src/core/cms/store');
    serverModule = await import('../../src/core/mcp/server');
    serverModule.resetMcpRateLimiterForTests();
  });

  afterEach(async () => {
    dbModule.closeDb();
    await removeDbFiles(dbFile);
    await removeDbFiles(`${dbFile}-demo`);
    vi.resetModules();
  });

  it('rejects a write token binding an active probe with -32003', async () => {
    const auth = await createVerifiedToken('write');

    const created = await rpc(
      auth,
      toolCall(1, 'upsert_node', { id: 'node-sec-scope', label: 'SEC SCOPE', type: 'server' }),
    );
    expect(created.status).toBe(200);

    const response = await rpc(
      auth,
      toolCall(2, 'bind_node_telemetry', {
        nodeId: 'node-sec-scope',
        telemetry: { probe: { url: 'http://127.0.0.1:9100/metrics' } },
      }),
    );

    expect(response.status).toBe(200);
    expect(rpcError(response.payload).code).toBe(-32003);
    expect(rpcError(response.payload).message).toMatch(/scope/i);

    const state = await storeModule.readCmsState();
    const node = state.topology.nodes.find((entry) => entry.id === 'node-sec-scope');
    expect(node?.telemetry).toBeUndefined();
  });

  it('rejects an admin token binding a cloud metadata probe URL cleanly', async () => {
    const auth = await createVerifiedToken('admin');

    const created = await rpc(
      auth,
      toolCall(1, 'upsert_node', { id: 'node-sec-ssrf', label: 'SEC SSRF', type: 'server' }),
    );
    expect(created.status).toBe(200);

    const response = await rpc(
      auth,
      toolCall(2, 'bind_node_telemetry', {
        nodeId: 'node-sec-ssrf',
        telemetry: { probe: { url: 'http://169.254.169.254/latest/meta-data/' } },
      }),
    );

    // The guard must surface a JSON-RPC error instead of throwing or writing.
    expect(response.status).toBe(200);
    expect(hasRpcError(response.payload)).toBe(true);
    expect(rpcError(response.payload).message).toMatch(/unsafe|blocked|ssrf|metadata/i);

    const state = await storeModule.readCmsState();
    const node = state.topology.nodes.find((entry) => entry.id === 'node-sec-ssrf');
    expect(node?.telemetry).toBeUndefined();
  });
});
