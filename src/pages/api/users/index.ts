import type { APIRoute } from 'astro';
import { createUser, isAuthEnabled, listUsers, type UserRole } from '../../../core/auth';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function isUserRole(value: unknown): value is UserRole {
  return value === 'admin' || value === 'editor' || value === 'viewer';
}

// Defense in depth: middleware already enforces admin, but never trust a direct
// handler invocation with an anonymous or non-admin actor in protected mode.
function adminGuard(locals: App.Locals): Response | null {
  if (!isAuthEnabled()) return null;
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
  return null;
}

export const GET: APIRoute = async ({ locals }) => {
  const denied = adminGuard(locals);
  if (denied) return denied;

  try {
    const users = await listUsers();
    return new Response(JSON.stringify({ users }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to list users';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = adminGuard(locals);
  if (denied) return denied;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }

  if (!raw || typeof raw !== 'object') {
    return new Response(JSON.stringify({ error: 'Invalid user payload' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  const role = 'role' in raw ? raw.role : undefined;
  if (!isUserRole(role)) {
    return new Response(JSON.stringify({ error: 'Role must be admin, editor, or viewer' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  const username = 'username' in raw && typeof raw.username === 'string' ? raw.username : '';
  const displayName =
    'displayName' in raw && typeof raw.displayName === 'string' ? raw.displayName : '';
  const password = 'password' in raw && typeof raw.password === 'string' ? raw.password : '';

  try {
    const user = await createUser(
      {
        username,
        displayName,
        role,
        password,
      },
      locals.user,
    );
    return new Response(JSON.stringify({ user }), { status: 201, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create user';
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: JSON_HEADERS });
  }
};
