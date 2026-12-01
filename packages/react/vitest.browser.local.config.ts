import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.browser.test.ts', 'tests/**/*.browser.test.tsx'],
    browser: {
      enabled: true,
      provider: 'playwright',
      instances: [{ browser: 'chromium' }],
      headless: true,
      // Local-only override: default browser port 63315 is in a Windows
      // TCP exclusion range on this machine (EACCES).
      api: { port: 43101, strictPort: true },
    },
  },
})
