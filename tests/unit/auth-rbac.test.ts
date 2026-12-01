import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const MANAGED_ENV_KEYS = [
  'ISOPULSE_DB_FILE',
  'ISOPULSE_ADMIN_USER',
  'ISOPULSE_ADMIN_PASSWORD',
  'ISOPULSE_AUTH_ENABLED',
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};
let auth!: typeof import('../../src/core/auth');
let db!: typeof import('../../src/core/db');
let dbFile = '';
const ADMIN_PASSWORD = 'admin-bootstrap-password';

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

async function removeDbFiles(filePath: string): Promise<void> {
  await Promise.all(
    ['', '-wal', '-shm'].map(async (suffix) => {
      const candidate = `${filePath}${suffix}`;
      if (existsSync(candidate)) {
        await rm(candidate, { force: true });
      }
    }),
  );
}

beforeEach(async () => {
  snapshotEnv();
  dbFile = path.join(os.tmpdir(), `isopulse-auth-test-${randomUUID()}.db`);
  process.env.ISOPULSE_DB_FILE = dbFile;
  process.env.ISOPULSE_ADMIN_USER = 'admin';
  process.env.ISOPULSE_ADMIN_PASSWORD = ADMIN_PASSWORD;

  vi.resetModules();
  db = await import('../../src/core/db');
  auth = await import('../../src/core/auth');
});

afterEach(async () => {
  db.closeDb();
  await removeDbFiles(dbFile);
  restoreEnv();
});

function sessionRequest(rawToken: string): Request {
  return new Request('https://isopulse.example/api/auth/me', {
    headers: { cookie: `${auth.SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}` },
  });
}

describe('password hashing', () => {
  it('roundtrips a password with scrypt', () => {
    const stored = auth.hashPassword('correct horse battery staple');
    expect(stored.startsWith('scrypt$')).toBe(true);
    expect(stored).not.toContain('correct horse battery staple');
    expect(auth.verifyPassword('correct horse battery staple', stored)).toBe(true);
  });

  it('rejects a wrong password', () => {
    const stored = auth.hashPassword('correct horse battery staple');
    expect(auth.verifyPassword('wrong password', stored)).toBe(false);
  });

  it('uses a unique salt per hash', () => {
    expect(auth.hashPassword('same-password')).not.toBe(auth.hashPassword('same-password'));
  });

  it('rejects malformed stored hashes without throwing', () => {
    expect(auth.verifyPassword('anything', '')).toBe(false);
    expect(auth.verifyPassword('anything', 'plaintext')).toBe(false);
    expect(auth.verifyPassword('anything', 'scrypt$only-salt')).toBe(false);
    expect(auth.verifyPassword('anything', 'bcrypt$salt$hash')).toBe(false);
    expect(auth.verifyPassword('anything', 'scrypt$$')).toBe(false);
  });
});

describe('isSameOriginRequest', () => {
  it('allows a request whose Origin matches the URL host', () => {
    const request = new Request('https://isopulse.example/api/auth/login', {
      headers: { origin: 'https://isopulse.example' },
    });
    expect(auth.isSameOriginRequest(request)).toBe(true);
  });

  it('allows a matching Host header', () => {
    const request = new Request('https://internal:4321/api/auth/login', {
      headers: { host: 'isopulse.example', origin: 'https://isopulse.example' },
    });
    expect(auth.isSameOriginRequest(request)).toBe(true);
  });

  it('allows a matching X-Forwarded-Host (reverse proxy / Cloudflare Tunnel)', () => {
    const request = new Request('http://127.0.0.1:4321/api/auth/login', {
      headers: {
        'x-forwarded-host': 'isopulse.cutillaslab.xyz',
        origin: 'https://isopulse.cutillaslab.xyz',
      },
    });
    expect(auth.isSameOriginRequest(request)).toBe(true);
  });

  it('uses the first entry of a comma separated X-Forwarded-Host', () => {
    const request = new Request('http://127.0.0.1:4321/api/auth/login', {
      headers: {
        'x-forwarded-host': 'isopulse.cutillaslab.xyz, proxy.internal',
        origin: 'https://isopulse.cutillaslab.xyz',
      },
    });
    expect(auth.isSameOriginRequest(request)).toBe(true);
  });

  it('allows requests without an Origin header', () => {
    const request = new Request('https://isopulse.example/api/auth/login');
    expect(auth.isSameOriginRequest(request)).toBe(true);
  });

  it('rejects a cross-origin request', () => {
    const request = new Request('https://isopulse.example/api/auth/login', {
      headers: { origin: 'https://evil.example' },
    });
    expect(auth.isSameOriginRequest(request)).toBe(false);
  });

  it('rejects an unparseable Origin header', () => {
    const request = new Request('https://isopulse.example/api/auth/login', {
      headers: { origin: 'not a url' },
    });
    expect(auth.isSameOriginRequest(request)).toBe(false);
  });
});

describe('role permissions', () => {
  it('allows admin and editor to edit', () => {
    expect(auth.canEditRole('admin')).toBe(true);
    expect(auth.canEditRole('editor')).toBe(true);
  });

  it('denies viewer and missing roles', () => {
    expect(auth.canEditRole('viewer')).toBe(false);
    expect(auth.canEditRole(undefined)).toBe(false);
    expect(auth.canEditRole(null)).toBe(false);
  });
});

describe('login rate limiting', () => {
  it('allows the configured number of attempts then blocks', () => {
    auth.resetLoginRateLimit('203.0.113.9');
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      const result = auth.checkLoginRateLimit('203.0.113.9');
      expect(result.allowed).toBe(true);
      expect(result.retryAfterSec).toBe(0);
    }

    const blocked = auth.checkLoginRateLimit('203.0.113.9');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });

  it('tracks each IP independently', () => {
    auth.resetLoginRateLimit('198.51.100.1');
    auth.resetLoginRateLimit('198.51.100.2');
    for (let attempt = 0; attempt < 8; attempt += 1) {
      auth.checkLoginRateLimit('198.51.100.1');
    }
    expect(auth.checkLoginRateLimit('198.51.100.1').allowed).toBe(false);
    expect(auth.checkLoginRateLimit('198.51.100.2').allowed).toBe(true);
  });

  it('resetLoginRateLimit clears the block', () => {
    auth.resetLoginRateLimit('192.0.2.44');
    for (let attempt = 0; attempt < 9; attempt += 1) {
      auth.checkLoginRateLimit('192.0.2.44');
    }
    expect(auth.checkLoginRateLimit('192.0.2.44').allowed).toBe(false);

    auth.resetLoginRateLimit('192.0.2.44');
    expect(auth.checkLoginRateLimit('192.0.2.44').allowed).toBe(true);
  });
});

describe('database-backed auth lifecycle', () => {
  it('bootstraps exactly one admin', async () => {
    await auth.ensureBootstrapAdmin();
    await auth.ensureBootstrapAdmin();
    const users = await auth.listUsers();
    expect(users).toHaveLength(1);
    expect(users[0]?.username).toBe('admin');
    expect(users[0]?.role).toBe('admin');
  });

  it('authenticates the bootstrap admin and rejects a wrong password', async () => {
    await auth.ensureBootstrapAdmin();

    expect(await auth.authenticateUser('admin', 'wrong-password')).toBeNull();
    expect(await auth.authenticateUser('missing-user', ADMIN_PASSWORD)).toBeNull();

    const result = await auth.authenticateUser('ADMIN', ADMIN_PASSWORD);
    expect(result).not.toBeNull();
    expect(result?.user.username).toBe('admin');
    expect(result?.user.role).toBe('admin');
    expect(result?.rawToken).toHaveLength(64);
  });

  it('resolves a created session and rejects it after revocation', async () => {
    await auth.ensureBootstrapAdmin();
    const login = await auth.authenticateUser('admin', ADMIN_PASSWORD);
    if (login === null) throw new Error('Expected bootstrap admin login to succeed');
    const { user, rawToken } = login;

    const resolved = await auth.resolveSessionFromRequest(sessionRequest(rawToken));
    expect(resolved).toEqual(user);

    await auth.revokeSessionFromRequest(sessionRequest(rawToken), user);
    expect(await auth.resolveSessionFromRequest(sessionRequest(rawToken))).toBeNull();
  });

  it('rejects a forged session token and a request without a cookie', async () => {
    await auth.ensureBootstrapAdmin();
    expect(await auth.resolveSessionFromRequest(sessionRequest('deadbeef'.repeat(8)))).toBeNull();
    expect(
      await auth.resolveSessionFromRequest(new Request('https://isopulse.example/api/auth/me')),
    ).toBeNull();
  });

  it('creates, lists and deletes users while auditing actions', async () => {
    await auth.ensureBootstrapAdmin();
    const login = await auth.authenticateUser('admin', ADMIN_PASSWORD);
    expect(login).not.toBeNull();
    const actor = login?.user ?? null;

    const created = await auth.createUser(
      {
        username: 'editor.one',
        displayName: 'Editor One',
        role: 'editor',
        password: 'editor-password-1',
      },
      actor,
    );
    expect(created.username).toBe('editor.one');
    expect(created.role).toBe('editor');

    const listed = await auth.listUsers();
    expect(listed.map((user) => user.username)).toEqual(['admin', 'editor.one']);

    expect(await auth.deleteUserById(created.id, actor)).toBe(true);
    expect((await auth.listUsers()).map((user) => user.username)).toEqual(['admin']);
    expect(await auth.deleteUserById(created.id, actor)).toBe(false);

    const logs = await auth.listAuditLogs();
    const actions = logs.map((entry) => entry.action);
    expect(actions).toContain('auth.login');
    expect(actions).toContain('user.create');
    expect(actions).toContain('user.delete');
    expect(logs.some((entry) => entry.actorUsername === 'admin')).toBe(true);
  });

  it('validates new user input', async () => {
    await auth.ensureBootstrapAdmin();
    await expect(
      auth.createUser(
        { username: 'ab', displayName: '', role: 'viewer', password: 'long-enough-pw' },
        null,
      ),
    ).rejects.toThrow(/Username/);
    await expect(
      auth.createUser(
        { username: 'valid.user', displayName: '', role: 'viewer', password: 'short' },
        null,
      ),
    ).rejects.toThrow(/Password/);
  });

  it('protects the last admin and self-deletion', async () => {
    await auth.ensureBootstrapAdmin();
    const login = await auth.authenticateUser('admin', ADMIN_PASSWORD);
    expect(login).not.toBeNull();
    const admin = login?.user;
    expect(admin).toBeDefined();
    if (!admin) throw new Error('Bootstrap admin login failed');

    await expect(auth.deleteUserById(admin.id, admin)).rejects.toThrow(/own active account/);
    await expect(auth.deleteUserById(admin.id, null)).rejects.toThrow(/last remaining admin/);
  });

  it('expires and purges stale sessions', async () => {
    await auth.ensureBootstrapAdmin();
    const login = await auth.authenticateUser('admin', ADMIN_PASSWORD);
    expect(login).not.toBeNull();
    const rawToken = login?.rawToken ?? '';

    const database = await db.getDb();
    const { sessions } = await import('../../src/core/db/schema');
    const { eq } = await import('drizzle-orm');
    await database.update(sessions).set({ expiresAt: Date.now() - 1000 });
    const [expired] = await database.select().from(sessions);
    expect(expired).toBeDefined();

    expect(await auth.resolveSessionFromRequest(sessionRequest(rawToken))).toBeNull();
    const remaining = await database
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, expired?.tokenHash ?? ''));
    expect(remaining).toHaveLength(0);
  });
});

describe('session cookies', () => {
  it('parses the session cookie from a header', () => {
    const header = `theme=dark; ${auth.SESSION_COOKIE_NAME}=abc123; other=1`;
    expect(auth.parseCookie(header, auth.SESSION_COOKIE_NAME)).toBe('abc123');
    expect(auth.parseCookie(null, auth.SESSION_COOKIE_NAME)).toBeNull();
    expect(auth.parseCookie('theme=dark', auth.SESSION_COOKIE_NAME)).toBeNull();
  });

  it('builds a hardened session cookie', () => {
    const cookie = auth.buildSessionCookie('token-value', true, 3600);
    expect(cookie).toContain(`${auth.SESSION_COOKIE_NAME}=token-value`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Max-Age=3600');
    expect(auth.buildSessionCookie('token-value', false, 60)).not.toContain('Secure');
  });
});
