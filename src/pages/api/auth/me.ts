import type { APIRoute } from 'astro';
import { canEditRole } from '../../../core/auth';
import { shouldUsePublicDemoDb } from '../../../core/cms/store';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const GET: APIRoute = async ({ locals }) => {
  const { authEnabled, publicRead, user } = locals;

  return new Response(
    JSON.stringify({
      authEnabled,
      publicRead,
      user,
      datasetMode: shouldUsePublicDemoDb(authEnabled, user) ? 'demo' : 'instance',
      canEdit: !authEnabled || canEditRole(user?.role),
      isAdmin: !authEnabled || user?.role === 'admin',
    }),
    { status: 200, headers: JSON_HEADERS },
  );
};
