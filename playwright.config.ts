import { defineConfig, devices } from '@playwright/test';

const HOST = '127.0.0.1';
const PORT = 4391;
const BASE_URL = `http://${HOST}:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'rm -f /tmp/isopulse-pw-*.db* && node ./dist/server/entry.mjs',
    url: `${BASE_URL}/robots.txt`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      HOST,
      ISOPULSE_DB_FILE: '/tmp/isopulse-pw-inst.db',
      ISOPULSE_PUBLIC_DEMO_DB_FILE: '/tmp/isopulse-pw-demo.db',
      // Never migrate the developer's real data/cms-state.json during E2E runs.
      ISOPULSE_DATA_FILE: '/tmp/isopulse-pw-nonexistent.json',
      ISOPULSE_PUBLIC_LANDING: 'true',
      ISOPULSE_AUTH_ENABLED: 'true',
      ISOPULSE_PUBLIC_READ: 'true',
      ISOPULSE_MCP_ENABLED: 'true',
      ISOPULSE_ADMIN_USER: 'admin',
      ISOPULSE_ADMIN_PASSWORD: 'e2epassword123',
      ISOPULSE_SECRET_KEY: 'e2e-test-secret-key-at-least-32-chars!!',
      ISOPULSE_SITE_URL: 'https://isopulse.cutillaslab.xyz',
    },
  },
});
