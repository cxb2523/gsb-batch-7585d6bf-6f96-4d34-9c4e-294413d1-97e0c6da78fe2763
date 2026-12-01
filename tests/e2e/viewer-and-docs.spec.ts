import { expect, test, type ConsoleMessage } from '@playwright/test';

function collectConsoleErrors(): {
  messages: string[];
  listener: (message: ConsoleMessage) => void;
} {
  const messages: string[] = [];
  const listener = (message: ConsoleMessage): void => {
    if (message.type() === 'error') messages.push(message.text());
  };
  return { messages, listener };
}

test.describe('Anonymous public demo experience', () => {
  test('demo viewer exposes the unified navbar, simulated telemetry and topology filters', async ({
    page,
  }) => {
    const { messages, listener } = collectConsoleErrors();
    page.on('console', listener);

    await page.goto('/es/viewer');

    // The demo dataset is resolved from /api/auth/me after the island mounts.
    await expect(page.getByText('DEMO DB', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'ENTRAR', exact: true })).toBeVisible();

    const liveMode = page.getByRole('button', { name: 'EN VIVO', exact: true });
    const simulateMode = page.getByRole('button', { name: 'SIMULAR', exact: true });
    await expect(simulateMode).toHaveAttribute('aria-pressed', 'true');
    await expect(liveMode).toBeDisabled();

    await page.getByRole('button', { name: /FILTROS/ }).click();

    await expect(page.getByRole('button', { name: /^TRÁFICO/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^BASE DE DATOS/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^ALMACENAMIENTO/ })).toBeVisible();

    await expect(page.getByRole('button', { name: /STOREFRONT/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Production', exact: true })).toBeVisible();

    expect(messages, `Viewer console errors:\n${messages.join('\n')}`).toEqual([]);
  });

  test('demo docs render projects, nodes and runbooks with interactive search (read-only)', async ({
    page,
  }) => {
    const { messages, listener } = collectConsoleErrors();
    page.on('console', listener);

    await page.goto('/es/docs');

    const sidebar = page.locator('aside[aria-label="Navegación de documentación"]');
    await expect(sidebar).toBeVisible();

    // Projects, nodes and runbooks from the public demo dataset.
    await expect(page.getByRole('button', { name: /Global Storefront/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Telemetry Ingestion Mesh/ })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /Zero-Downtime Failover Runbook/ }),
    ).toBeVisible();
    await expect(sidebar.getByRole('button', { name: /ANYCAST-EDGE/ })).toBeVisible();

    // The default selection is the first project and its Markdown is rendered.
    await expect(page.getByRole('heading', { name: 'Global Storefront' }).first()).toBeVisible();
    await expect(page.getByText(/Request path/).first()).toBeVisible();

    // Interactive search: only the Redis runbook survives, no project buttons remain.
    const search = page.getByRole('textbox', { name: /Buscar documentación/ });
    await search.fill('redis');
    await expect(
      page.getByRole('button', { name: /Redis Cache Stampede Mitigation/ }),
    ).toBeVisible();
    await expect(page.locator('aside section').first().getByRole('button')).toHaveCount(0);

    await page.getByRole('button', { name: /Redis Cache Stampede Mitigation/ }).click();
    await page.waitForURL(/page=page-cache-stampede/);
    await expect(
      page.getByRole('heading', { name: 'Redis Cache Stampede Mitigation' }).first(),
    ).toBeVisible();
    await expect(page.getByText(/TTL jitter/).first()).toBeVisible();

    // Anonymous visitors are strictly read-only.
    await expect(page.getByRole('button', { name: /NUEVO RUNBOOK/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'EDITAR', exact: true })).toHaveCount(0);

    expect(messages, `Docs console errors:\n${messages.join('\n')}`).toEqual([]);
  });
});
