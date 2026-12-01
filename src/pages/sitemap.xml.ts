import type { APIRoute } from 'astro';
import { localizePath, SUPPORTED_LOCALES } from '../core/i18n';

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

export const GET: APIRoute = ({ url }) => {
  const origin = getSiteUrl(url);
  const lastmod = new Date().toISOString().split('T')[0];

  const routes = [
    { path: '/', priority: '1.0', changefreq: 'weekly' },
    { path: '/workspace', priority: '0.8', changefreq: 'weekly' },
    { path: '/viewer', priority: '0.9', changefreq: 'weekly' },
    { path: '/docs', priority: '0.8', changefreq: 'weekly' },
    { path: '/guide', priority: '0.8', changefreq: 'weekly' },
  ];

  const localizedRoutes = routes.flatMap((route) =>
    SUPPORTED_LOCALES.map((locale) => ({
      path: localizePath(route.path, locale),
      priority: route.priority,
      changefreq: route.changefreq,
    })),
  );

  const entries = [
    ...localizedRoutes,
    { path: '/llms.txt', priority: '0.6', changefreq: 'monthly' },
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (route) => `  <url>
    <loc>${origin}${route.path}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>${route.changefreq}</changefreq>
    <priority>${route.priority}</priority>
  </url>`,
  )
  .join('\n')}
</urlset>
`;

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
