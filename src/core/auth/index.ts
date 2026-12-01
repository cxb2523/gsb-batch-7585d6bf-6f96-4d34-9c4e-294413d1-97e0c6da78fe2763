import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { desc, eq, lt } from 'drizzle-orm';
import { getDb } from '../db';
import { auditLogs, sessions, users } from '../db/schema';

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
}

export interface UserSummary extends AuthUser {
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: number;
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  summary: string;
  createdAt: string;
}

export const SESSION_COOKIE_NAME = 'isopulse_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const LOGIN_WINDOW_MS = 1000 * 60 * 15; // 15 minutes
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_MAX_TRACKED_KEYS = 1000;

// Fixed scrypt hash used to burn the same CPU time for unknown usernames as for
// wrong passwords, so login latency does not leak whether an account exists.
const DUMMY_SCRYPT_HASH =
  'scrypt$8fed0fe9eadc71684417aff5b80dc979$c54d23de5a3f228b6ca4799e86a3d516707d3cacc2d69208babb4d5c5f306ddca41017520aa9d8c04fc8ba77df4838eaa0fc9574cab633256da8e655c6090608';

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
let bootstrapped = false;

export function isAuthEnabled(): boolean {
  return process.env.ISOPULSE_AUTH_ENABLED === 'true';
}

export function isPublicReadEnabled(): boolean {
  return process.env.ISOPULSE_PUBLIC_READ !== 'false';
}

export function canEditRole(role: UserRole | undefined | null): boolean {
  return role === 'admin' || role === 'editor';
}

export function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plain: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(plain, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(
  rawToken: string,
  secure: boolean,
  maxAgeSeconds: number,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const candidates = new Set<string>();
    candidates.add(new URL(request.url).host.toLowerCase());
    const hostHeader = request.headers.get('host')?.trim().toLowerCase();
    if (hostHeader) candidates.add(hostHeader);
    const forwardedHost = request.headers
      .get('x-forwarded-host')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase();
    if (forwardedHost) candidates.add(forwardedHost);
    return candidates.has(originHost);
  } catch {
    return false;
  }
}

export function sanitizeNextPath(raw: string | null | undefined, fallback = '/'): string {
  if (!raw) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  if (raw.includes('\\')) return fallback;
  // Intentionally reject raw ASCII control characters such as CR/LF and NUL.
  // oxlint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(raw)) return fallback;
  try {
    const parsed = new URL(raw, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return fallback;
    if (!parsed.pathname.startsWith('/')) return fallback;
    return raw;
  } catch {
    return fallback;
  }
}

function pruneLoginAttempts(now: number): void {
  for (const [key, entry] of loginAttempts) {
    if (entry.resetAt <= now) loginAttempts.delete(key);
  }
  if (loginAttempts.size < LOGIN_MAX_TRACKED_KEYS) return;
  // Still over capacity: evict the entries whose window expires soonest.
  const overflow = loginAttempts.size - LOGIN_MAX_TRACKED_KEYS + 1;
  const oldest = [...loginAttempts.entries()]
    .toSorted((a, b) => a[1].resetAt - b[1].resetAt)
    .slice(0, overflow);
  for (const [key] of oldest) loginAttempts.delete(key);
}

export function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (loginAttempts.size >= LOGIN_MAX_TRACKED_KEYS) {
    pruneLoginAttempts(now);
  }
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function resetLoginRateLimit(ip: string): void {
  loginAttempts.delete(ip);
}

export async function ensureBootstrapAdmin(): Promise<void> {
  if (bootstrapped) return;
  const db = await getDb();
  const existing = await db.select({ id: users.id }).from(users).limit(1);
  if (existing.length === 0) {
    const username = (process.env.ISOPULSE_ADMIN_USER || 'admin').trim().toLowerCase();
    const password = process.env.ISOPULSE_ADMIN_PASSWORD || 'admin1234';
    const now = new Date().toISOString();
    await db.insert(users).values({
      id: `usr-${randomBytes(6).toString('hex')}`,
      username,
      displayName: 'Administrator',
      role: 'admin',
      passwordHash: hashPassword(password),
      createdAt: now,
      updatedAt: now,
    });
    if (isAuthEnabled() && !process.env.ISOPULSE_ADMIN_PASSWORD) {
      console.warn(
        '[isoPulse] Default admin password initialized. Set ISOPULSE_ADMIN_PASSWORD in production.',
      );
    }
  }
  bootstrapped = true;
}

export async function recordAudit(
  actor: AuthUser | null,
  action: string,
  summary: string,
): Promise<void> {
  const db = await getDb();
  await db.insert(auditLogs).values({
    actorUserId: actor?.id ?? null,
    actorUsername: actor?.username ?? 'local',
    action,
    summary,
    createdAt: new Date().toISOString(),
  });
}

export async function listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(auditLogs)
    .orderBy(desc(auditLogs.id))
    .limit(Math.min(200, Math.max(1, limit)));
  return rows.map((row) => ({
    id: row.id,
    actorUserId: row.actorUserId ?? null,
    actorUsername: row.actorUsername,
    action: row.action,
    summary: row.summary,
    createdAt: row.createdAt,
  }));
}

export async function authenticateUser(
  username: string,
  password: string,
): Promise<{ user: AuthUser; rawToken: string } | null> {
  await ensureBootstrapAdmin();
  const db = await getDb();
  const normalized = username.trim().toLowerCase();
  const [found] = await db.select().from(users).where(eq(users.username, normalized)).limit(1);
  if (!found) {
    // Spend the same scrypt work as a real verification so response timing does
    // not reveal whether the username exists.
    verifyPassword(password, DUMMY_SCRYPT_HASH);
    return null;
  }
  if (!verifyPassword(password, found.passwordHash)) {
    return null;
  }

  const rawToken = randomBytes(32).toString('hex');
  const now = Date.now();
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.insert(sessions).values({
    tokenHash: hashToken(rawToken),
    userId: found.id,
    expiresAt: now + SESSION_TTL_MS,
    createdAt: new Date(now).toISOString(),
  });

  const authUser: AuthUser = {
    id: found.id,
    username: found.username,
    displayName: found.displayName,
    role: found.role,
  };
  await recordAudit(authUser, 'auth.login', `User ${authUser.username} signed in`);
  return { user: authUser, rawToken };
}

export async function resolveSessionFromRequest(request: Request): Promise<AuthUser | null> {
  const rawToken = parseCookie(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (!rawToken) return null;

  await ensureBootstrapAdmin();
  const db = await getDb();
  const tokenHash = hashToken(rawToken);
  const rows = await db
    .select({
      expiresAt: sessions.expiresAt,
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      role: users.role,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.expiresAt <= Date.now()) {
    await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    return null;
  }

  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
  };
}

export async function revokeSessionFromRequest(
  request: Request,
  actor: AuthUser | null,
): Promise<void> {
  const rawToken = parseCookie(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (!rawToken) return;
  const db = await getDb();
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(rawToken)));
  if (actor) {
    await recordAudit(actor, 'auth.logout', `User ${actor.username} signed out`);
  }
}

export async function listUsers(): Promise<UserSummary[]> {
  await ensureBootstrapAdmin();
  const db = await getDb();
  const rows = await db.select().from(users).orderBy(users.username);
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

export async function createUser(
  input: { username: string; displayName: string; role: UserRole; password: string },
  actor: AuthUser | null,
): Promise<UserSummary> {
  await ensureBootstrapAdmin();
  const db = await getDb();
  const username = input.username.trim().toLowerCase();
  const displayName = input.displayName.trim() || username;
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw new Error('Username must be 3-32 characters (a-z, 0-9, ., _, -)');
  }
  if (input.password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  const now = new Date().toISOString();
  const id = `usr-${randomBytes(6).toString('hex')}`;
  await db.insert(users).values({
    id,
    username,
    displayName,
    role: input.role,
    passwordHash: hashPassword(input.password),
    createdAt: now,
    updatedAt: now,
  });
  await recordAudit(actor, 'user.create', `Created user ${username} (${input.role})`);
  return { id, username, displayName, role: input.role, createdAt: now, updatedAt: now };
}

export async function deleteUserById(id: string, actor: AuthUser | null): Promise<boolean> {
  await ensureBootstrapAdmin();
  const db = await getDb();
  const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!target) return false;
  if (actor && actor.id === target.id) {
    throw new Error('Cannot delete your own active account');
  }
  if (target.role === 'admin') {
    const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, 'admin'));
    if (admins.length <= 1) {
      throw new Error('Cannot delete the last remaining admin account');
    }
  }
  await db.delete(users).where(eq(users.id, id));
  await recordAudit(actor, 'user.delete', `Deleted user ${target.username}`);
  return true;
}
