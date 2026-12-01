import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.use({ viewport: { width: 1920, height: 1080 } });

async function completeLogin(page: Page): Promise<void> {
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill('e2epassword123');
  await Promise.all([page.waitForURL('**/es/cms'), page.locator('#login-submit').click()]);

  await expect(page.getByText('ADMIN', { exact: true })).toBeVisible();
  await expect(page.getByText(/CARGADOS \d+ NODOS @/)).toBeVisible();
}

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/es/login?next=%2Fes%2Fcms');
  await completeLogin(page);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readCategoryNames(payload: unknown): string[] {
  if (!isRecord(payload) || !Array.isArray(payload.categories)) return [];
  return payload.categories
    .filter((entry): entry is Record<string, unknown> => isRecord(entry))
    .map((entry) => (typeof entry.name === 'string' ? entry.name : ''));
}

async function saveCms(page: Page): Promise<void> {
  const saveResponse = page.waitForResponse(
    (response) => response.url().endsWith('/api/cms') && response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'GUARDAR', exact: true }).click();
  const response = await saveResponse;
  expect(response.status()).toBe(200);
  await expect(page.getByText(/GUARDADO @/)).toBeVisible();
}

test.describe('CMS, categories, projects, sources and export', () => {
  test('unauthenticated /es/cms redirects to login and admin enters the real database', async ({
    page,
  }) => {
    await page.goto('/es/cms');

    await expect(page).toHaveURL(/\/es\/login\?next=/);
    await expect(page.locator('#username')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();

    await completeLogin(page);

    await expect(page).toHaveURL(/\/es\/cms$/);
    await expect(page.getByText('ADMIN', { exact: true })).toBeVisible();
    await expect(page.getByText('DEMO DB', { exact: true })).toHaveCount(0);

    const me = await page.request.get('/api/auth/me');
    expect(me.status()).toBe(200);
    const authRaw: unknown = await me.json();
    expect(isRecord(authRaw)).toBe(true);
    if (!isRecord(authRaw)) throw new Error('Expected auth payload object');
    expect(authRaw.authEnabled).toBe(true);
    expect(authRaw.datasetMode).toBe('instance');
    expect(authRaw.isAdmin).toBe(true);
    expect(authRaw.canEdit).toBe(true);
  });

  test.describe('authenticated workspace', () => {
    test.beforeEach(async ({ page }) => {
      await loginAsAdmin(page);
    });

    test('CATEGORIES: create, save to SQLite, reload, then delete cleanly', async ({ page }) => {
      await page.getByRole('button', { name: /^CATEGORÍAS/ }).click();
      const generalName = page.locator('#cat-name-general');
      await expect(generalName).toBeVisible();

      await generalName.fill('Kubernetes E2E');
      await generalName.press('Enter');
      await expect(page.getByText('Kubernetes E2E', { exact: true })).toBeVisible();

      await saveCms(page);

      const persisted: unknown = await (await page.request.get('/api/cms')).json();
      expect(readCategoryNames(persisted)).toContain('Kubernetes E2E');

      await page.reload();
      await expect(page.getByText(/CARGADOS \d+ NODOS @/)).toBeVisible();
      await page.getByRole('button', { name: /^CATEGORÍAS/ }).click();
      await expect(page.getByText('Kubernetes E2E', { exact: true })).toBeVisible();

      await page
        .getByRole('button', { name: 'Eliminar categoría Kubernetes E2E', exact: true })
        .click();
      await expect(page.getByText('Kubernetes E2E', { exact: true })).toHaveCount(0);

      await saveCms(page);

      const cleaned: unknown = await (await page.request.get('/api/cms')).json();
      expect(readCategoryNames(cleaned)).not.toContain('Kubernetes E2E');
    });

    test('PROJECTS: default catalog loads and a new project is created', async ({ page }) => {
      await page.getByRole('button', { name: /^PROYECTOS/ }).click();

      const projectList = page.locator('aside[aria-label]').first();
      await expect(projectList.getByText('E-Commerce Storefront', { exact: true })).toBeVisible();
      await expect(projectList.getByText('ERP & Backoffice Portal', { exact: true })).toBeVisible();

      await page.getByRole('button', { name: '+ NUEVO PROYECTO' }).click();
      const nameInput = page.locator('input[id^="proj-name-"]');
      const codeInput = page.locator('input[id^="proj-code-"]');
      await expect(nameInput).toHaveValue(/NEW PROJECT|NUEVO PROYECTO/);

      await nameInput.fill('E2E Test Project');
      await codeInput.fill('E2E-01');

      await expect(projectList.getByText('E2E Test Project', { exact: true })).toBeVisible();
      await expect(projectList.getByText('E2E-01', { exact: true })).toBeVisible();

      await saveCms(page);
    });

    test('SOURCES: vault ready, metadata SSRF blocked, active probe create/delete', async ({
      page,
    }) => {
      await page.getByRole('button', { name: /^FUENTES/ }).click();

      await expect(page.getByText(/AES-256-GCM LISTO/)).toBeVisible();

      // Cloud metadata / link-local targets must be rejected server-side and surfaced in the UI.
      await page.locator('#source-name').fill('SSRF Glances');
      await expect(page.locator('#source-kind')).toHaveValue('glances');
      await page.locator('#source-base-url').fill('http://169.254.169.254/latest/meta-data/');
      await page.getByRole('button', { name: /CREAR FUENTE/ }).click();

      const blocked = page.getByRole('status').filter({ hasText: /BLOCKED CLOUD METADATA/i });
      await expect(blocked).toBeVisible();
      await expect(blocked).toContainText('169.254.169.254');
      await expect(page.locator('ul > li').filter({ hasText: 'SSRF Glances' })).toHaveCount(0);

      // A valid active probe source is accepted, listed and then removed.
      await page.locator('#source-name').fill('E2E Probe');
      await page.locator('#source-kind').selectOption('active_probe');
      await page.getByRole('button', { name: /CREAR FUENTE/ }).click();

      const probeRow = page.locator('ul > li').filter({ hasText: 'E2E Probe' });
      await expect(probeRow).toHaveCount(1);
      await expect(probeRow.getByText('E2E Probe', { exact: true })).toBeVisible();

      await probeRow.getByRole('button', { name: 'BORRAR', exact: true }).click();
      await expect(probeRow).toHaveCount(0);
    });

    test('EXPORT JSON: topology structure only, never telemetry secrets', async ({ page }) => {
      await saveCms(page);

      await page.getByRole('button', { name: /Ajustes|Settings/ }).click();
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'EXPORTAR JSON' }).click();
      const download = await downloadPromise;

      expect(download.suggestedFilename()).toBe('isopulse-cms.json');
      const downloadPath = await download.path();
      expect(downloadPath).not.toBeNull();
      if (!downloadPath) throw new Error('Expected downloaded JSON path');

      const rawJson = await readFile(downloadPath, 'utf8');
      const exported: unknown = JSON.parse(rawJson);
      expect(isRecord(exported)).toBe(true);
      if (!isRecord(exported) || !isRecord(exported.topology)) {
        throw new Error('Expected exported topology object');
      }

      expect(Array.isArray(exported.topology.nodes)).toBe(true);
      expect(Array.isArray(exported.topology.edges)).toBe(true);
      expect(Array.isArray(exported.topology.groups)).toBe(true);
      expect(Array.isArray(exported.categories)).toBe(true);
      expect(Array.isArray(exported.projects)).toBe(true);
      expect(Array.isArray(exported.pages)).toBe(true);

      expect(rawJson).not.toContain('telemetry_sources');
      expect(rawJson).not.toContain('secretEnc');
      expect(rawJson).not.toContain('enc:v1:');
      expect(rawJson).not.toContain('e2e-test-secret-key');
    });

    test('ACCESS: admin user and auth.login / cms.save / source.create audit events', async ({
      page,
    }) => {
      // Guarantee the three audit actions exist even when this test runs alone.
      await saveCms(page);

      await page.getByRole('button', { name: /^FUENTES/ }).click();
      await page.locator('#source-name').fill('Audit Probe');
      await page.locator('#source-kind').selectOption('active_probe');
      await page.getByRole('button', { name: /CREAR FUENTE/ }).click();
      const auditProbe = page.locator('ul > li').filter({ hasText: 'Audit Probe' });
      await expect(auditProbe).toHaveCount(1);
      await auditProbe.getByRole('button', { name: 'BORRAR', exact: true }).click();
      await expect(auditProbe).toHaveCount(0);

      await page.getByRole('button', { name: /^ACCESO/ }).click();

      await expect(page.getByText(/AUTH ACTIVA/)).toBeVisible();

      const usersSection = page.locator('section').filter({ hasText: 'USUARIOS' }).first();
      const adminRow = usersSection.getByRole('listitem').filter({ hasText: 'admin' }).first();
      await expect(adminRow).toBeVisible();
      await expect(adminRow.getByText('admin', { exact: true })).toBeVisible();
      await expect(adminRow.getByText('ADMIN', { exact: true })).toBeVisible();

      const auditTable = page.locator('table');
      await expect(auditTable).toBeVisible();
      await expect(auditTable).toContainText(/AUTH\.LOGIN/i);
      await expect(auditTable).toContainText(/CMS\.SAVE/i);
      await expect(auditTable).toContainText(/SOURCE\.CREATE/i);
    });
  });
});
