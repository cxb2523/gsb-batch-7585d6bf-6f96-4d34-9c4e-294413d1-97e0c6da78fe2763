import type { APIRoute } from 'astro';
import { isAuthEnabled, listAuditLogs } from '../../core/auth';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const GET: APIRoute = async ({ url, locals }) => {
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

  const rawLimit = url.searchParams.get('limit');
  const parsedLimit = rawLimit === null ? 50 : Number.parseInt(rawLimit, 10);
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;

  try {
    const logs = await listAuditLogs(limit);
    return new Response(JSON.stringify({ logs }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load audit logs';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};
