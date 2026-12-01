import type { APIRoute } from 'astro';
import { discoverZabbixHosts } from '../../../../core/telemetry/server';
import { getRawTelemetrySourceById } from '../../../../core/telemetry/server/sources-store';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

export const GET: APIRoute = async ({ params }) => {
  const id = params.id;
  if (!id) {
    return jsonResponse({ error: 'Telemetry source not found' }, 404);
  }

  try {
    const source = await getRawTelemetrySourceById(id);
    if (!source) {
      return jsonResponse({ error: 'Telemetry source not found' }, 404);
    }

    if (source.kind === 'zabbix') {
      const hosts = await discoverZabbixHosts(source);
      return jsonResponse({ kind: 'zabbix', hosts }, 200);
    }

    return jsonResponse({ kind: source.kind, hosts: [] }, 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to discover telemetry targets';
    return jsonResponse({ error: message }, 500);
  }
};
