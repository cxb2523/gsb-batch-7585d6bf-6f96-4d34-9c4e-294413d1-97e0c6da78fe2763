import { expect, test } from '@playwright/test';

/**
 * SEC-01: a locale prefix must never rewrite an API route past middleware
 * authorization. Astro's optional `/{locale}` segment is a page concern only.
 */
test.describe('SEC-01 locale-prefixed API bypass', () => {
  const cases = [
    { method: 'POST', path: '/es/api/users' },
    { method: 'GET', path: '/en/api/audit' },
    { method: 'GET', path: '/es/api/sources' },
    { method: 'POST', path: '/es/api/backup/export' },
  ] as const;

  for (const { method, path } of cases) {
    test(`${method} ${path} is not served as an API route`, async ({ request }) => {
      const response = await request.fetch(path, { method });
      expect(response.status()).not.toBe(200);
      expect(response.status()).toBe(404);
    });
  }
});

/**
 * SEC-02: trailing slashes must not dodge exact-path authorization checks for
 * admin or CMS write endpoints.
 */
test.describe('SEC-02 trailing-slash API bypass', () => {
  const cases = [
    { method: 'PUT', path: '/api/cms/' },
    { method: 'PATCH', path: '/api/cms/positions/' },
    { method: 'GET', path: '/api/audit/' },
    { method: 'GET', path: '/api/users/' },
    { method: 'GET', path: '/api/tokens/' },
    { method: 'POST', path: '/api/backup/export/' },
  ] as const;

  for (const { method, path } of cases) {
    test(`unauthenticated ${method} ${path} is rejected`, async ({ request }) => {
      const response = await request.fetch(path, { method });
      expect(response.status()).not.toBe(200);
      expect(response.status()).toBe(401);
    });
  }
});

/**
 * SEC-06: control characters in `next` used to smuggle an absolute URL through
 * the login redirect. The login page must fall back to a local root target.
 */
test.describe('SEC-06 open redirect guard', () => {
  test('discards a tab-prefixed external next target', async ({ request }) => {
    const response = await request.get('/es/login?next=/%09/evil.com');
    expect(response.status()).toBe(200);

    const html = await response.text();
    expect(html).not.toContain('evil.com');
    expect(html).toContain('data-next="/"');
  });
});

/**
 * SEC-08: baseline browser hardening headers on a rendered page.
 */
test.describe('SEC-08 security headers', () => {
  test('serves nosniff, DENY framing and a referrer policy', async ({ request }) => {
    const response = await request.get('/en/');
    expect(response.status()).toBe(200);

    const headers = response.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBeTruthy();
  });
});
