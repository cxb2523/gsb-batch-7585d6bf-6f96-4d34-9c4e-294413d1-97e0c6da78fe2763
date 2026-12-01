import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['tests/unit/**/*.test.ts'],
        environment: 'node',
        globals: false,
        // TransitionSession 为纯逻辑（仅依赖 Events 与事件常量），无需 DOM/WebGL
    },
});
