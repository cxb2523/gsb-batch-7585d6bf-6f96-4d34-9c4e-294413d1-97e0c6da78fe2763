import type { APIRoute } from 'astro';
import { isAuthEnabled, recordAudit } from '../../../core/auth';
import { revokeApiToken } from '../../../core/auth/tokens';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const DELETE: APIRoute = async ({ params, locals }) => {
  // Defense in depth: middleware already enforces admin, but never trust a direct
  // handler invocation with an anonymous or non-admin actor in protected mode.
  if (isAuthEnabled()) {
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
  }

  const id = params.id;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Token not found' }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  }

  try {
    const revoked = await revokeApiToken(id);
    if (!revoked) {
      return new Response(JSON.stringify({ error: 'Token not found' }), {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    await recordAudit(locals.user, 'token.revoke', `Revoked token ${id}`);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to revoke API token';
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: JSON_HEADERS });
  }
};
