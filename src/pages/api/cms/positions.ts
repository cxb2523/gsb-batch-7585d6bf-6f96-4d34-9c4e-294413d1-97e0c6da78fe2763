import type { APIRoute } from 'astro';
import { patchLayoutPositions } from '../../../core/cms/store';
import type { LayoutPositionsPatch } from '../../../core/cms/types';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const PATCH: APIRoute = async ({ request, locals }) => {
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== 'object') {
      return new Response(JSON.stringify({ error: 'Invalid layout patch payload' }), {
        status: 400,
        headers: JSON_HEADERS,
      });
    }
    const body = raw as LayoutPositionsPatch;

    const saved = await patchLayoutPositions(body, locals.user);
    return new Response(JSON.stringify(saved), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update layout positions';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};
