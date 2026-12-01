import type { APIRoute } from 'astro';
import { isMcpEnabled, verifyBearerToken } from '../../../core/auth/tokens';
import { handleMcpJsonRpc } from '../../../core/mcp/server';

export const prerender = false;

const MAX_BODY_BYTES = 262_144;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
} as const;

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function declaredContentLength(request: Request): number | null {
  const raw = request.headers.get('content-length');
  if (raw === null) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * JSON-RPC 2.0 Streamable HTTP transport for the isoPulse MCP server.
 *
 * Authentication is stateless: every call must present a Bearer API token.
 * Browser sessions/cookies are intentionally ignored (see middleware).
 */
export const POST: APIRoute = async ({ request }) => {
  if (!isMcpEnabled()) {
    return jsonResponse({ error: 'MCP server is disabled' }, 404);
  }

  const auth = await verifyBearerToken(request.headers.get('authorization'));
  if (auth === null) {
    return new Response(JSON.stringify({ error: 'Valid Bearer token required' }), {
      status: 401,
      headers: {
        ...JSON_HEADERS,
        'WWW-Authenticate': 'Bearer realm="isoPulse MCP"',
      },
    });
  }

  const declaredLength = declaredContentLength(request);
  if (declaredLength !== null && declaredLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: 'Request body exceeds the 256 KB limit' }, 413);
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: 'Request body exceeds the 256 KB limit' }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      400,
    );
  }

  return handleMcpJsonRpc(body, auth);
};

/** Streamable HTTP GET (SSE) is not offered by this stateless server. */
export const GET: APIRoute = () => {
  if (!isMcpEnabled()) {
    return jsonResponse({ error: 'MCP server is disabled' }, 404);
  }
  return new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: { ...JSON_HEADERS, Allow: 'POST' },
  });
};
