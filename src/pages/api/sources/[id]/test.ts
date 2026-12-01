import type { APIRoute } from 'astro';
import { testTelemetrySourceById } from '../../../../core/telemetry/server';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const POST: APIRoute = async ({ params }) => {
  const id = params.id;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  }

  try {
    const result = await testTelemetrySourceById(id);
    if (!result) {
      return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    return new Response(JSON.stringify({ result }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to test telemetry source';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};
