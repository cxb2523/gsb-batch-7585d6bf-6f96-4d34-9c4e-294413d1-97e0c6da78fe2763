import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const ORIGIN = 'http://127.0.0.1:4391';

function isSameOriginRequest(url: string): boolean {
  try {
    return new URL(url).origin === ORIGIN;
  } catch {
    return false;
  }
}

function trackedPage(page: Page): string[] {
  const violations: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    if (isSameOriginRequest(url)) return;
    violations.push(`${request.method()} ${url}`);
  });
  return violations;
}

async function resetHeroVideoFallback(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const video of Array.from(
      document.querySelectorAll<HTMLVideoElement>('video[data-theme-video]'),
    )) {
      video.dataset.failed = 'false';
    }
    document.querySelector('[data-hero-media]')?.removeAttribute('data-fallback');
  });
}

async function expectThemeVideo(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const dark = page.locator('video[data-theme-video="dark"]');
  const light = page.locator('video[data-theme-video="light"]');

  if (theme === 'light') {
    await expect(light).toBeVisible();
    await expect(dark).toBeHidden();
  } else {
    await expect(dark).toBeVisible();
    await expect(light).toBeHidden();
  }
}

test.describe('GDPR and internationalisation', () => {
  test('GDPR guard: every public route loads with zero external requests', async ({ page }) => {
    const violations = trackedPage(page);
    const routes = [
      '/es/',
      '/en/',
      '/es/guide',
      '/en/guide',
      '/es/workspace',
      '/es/viewer',
      '/es/docs',
      '/es/login',
    ];

    await routes.reduce<Promise<void>>(async (chain, route) => {
      await chain;
      await page.goto(route, { waitUntil: 'load' });
      // Give client-side islands (CMS/auth/telemetry) time to fire their fetches.
      await page.waitForTimeout(750);
    }, Promise.resolve());

    expect(
      violations,
      `External requests must never leave the isoPulse origin:\n${violations.join('\n')}`,
    ).toEqual([]);
  });

  test('unprefixed root redirects to the Accept-Language locale', async ({ request }) => {
    const spanish = await request.get('/', {
      maxRedirects: 0,
      headers: { 'Accept-Language': 'es-ES,es;q=0.9' },
    });
    expect(spanish.status()).toBe(302);
    expect(spanish.headers()['location']).toBe('/es/');

    const english = await request.get('/', {
      maxRedirects: 0,
      headers: { 'Accept-Language': 'en-US,en;q=0.9' },
    });
    expect(english.status()).toBe(302);
    expect(english.headers()['location']).toBe('/en/');
  });

  test('Spanish landing renders SEO/GEO metadata, videos and a single-line marquee', async ({
    page,
  }) => {
    await page.goto('/es/');

    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(page.locator('body')).toContainText('Cuti27');
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain('José');
    expect(bodyText).not.toContain('Cremades');

    await expect(page.locator('video[src="/hero-topology.mp4"]')).toHaveCount(1);
    await expect(page.locator('video[src="/hero-topology-light.mp4"]')).toHaveCount(1);

    const marquee = page.locator('.iso-marquee');
    await expect(marquee).toHaveCount(1);
    await expect(
      page.getByRole('region', { name: 'Capacidades principales de isoPulse' }),
    ).toBeVisible();
    const marqueeLayout = await marquee
      .locator('ul')
      .first()
      .evaluate((list) => {
        const items = Array.from(list.querySelectorAll('li'));
        const rows = new Set(items.map((item) => Math.round(item.getBoundingClientRect().top)));
        return { count: items.length, rows: rows.size };
      });
    expect(marqueeLayout.count).toBeGreaterThan(1);
    expect(marqueeLayout.rows, 'BrandMarquee items must stay on a single line').toBe(1);

    expect(await page.locator('script[type="application/ld+json"]').count()).toBeGreaterThanOrEqual(
      2,
    );
  });

  test('language dropdown switches es -> en and persists the isopulse-lang cookie', async ({
    page,
  }) => {
    await page.goto('/es/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');

    const languageSelect = page.locator('select[data-locale-select]');
    await expect(languageSelect).toHaveValue('es');

    await Promise.all([page.waitForURL(/\/en\/$/), languageSelect.selectOption('en')]);

    await expect(page).toHaveURL(/\/en\/$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    const cookies = await page.context().cookies(ORIGIN);
    const languageCookie = cookies.find((cookie) => cookie.name === 'isopulse-lang');
    expect(languageCookie?.value).toBe('en');
  });

  test('theme toggle swaps data-theme and the matching hero video', async ({ page }) => {
    await page.goto('/es/');

    const html = page.locator('html');
    const initialTheme = await html.getAttribute('data-theme');
    expect(['dark', 'light']).toContain(initialTheme);

    const toggle = page.locator('header button[aria-label^="Switch to"]');
    await expect(toggle).toHaveCount(1);

    const nextTheme = initialTheme === 'dark' ? 'light' : 'dark';
    await resetHeroVideoFallback(page);
    await toggle.click();
    await expect(html).toHaveAttribute('data-theme', nextTheme);
    await expectThemeVideo(page, nextTheme);

    await resetHeroVideoFallback(page);
    await toggle.click();
    await expect(html).toHaveAttribute('data-theme', initialTheme ?? 'dark');
    await expectThemeVideo(page, initialTheme === 'dark' ? 'dark' : 'light');
  });

  test('SEO/GEO endpoints expose robots, llms and sitemap content', async ({ request }) => {
    const robots = await request.get('/robots.txt');
    expect(robots.status()).toBe(200);
    const robotsText = await robots.text();
    expect(robotsText).toContain('User-agent: *');
    expect(robotsText).toContain('Disallow: /cms');
    expect(robotsText).toContain('Sitemap: https://isopulse.cutillaslab.xyz/sitemap.xml');

    const llms = await request.get('/llms.txt');
    expect(llms.status()).toBe(200);
    const llmsText = await llms.text();
    expect(llmsText).toContain('# isoPulse');
    expect(llmsText).toContain('Cuti27');

    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.status()).toBe(200);
    expect(sitemap.headers()['content-type']).toContain('xml');
    const sitemapText = await sitemap.text();
    expect(sitemapText).toContain('<urlset');
    expect(sitemapText).toContain('https://isopulse.cutillaslab.xyz/es/');
    expect(sitemapText).toContain('https://isopulse.cutillaslab.xyz/en/');
    expect(sitemapText).toContain('https://isopulse.cutillaslab.xyz/es/guide');
    expect(sitemapText).toContain('https://isopulse.cutillaslab.xyz/en/guide');
    expect(sitemapText).toContain('https://isopulse.cutillaslab.xyz/llms.txt');
  });

  test('official /guide renders bilingual docs and TechArticle JSON-LD', async ({ page }) => {
    await page.goto('/es/guide');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(
      page.getByRole('heading', { name: 'Documentación y Guía de Despliegue' }),
    ).toBeVisible();
    const jsonLdText = await page
      .locator('script[type="application/ld+json"]')
      .first()
      .textContent();
    expect(jsonLdText).toContain('TechArticle');

    const languageSelect = page.locator('select[data-locale-select]');
    await Promise.all([page.waitForURL(/\/en\/guide$/), languageSelect.selectOption('en')]);

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(
      page.getByRole('heading', { name: 'Documentation & Self-Hosting Guide' }),
    ).toBeVisible();
  });

  test('Markdown for Agents: Accept: text/markdown returns clean markdown with Vary: Accept', async ({
    request,
  }) => {
    const mdRoot = await request.get('/', {
      maxRedirects: 0,
      headers: { Accept: 'text/markdown', 'Accept-Language': 'en-US,en;q=0.9' },
    });
    expect(mdRoot.status()).toBe(200);
    expect(mdRoot.headers()['content-type']).toContain('text/markdown');
    expect(mdRoot.headers()['vary']?.toLowerCase()).toContain('accept');
    expect(Number(mdRoot.headers()['x-markdown-tokens'])).toBeGreaterThan(50);
    const mdRootBody = await mdRoot.text();
    expect(mdRootBody).toContain('# ');
    expect(mdRootBody).toContain('Cuti27');
    expect(mdRootBody).not.toContain('<html');

    const mdGuideEs = await request.get('/es/guide', {
      headers: { Accept: 'text/markdown, text/html;q=0.8' },
    });
    expect(mdGuideEs.status()).toBe(200);
    expect(mdGuideEs.headers()['content-type']).toContain('text/markdown');
    const mdGuideBody = await mdGuideEs.text();
    expect(mdGuideBody).toContain('# Documentación y Guía de Despliegue');
    expect(mdGuideBody).toContain('Active Probe');

    const htmlLanding = await request.get('/en/', {
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    });
    expect(htmlLanding.status()).toBe(200);
    expect(htmlLanding.headers()['content-type']).toContain('text/html');
    expect(htmlLanding.headers()['vary']?.toLowerCase()).toContain('accept');
    expect(htmlLanding.headers()['link']).toContain('rel="service-doc"');
    expect(htmlLanding.headers()['link']).toContain('rel="describedby"');
    expect(htmlLanding.headers()['link']).toContain('</llms.txt>');

    const skillsIndexRes = await request.get('/.well-known/agent-skills/index.json');
    expect(skillsIndexRes.status()).toBe(200);
    const skillsRaw: unknown = await skillsIndexRes.json();
    if (
      !skillsRaw ||
      typeof skillsRaw !== 'object' ||
      !('$schema' in skillsRaw) ||
      typeof skillsRaw.$schema !== 'string' ||
      !('skills' in skillsRaw) ||
      !Array.isArray(skillsRaw.skills)
    ) {
      throw new Error('Expected valid Agent Skills discovery index');
    }
    expect(skillsRaw.$schema).toContain('schemas.agentskills.io/discovery');
    expect(skillsRaw.skills.length).toBeGreaterThanOrEqual(1);
    const primarySkill: unknown = skillsRaw.skills[0];
    if (
      !primarySkill ||
      typeof primarySkill !== 'object' ||
      !('name' in primarySkill) ||
      !('url' in primarySkill) ||
      !('digest' in primarySkill) ||
      typeof primarySkill.name !== 'string' ||
      typeof primarySkill.url !== 'string' ||
      typeof primarySkill.digest !== 'string'
    ) {
      throw new Error('Expected valid skill entry');
    }
    expect(primarySkill.name).toBe('self-host-isopulse');
    const skillRes = await request.get(primarySkill.url);
    expect(skillRes.status()).toBe(200);
    const skillBody = Buffer.from(await skillRes.body());
    const computedDigest = `sha256:${createHash('sha256').update(skillBody).digest('hex')}`;
    expect(primarySkill.digest).toBe(computedDigest);
  });
});
