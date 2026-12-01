import { defineConfig } from 'vitest/config'

export default defineConfig({
  optimizeDeps: {
    include: ['signia'],
  },
  test: {
    include: ['tests/**/*.browser.test.ts'],
    browser: {
      enabled: true,
      provider: 'playwright',
      instances: [{ browser: 'chromium' }],
      headless: true,
      // Local-only override: the vitest default browser port 63315 falls
      // inside a Windows TCP exclusion range on this machine (EACCES).
      api: { port: 43100, strictPort: true },
    },
  },
})
