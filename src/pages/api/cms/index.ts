import type { APIRoute } from 'astro';
import { readCmsState, shouldUsePublicDemoDb, writeCmsState } from '../../../core/cms/store';
import type { CmsState } from '../../../core/cms/types';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const GET: APIRoute = async ({ locals }) => {
  try {
    const useDemo = shouldUsePublicDemoDb(locals.authEnabled, locals.user);
    const state = await readCmsState({ demo: useDemo });
    return new Response(JSON.stringify(state), {
      status: 200,
      headers: { ...JSON_HEADERS, 'X-IsoPulse-Dataset': useDemo ? 'demo' : 'instance' },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load CMS state';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};

function isCmsPayload(value: unknown): value is Partial<CmsState> & {
  topology: CmsState['topology'];
} {
  if (!value || typeof value !== 'object' || !('topology' in value)) return false;
  const topology = value.topology;
  if (!topology || typeof topology !== 'object') return false;
  return (
    'nodes' in topology &&
    'edges' in topology &&
    'groups' in topology &&
    Array.isArray(topology.nodes) &&
    Array.isArray(topology.edges) &&
    Array.isArray(topology.groups)
  );
}

export const PUT: APIRoute = async ({ request, locals }) => {
  try {
    const raw: unknown = await request.json();
    if (!isCmsPayload(raw)) {
      return new Response(
        JSON.stringify({
          error: 'Invalid CMS payload: topology.nodes, edges, and groups are required',
        }),
        { status: 400, headers: JSON_HEADERS },
      );
    }

    const saved = await writeCmsState(
      {
        version: typeof raw.version === 'number' ? raw.version : 1,
        updatedAt: new Date().toISOString(),
        topology: raw.topology,
        categories: Array.isArray(raw.categories) ? raw.categories : [],
        projects: Array.isArray(raw.projects) ? raw.projects : [],
        pages: Array.isArray(raw.pages) ? raw.pages : [],
      },
      locals.user,
    );

    return new Response(JSON.stringify(saved), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save CMS state';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};
