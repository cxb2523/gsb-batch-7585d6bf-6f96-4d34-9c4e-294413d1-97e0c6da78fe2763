import type { APIRoute } from 'astro';
import { isMcpEnabled } from '../../../core/auth/tokens';

export const prerender = false;

const DEFAULT_SITE_URL = 'https://isopulse.cutillaslab.xyz';

function getSiteUrl(requestUrl: URL): string {
  const configured = process.env.ISOPULSE_SITE_URL?.trim();
  const base = configured && configured.length > 0 ? configured : DEFAULT_SITE_URL;
  try {
    return new URL(base).origin;
  } catch {
    return requestUrl.origin;
  }
}

/** SEP-1649 Server Card for MCP auto-discovery. */
export const GET: APIRoute = ({ url }) => {
  if (!isMcpEnabled()) {
    return new Response(JSON.stringify({ error: 'MCP server is disabled' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const card = {
    serverInfo: { name: 'isoPulse', version: '1.0.0' },
    description:
      'Self-hosted 3D isometric network topology viewer, real-time telemetry aggregator, 2D CAD editor, and Markdown runbooks.',
    transport: {
      type: 'streamable-http',
      endpoint: `${getSiteUrl(url)}/api/mcp`,
    },
    authentication: {
      type: 'bearer',
      scopes: ['read', 'write', 'admin'],
    },
    capabilities: {
      tools: true,
      resources: true,
      prompts: false,
    },
  };

  return new Response(JSON.stringify(card, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
};
