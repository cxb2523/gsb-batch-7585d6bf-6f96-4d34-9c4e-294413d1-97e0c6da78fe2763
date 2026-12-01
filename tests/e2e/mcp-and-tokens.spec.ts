import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1920, height: 1080 } });

const TOKEN_NAME = 'E2E Agent';
const E2E_NODE_ID = 'mcp-e2e-node';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`Expected ${label} to be an object`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Expected ${label} to be a string`);
  return value;
}

function rpcResult(payload: unknown): Record<string, unknown> {
  const envelope = requireRecord(payload, 'JSON-RPC envelope');
  return requireRecord(envelope.result, 'JSON-RPC result');
}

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

interface McpOutcome {
  status: number;
  payload: unknown;
  headers: Record<string, string>;
}

async function callMcp(page: Page, token: string | null, body: unknown): Promise<McpOutcome> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== null) headers.Authorization = `Bearer ${token}`;

  const response = await page.request.post('/api/mcp', {
    headers,
    data: JSON.stringify(body),
  });
  const text = await response.text();
  const payload: unknown = text.length === 0 ? null : JSON.parse(text);
  return { status: response.status(), payload, headers: response.headers() };
}

function initializeRequest(): Record<string, unknown> {
  return { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
}

function toolCall(
  id: number,
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

async function fetchCms(page: Page): Promise<Record<string, unknown>> {
  const response = await page.request.get('/api/cms');
  expect(response.status()).toBe(200);
  const payload: unknown = await response.json();
  return requireRecord(payload, 'CMS payload');
}

function topologyNodes(cms: Record<string, unknown>): Array<Record<string, unknown>> {
  const topology = requireRecord(cms.topology, 'CMS topology');
  const nodes = topology.nodes;
  if (!Array.isArray(nodes)) throw new Error('Expected CMS topology nodes array');
  const entries: unknown[] = nodes;
  return entries.map((entry) => requireRecord(entry, 'CMS node'));
}

test.describe('MCP discovery endpoints', () => {
  test('security.txt advertises the GitHub security advisory contact', async ({ request }) => {
    const response = await request.get('/.well-known/security.txt');
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body).toContain('github.com/cuti27/isoPulse/security/advisories/new');
  });

  test('server card exposes isoPulse server info and bearer authentication', async ({
    request,
  }) => {
    const response = await request.get('/.well-known/mcp/server-card.json');
    expect(response.status()).toBe(200);

    const payload: unknown = await response.json();
    const card = requireRecord(payload, 'server card');
    const serverInfo = requireRecord(card.serverInfo, 'serverInfo');
    expect(serverInfo.name).toBe('isoPulse');
    const authentication = requireRecord(card.authentication, 'authentication');
    expect(authentication.type).toBe('bearer');
  });

  test('POST /api/mcp without a Bearer token returns 401 with WWW-Authenticate', async ({
    request,
  }) => {
    const response = await request.post('/api/mcp', {
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify(initializeRequest()),
    });
    expect(response.status()).toBe(401);
    expect(response.headers()['www-authenticate']).toContain('Bearer');
  });
});

test.describe('MCP tokens and tools through the CMS UI', () => {
  test('admin issues, uses and revokes a write token end to end', async ({ page }) => {
    await loginAsAdmin(page);

    await page.getByRole('button', { name: /^ACCESO/ }).click();

    const tokenSection = page.locator('section').filter({ hasText: 'TOKENS DE API Y MCP' });
    await expect(tokenSection).toHaveCount(1);
    await expect(tokenSection.getByText('MCP ACTIVO', { exact: true })).toBeVisible();

    await tokenSection.locator('#mcp-token-name').fill(TOKEN_NAME);
    await tokenSection.locator('#mcp-token-scope').selectOption('write');
    await tokenSection.getByRole('button', { name: /CREAR TOKEN/ }).click();

    const reveal = tokenSection.locator('code');
    await expect(reveal).toBeVisible();
    const rawToken = (await reveal.textContent())?.trim() ?? '';
    expect(rawToken.startsWith('isp_live_')).toBe(true);

    const initialize = await callMcp(page, rawToken, initializeRequest());
    expect(initialize.status).toBe(200);
    expect(rpcResult(initialize.payload).protocolVersion).toBe('2025-03-26');

    const topology = await callMcp(page, rawToken, toolCall(2, 'get_topology', {}));
    expect(topology.status).toBe(200);
    const topologyText = rpcResult(topology.payload).content;
    expect(Array.isArray(topologyText)).toBe(true);

    const upsert = await callMcp(
      page,
      rawToken,
      toolCall(3, 'upsert_node', {
        id: E2E_NODE_ID,
        label: 'MCP E2E Node',
        type: 'server',
        groupId: 'core',
      }),
    );
    expect(upsert.status).toBe(200);
    expect(rpcResult(upsert.payload).error).toBeUndefined();

    const afterCreate = topologyNodes(await fetchCms(page));
    expect(afterCreate.some((node) => node.id === E2E_NODE_ID)).toBe(true);

    const deleted = await callMcp(page, rawToken, toolCall(4, 'delete_node', { id: E2E_NODE_ID }));
    expect(deleted.status).toBe(200);
    expect(rpcResult(deleted.payload).error).toBeUndefined();

    const afterDelete = topologyNodes(await fetchCms(page));
    expect(afterDelete.some((node) => node.id === E2E_NODE_ID)).toBe(false);

    const tokenRow = tokenSection.locator('tbody tr').filter({ hasText: TOKEN_NAME }).first();
    await expect(tokenRow.getByText('ACTIVO', { exact: true })).toBeVisible();
    await tokenRow.getByRole('button', { name: `Revocar token ${TOKEN_NAME}` }).click();
    await expect(tokenRow.getByText('REVOCADO', { exact: true })).toBeVisible();

    const revoked = await callMcp(page, rawToken, initializeRequest());
    expect(revoked.status).toBe(401);
    expect(revoked.headers['www-authenticate']).toContain('Bearer');
    expect(requireString(requireRecord(revoked.payload, 'revoked payload').error, 'error')).toMatch(
      /Bearer token/i,
    );
  });
});
