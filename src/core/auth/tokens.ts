import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { getDb } from '../db';
import { apiTokens } from '../db/schema';

export type ApiTokenScope = 'read' | 'write' | 'admin';

export interface PublicApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: ApiTokenScope;
  createdBy: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface VerifiedApiToken {
  id: string;
  name: string;
  scope: ApiTokenScope;
  source: 'db' | 'env';
}

const SCOPE_RANK: Record<ApiTokenScope, number> = {
  read: 1,
  write: 2,
  admin: 3,
};

const TOKEN_NAME_MAX_LENGTH = 80;
const RAW_TOKEN_PREFIX = 'isp_live_';
const ENV_TOKEN_ID = 'env-mcp-token';

export function isApiTokenScope(value: unknown): value is ApiTokenScope {
  return value === 'read' || value === 'write' || value === 'admin';
}

export function isMcpEnabled(): boolean {
  return process.env.ISOPULSE_MCP_ENABLED === 'true';
}

export function hasRequiredScope(actual: ApiTokenScope, required: ApiTokenScope): boolean {
  return SCOPE_RANK[actual] >= SCOPE_RANK[required];
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function toPublicToken(row: typeof apiTokens.$inferSelect): PublicApiToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scope: row.scope,
    createdBy: row.createdBy,
    lastUsedAt: row.lastUsedAt ?? null,
    expiresAt: row.expiresAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt,
  };
}

export async function listApiTokens(): Promise<PublicApiToken[]> {
  const db = await getDb();
  const rows = await db.select().from(apiTokens).orderBy(desc(apiTokens.createdAt));
  return rows.map((row) => toPublicToken(row));
}

export async function createApiToken(input: {
  name: string;
  scope: ApiTokenScope;
  createdBy: string;
  expiresAt?: string | null;
}): Promise<{ token: PublicApiToken; rawToken: string }> {
  const name = input.name.trim();
  if (name.length === 0 || name.length > TOKEN_NAME_MAX_LENGTH) {
    throw new Error(`Name is required and must be ${TOKEN_NAME_MAX_LENGTH} characters or fewer`);
  }
  if (!isApiTokenScope(input.scope)) {
    throw new Error('Scope must be read, write, or admin');
  }

  const createdBy = input.createdBy.trim();
  if (createdBy.length === 0) {
    throw new Error('Creator is required');
  }

  const now = new Date().toISOString();
  const id = `tok-${randomBytes(6).toString('hex')}`;
  const rawToken = `${RAW_TOKEN_PREFIX}${randomBytes(24).toString('hex')}`;
  const prefix = rawToken.slice(0, 16);
  const expiresAt = input.expiresAt?.trim() ? input.expiresAt.trim() : null;

  const values = {
    id,
    name,
    prefix,
    tokenHash: hashToken(rawToken),
    scope: input.scope,
    createdBy,
    lastUsedAt: null,
    expiresAt,
    revokedAt: null,
    createdAt: now,
  };

  const db = await getDb();
  await db.insert(apiTokens).values(values);

  return {
    token: toPublicToken(values),
    rawToken,
  };
}

export async function revokeApiToken(id: string): Promise<boolean> {
  const db = await getDb();
  const [found] = await db.select().from(apiTokens).where(eq(apiTokens.id, id)).limit(1);
  if (!found || found.revokedAt !== null) {
    return false;
  }

  await db
    .update(apiTokens)
    .set({ revokedAt: new Date().toISOString() })
    .where(eq(apiTokens.id, id));
  return true;
}

export async function verifyBearerToken(
  authHeader: string | null,
): Promise<VerifiedApiToken | null> {
  if (!authHeader) return null;

  const header = authHeader.trim();
  if (header.slice(0, 7).toLowerCase() !== 'bearer ') {
    return null;
  }

  const rawToken = header.slice(7).trim();
  if (rawToken.length === 0) {
    return null;
  }

  const envToken = process.env.ISOPULSE_MCP_TOKEN?.trim();
  if (envToken && envToken.length > 0) {
    const provided = Buffer.from(hashToken(rawToken), 'hex');
    const expected = Buffer.from(hashToken(envToken), 'hex');
    if (timingSafeEqual(provided, expected)) {
      return { id: ENV_TOKEN_ID, name: 'env-mcp', scope: 'admin', source: 'env' };
    }
  }

  const db = await getDb();
  const tokenHash = hashToken(rawToken);
  const [found] = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, tokenHash))
    .limit(1);

  if (!found) return null;
  if (found.revokedAt !== null) return null;
  if (found.expiresAt !== null && Date.parse(found.expiresAt) <= Date.now()) {
    return null;
  }

  try {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: new Date().toISOString() })
      .where(eq(apiTokens.id, found.id));
  } catch {
    // Usage tracking is best-effort; authentication still succeeds.
  }

  return { id: found.id, name: found.name, scope: found.scope, source: 'db' };
}
