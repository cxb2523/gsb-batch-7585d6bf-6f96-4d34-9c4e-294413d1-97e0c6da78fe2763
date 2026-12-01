import type { APIRoute } from 'astro';
import { buildSessionCookie, revokeSessionFromRequest } from '../../../core/auth';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const POST: APIRoute = async ({ request, locals, url }) => {
  await revokeSessionFromRequest(request, locals.user);

  const secure = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      ...JSON_HEADERS,
      'Set-Cookie': buildSessionCookie('', secure, 0),
    },
  });
};
