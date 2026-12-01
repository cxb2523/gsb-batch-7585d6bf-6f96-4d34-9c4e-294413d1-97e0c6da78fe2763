// 本地样例 / 自动化验收专用 Vite 配置：
// 仅启用 GLSL 插件（样例直接引用 src 下的 TS 源码与 .glsl），固定端口、不自动开浏览器。
// 用法：npm run dev:sample  →  http://localhost:3199/sample/switch-models.html
import { defineConfig } from 'vite';
import glsl from 'vite-plugin-glsl';
import { resolve } from 'path';

export default defineConfig({
    plugins: [glsl({ include: ['**/*.glsl'] })],
    root: resolve(__dirname, '.'),
    publicDir: resolve(__dirname, 'public'),
    base: './',
    server: {
        port: 3199,
        strictPort: true,
        open: false,
        fs: { strict: false },
    },
    preview: {
        port: 4199,
        strictPort: true,
    },
    esbuild: {
        // 与主配置一致：生产/开发均保留 console 以便样例观察日志（这里不 pure）
    },
});
