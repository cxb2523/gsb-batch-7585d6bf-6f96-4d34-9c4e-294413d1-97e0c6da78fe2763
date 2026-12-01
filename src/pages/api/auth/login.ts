import type { APIRoute } from 'astro';
import {
  authenticateUser,
  buildSessionCookie,
  checkLoginRateLimit,
  resetLoginRateLimit,
  sanitizeNextPath,
} from '../../../core/auth';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

const MAX_USERNAME_RATE_LIMIT_LENGTH = 64;

function readCredentials(raw: unknown): { username: string; password: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  if (!('username' in raw) || !('password' in raw)) return null;
  const { username, password } = raw;
  if (typeof username !== 'string' || typeof password !== 'string') return null;
  return { username, password };
}

function readNext(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || !('next' in raw)) return null;
  return typeof raw.next === 'string' ? raw.next : null;
}

function resolveClientIp(request: Request, clientAddress: string | undefined): string {
  // SEC-07: never trust an arbitrary client-supplied X-Forwarded-For. Cloudflare
  // overwrites CF-Connecting-IP at the edge; otherwise use the transport address.
  const cfConnectingIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfConnectingIp) return cfConnectingIp;
  const address = clientAddress?.trim();
  if (address) return address;
  return 'local';
}

function normalizeUsernameKey(username: string): string {
  return username.trim().toLowerCase().slice(0, MAX_USERNAME_RATE_LIMIT_LENGTH) || 'unknown';
}

function rateLimitedResponse(retryAfterSec: number): Response {
  return new Response(JSON.stringify({ error: 'Too many login attempts', retryAfterSec }), {
    status: 429,
    headers: {
      ...JSON_HEADERS,
      'Retry-After': String(retryAfterSec),
    },
  });
}

export const POST: APIRoute = async ({ request, clientAddress, url }) => {
  const ip = resolveClientIp(request, clientAddress);
  const ipKey = `ip:${ip}`;

  const ipLimit = checkLoginRateLimit(ipKey);
  if (!ipLimit.allowed) {
    return rateLimitedResponse(ipLimit.retryAfterSec);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }

  const credentials = readCredentials(raw);
  if (!credentials) {
    return new Response(JSON.stringify({ error: 'Invalid username or password' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  const usernameKey = `user:${normalizeUsernameKey(credentials.username)}`;
  const userLimit = checkLoginRateLimit(usernameKey);
  if (!userLimit.allowed) {
    return rateLimitedResponse(userLimit.retryAfterSec);
  }

  const result = await authenticateUser(credentials.username, credentials.password);
  if (!result) {
    return new Response(JSON.stringify({ error: 'Invalid username or password' }), {
      status: 401,
      headers: JSON_HEADERS,
    });
  }

  resetLoginRateLimit(ipKey);
  resetLoginRateLimit(usernameKey);

  const next = sanitizeNextPath(readNext(raw) ?? url.searchParams.get('next'), '/');
  const secure = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  return new Response(JSON.stringify({ user: result.user, next }), {
    status: 200,
    headers: {
      ...JSON_HEADERS,
      'Set-Cookie': buildSessionCookie(result.rawToken, secure, 60 * 60 * 24 * 7),
    },
  });
};
