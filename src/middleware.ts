import type { APIContext, MiddlewareNext } from 'astro';
import { defineMiddleware } from 'astro:middleware';
import {
  canEditRole,
  ensureBootstrapAdmin,
  isAuthEnabled,
  isPublicReadEnabled,
  isSameOriginRequest,
  resolveSessionFromRequest,
} from './core/auth';
import { detectLocaleFromRequest, extractLocaleFromPath, localizePath } from './core/i18n';
import {
  buildPublicMarkdownResponse,
  isPublicMarkdownRoute,
  wantsMarkdown,
  withPublicAgentHeaders,
} from './core/i18n/markdown-for-agents';

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'DENY'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'geolocation=(), microphone=(), camera=()'],
];

// Static assets and public SEO/GEO files must never be redirected or rewritten.
const STATIC_ASSET_PATHS = new Set([
  '/favicon.svg',
  '/logo.svg',
  '/og-image.svg',
  '/og-image.png',
  '/hero-topology.mp4',
  '/hero-poster.png',
  '/hero-topology-light.mp4',
  '/hero-poster-light.png',
  '/robots.txt',
  '/llms.txt',
  '/sitemap.xml',
]);

function withSecurityHeaders(response: Response): Response {
  try {
    for (const [name, value] of SECURITY_HEADERS) {
      if (!response.headers.has(name)) response.headers.set(name, value);
    }
    return response;
  } catch {
    // Upstream responses may expose immutable headers; rebuild while preserving
    // status, Location, Vary, Link, Set-Cookie and other existing headers.
    const headers = new Headers(response.headers);
    for (const [name, value] of SECURITY_HEADERS) {
      if (!headers.has(name)) headers.set(name, value);
    }
    const bodyAllowed = response.status !== 204 && response.status !== 304;
    return new Response(bodyAllowed ? response.body : null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

async function handleRequest(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const { pathname, search } = context.url;
  const method = context.request.method.toUpperCase();

  // SEC-02: normalize trailing slashes before any route authorization check so
  // `/api/users/` can never slip past an exact-path guard.
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  // SEC-01: locale prefixes must never map onto API routes.
  const { locale, strippedPath } = extractLocaleFromPath(normalizedPath);
  if (locale !== null && (strippedPath === '/api' || strippedPath.startsWith('/api/'))) {
    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  }

  const isApiRoute = normalizedPath === '/api' || normalizedPath.startsWith('/api/');

  // Static assets, .well-known discovery files, and public SEO/GEO files pass through immediately.
  if (
    normalizedPath.startsWith('/_astro/') ||
    normalizedPath.startsWith('/.well-known/') ||
    STATIC_ASSET_PATHS.has(normalizedPath)
  ) {
    context.locals.user = null;
    return next();
  }

  // Astro re-runs middleware for internal rewrites. Once the locale-prefixed
  // request has been rewritten to its real route, let the page render instead
  // of redirecting/rewriting again (which would loop forever).
  if (context.locals.i18nRewritten) {
    return next();
  }

  const publicLanding = process.env.ISOPULSE_PUBLIC_LANDING === 'true';

  // Cloudflare "Markdown for Agents": serve clean Markdown directly when the
  // client negotiates `Accept: text/markdown` on public pages (/, /landing, /guide),
  // avoiding a 302 redirect on unprefixed URLs for automated agent crawlers.
  if (!isApiRoute && (method === 'GET' || method === 'HEAD')) {
    const candidateRoute = locale === null ? normalizedPath : strippedPath;
    const isPubliclyNegotiable =
      candidateRoute === '/guide' || publicLanding || !isAuthEnabled() || isPublicReadEnabled();
    if (
      isPublicMarkdownRoute(candidateRoute) &&
      isPubliclyNegotiable &&
      wantsMarkdown(context.request.headers.get('accept'))
    ) {
      const effectiveLocale = locale ?? detectLocaleFromRequest(context.request);
      return buildPublicMarkdownResponse(candidateRoute, effectiveLocale, method);
    }
  }

  // Every unprefixed page path redirects to its locale-prefixed equivalent.
  if (!isApiRoute && locale === null) {
    const detected = detectLocaleFromRequest(context.request);
    const redirectRes = context.redirect(`${localizePath(normalizedPath, detected)}${search}`, 302);
    return isPublicMarkdownRoute(normalizedPath)
      ? withPublicAgentHeaders(redirectRes, detected)
      : redirectRes;
  }

  if (locale) {
    context.locals.locale = locale;
  }

  const routePath = isApiRoute ? normalizedPath : strippedPath;
  const loginPath = localizePath('/login', locale ?? 'en');

  // API routes render directly; page routes are internally rewritten to the
  // existing unprefixed Astro route so no .astro file is duplicated.
  const render = async (): Promise<Response> => {
    if (isApiRoute) return next();
    context.locals.i18nRewritten = true;
    const response = await context.rewrite(`${routePath}${search}`);
    return isPublicMarkdownRoute(routePath)
      ? withPublicAgentHeaders(response, locale ?? 'en')
      : response;
  };

  const authEnabled = isAuthEnabled();
  const publicRead = isPublicReadEnabled();
  context.locals.authEnabled = authEnabled;
  context.locals.publicRead = publicRead;

  // Always resolve session if cookie is present (even when auth is disabled, useful for dev)
  if (authEnabled) {
    await ensureBootstrapAdmin();
  }
  const user = await resolveSessionFromRequest(context.request);
  context.locals.user = user;

  if (!authEnabled) {
    return render();
  }

  // Auth endpoints, login page, and Docker HEALTHCHECK /api/metrics are always reachable
  // (GET /api/metrics strictly returns synthetic demo data when unauthenticated in private mode)
  if (
    routePath === '/login' ||
    normalizedPath.startsWith('/api/auth/') ||
    (normalizedPath === '/api/metrics' && method === 'GET')
  ) {
    return render();
  }

  // The MCP endpoint authenticates with an `Authorization: Bearer` API token and
  // ignores browser sessions/cookies, so it bypasses session and CSRF checks.
  if (normalizedPath === '/api/mcp' && (method === 'GET' || method === 'POST')) {
    return render();
  }

  // CSRF check on mutating API calls
  if (
    normalizedPath.startsWith('/api/') &&
    (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') &&
    !isSameOriginRequest(context.request)
  ) {
    return new Response(JSON.stringify({ error: 'Cross-origin mutation rejected' }), {
      status: 403,
      headers: JSON_HEADERS,
    });
  }

  // Admin-only endpoints: user management, API token management, audit logs,
  // encrypted backup export/import, and telemetry source mutations
  if (
    normalizedPath.startsWith('/api/users') ||
    normalizedPath === '/api/tokens' ||
    normalizedPath.startsWith('/api/tokens/') ||
    normalizedPath === '/api/audit' ||
    normalizedPath.startsWith('/api/backup/') ||
    (normalizedPath.startsWith('/api/sources') && method !== 'GET')
  ) {
    if (!user) {
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: JSON_HEADERS,
      });
    }
    if (user.role !== 'admin') {
      return new Response(JSON.stringify({ error: 'Admin role required' }), {
        status: 403,
        headers: JSON_HEADERS,
      });
    }
    return render();
  }

  // Telemetry sources list requires at least editor/admin
  if (normalizedPath.startsWith('/api/sources') && method === 'GET') {
    if (!user) {
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: JSON_HEADERS,
      });
    }
    if (!canEditRole(user.role)) {
      return new Response(JSON.stringify({ error: 'Editor or Admin role required' }), {
        status: 403,
        headers: JSON_HEADERS,
      });
    }
    return render();
  }

  // CMS write endpoints require admin or editor
  if (
    (normalizedPath === '/api/cms' && method === 'PUT') ||
    (normalizedPath === '/api/cms/positions' && method === 'PATCH')
  ) {
    if (!user) {
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: JSON_HEADERS,
      });
    }
    if (!canEditRole(user.role)) {
      return new Response(JSON.stringify({ error: 'Editor or Admin role required' }), {
        status: 403,
        headers: JSON_HEADERS,
      });
    }
    return render();
  }

  // CMS UI route requires admin or editor
  if (routePath === '/cms' || routePath.startsWith('/cms/')) {
    if (!user || !canEditRole(user.role)) {
      const nextParam = encodeURIComponent(`${normalizedPath}${search}`);
      return context.redirect(`${loginPath}?next=${nextParam}`);
    }
    return render();
  }

  // Public marketing landing page remains reachable even when ISOPULSE_PUBLIC_READ=false
  if (publicLanding && (routePath === '/' || routePath === '/landing' || routePath === '/guide')) {
    return render();
  }

  // Private-read mode: protect viewer, docs, workspace, and read APIs when ISOPULSE_PUBLIC_READ=false
  if (!publicRead && !user) {
    if (isApiRoute) {
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: JSON_HEADERS,
      });
    }
    const nextParam = encodeURIComponent(`${normalizedPath}${search}`);
    return context.redirect(`${loginPath}?next=${nextParam}`);
  }

  return render();
}

export const onRequest = defineMiddleware(async (context, next) =>
  withSecurityHeaders(await handleRequest(context, next)),
);
