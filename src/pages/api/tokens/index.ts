import type { APIRoute } from 'astro';
import { isAuthEnabled, recordAudit } from '../../../core/auth';
import {
  createApiToken,
  isApiTokenScope,
  isMcpEnabled,
  listApiTokens,
  type ApiTokenScope,
} from '../../../core/auth/tokens';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

// Defense in depth: middleware already enforces admin, but never trust a direct
// handler invocation with an anonymous or non-admin actor in protected mode.
function adminGuard(locals: App.Locals): Response | null {
  if (!isAuthEnabled()) return null;
  if (!locals.user) {
    return new Response(JSON.stringify({ error: 'Authentication required' }), {
      status: 401,
      headers: JSON_HEADERS,
    });
  }
  if (locals.user.role !== 'admin') {
    return new Response(JSON.stringify({ error: 'Admin role required' }), {
      status: 403,
      headers: JSON_HEADERS,
    });
  }
  return null;
}

interface TokenCreateInput {
  name: string;
  scope: ApiTokenScope;
  expiresAt: string | null;
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseExpiresAt(value: unknown): ParseResult<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return { ok: false, error: 'Expires at must be an ISO date string' };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (Number.isNaN(Date.parse(trimmed))) {
    return { ok: false, error: 'Expires at must be a valid ISO date string' };
  }
  return { ok: true, value: trimmed };
}

function parseTokenInput(raw: unknown): ParseResult<TokenCreateInput> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Invalid token payload' };
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length === 0 || name.length > 80) {
    return { ok: false, error: 'Name is required and must be 80 characters or fewer' };
  }

  if (!isApiTokenScope(raw.scope)) {
    return { ok: false, error: 'Scope must be read, write, or admin' };
  }

  const expiresAt = parseExpiresAt(raw.expiresAt);
  if (!expiresAt.ok) {
    return expiresAt;
  }

  return { ok: true, value: { name, scope: raw.scope, expiresAt: expiresAt.value } };
}

export const GET: APIRoute = async ({ locals }) => {
  const denied = adminGuard(locals);
  if (denied) return denied;

  try {
    const tokens = await listApiTokens();
    return new Response(JSON.stringify({ mcpEnabled: isMcpEnabled(), tokens }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to list API tokens';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = adminGuard(locals);
  if (denied) return denied;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }

  const parsed = parseTokenInput(raw);
  if (!parsed.ok) {
    return new Response(JSON.stringify({ error: parsed.error }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  try {
    const { token, rawToken } = await createApiToken({
      name: parsed.value.name,
      scope: parsed.value.scope,
      createdBy: locals.user?.username ?? 'local',
      expiresAt: parsed.value.expiresAt,
    });
    await recordAudit(
      locals.user,
      'token.create',
      `Created ${token.scope} token "${token.name}" (${token.prefix})`,
    );
    return new Response(JSON.stringify({ token, rawToken }), {
      status: 201,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create API token';
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: JSON_HEADERS });
  }
};
