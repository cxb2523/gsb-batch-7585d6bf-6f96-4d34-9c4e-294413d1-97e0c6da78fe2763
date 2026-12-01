import { defineConfig } from '@playwright/test';

/**
 * 连续切换模型验收（A1~A5）。
 * 默认使用 Playwright 自带 Chromium（`npx playwright install chromium`，
 * 配合 SwiftShader 软件 WebGL）；如需改用本机 Chrome/Edge，可设置
 * 环境变量 CHROME_EXECUTABLE 指向浏览器可执行文件。
 * 验收服务器由 `npm run dev:sample`（vite.sample.config.ts，端口 3199）提供。
 */
const browserExecutable = process.env.CHROME_EXECUTABLE || undefined;

export default defineConfig({
    testDir: '.',
    testMatch: /switch-models\.spec\.ts/,
    timeout: 120_000,
    expect: { timeout: 15_000 },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: [['list'], ['html', { open: 'never', outputFolder: '../../test-results/playwright-report' }]],
    use: {
        headless: true,
        actionTimeout: 20_000,
        navigationTimeout: 60_000,
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
        launchOptions: {
            ...(browserExecutable ? { executablePath: browserExecutable } : {}),
            args: [
                '--use-angle=swiftshader',
                '--enable-unsafe-swiftshader',
                '--ignore-gpu-blocklist',
                '--disable-gpu-sandbox',
                '--no-first-run',
                '--disable-extensions',
            ],
        },
    },
    webServer: {
        command: 'npm run dev:sample',
        url: 'http://localhost:3199/sample/switch-models.html',
        reuseExistingServer: true,
        timeout: 120_000,
    },
});
