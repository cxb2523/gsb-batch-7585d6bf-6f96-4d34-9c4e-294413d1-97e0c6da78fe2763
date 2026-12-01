// ==============================================
// 本地样例夹具校验：两个交替加载的 .splat 必须是合法的 32 字节记录
// （由 scripts/gen-sample-models.mjs 生成，已随仓库提供）
// ==============================================
import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../../public/sample-models');

describe('本地切换样例夹具', () => {
    it('model-a / model-b 的 .splat 与 meta.json 均存在', () => {
        for (const f of ['model-a.splat', 'model-a.meta.json', 'model-b.splat', 'model-b.meta.json']) {
            expect(existsSync(resolve(dir, f)), `${f} 缺失，可运行 npm run gen:sample 生成`).toBe(true);
        }
    });

    it('每条 .splat 记录为 32 字节，坐标/尺度/颜色在合理范围', () => {
        for (const [file, minCount, maxRadius] of [
            ['model-a.splat', 300, 3],
            ['model-b.splat', 280, 3],
        ] as const) {
            const buf = readFileSync(resolve(dir, file));
            expect(buf.length % 32).toBe(0);
            const count = buf.length / 32;
            expect(count).toBeGreaterThanOrEqual(minCount);

            let maxR = 0;
            for (let i = 0; i < count; i++) {
                const o = i * 32;
                const x = buf.readFloatLE(o + 0);
                const y = buf.readFloatLE(o + 4);
                const z = buf.readFloatLE(o + 8);
                const sx = buf.readFloatLE(o + 12);
                const sy = buf.readFloatLE(o + 16);
                const sz = buf.readFloatLE(o + 20);
                for (const v of [x, y, z, sx, sy, sz]) expect(Number.isFinite(v)).toBe(true);
                expect(Math.abs(x)).toBeLessThan(10);
                expect(Math.abs(y)).toBeLessThan(10);
                expect(Math.abs(z)).toBeLessThan(10);
                expect(sx).toBeGreaterThan(0);
                expect(sy).toBeGreaterThan(0);
                expect(sz).toBeGreaterThan(0);
                // 单位四元数编码：rw=255, rx=ry=rz=128
                expect(buf[o + 28]).toBe(255);
                expect(buf[o + 29]).toBe(128);
                expect(buf[o + 30]).toBe(128);
                expect(buf[o + 31]).toBe(128);
                expect(buf[o + 27]).toBe(255); // alpha
                maxR = Math.max(maxR, Math.hypot(x, y, z));
            }
            expect(maxR).toBeLessThan(maxRadius);
        }
    });

    it('两个 meta 的水印文字不同且开启 showWatermark', () => {
        const a = JSON.parse(readFileSync(resolve(dir, 'model-a.meta.json'), 'utf8'));
        const b = JSON.parse(readFileSync(resolve(dir, 'model-b.meta.json'), 'utf8'));
        expect(a.watermark).toBe('MODEL-A');
        expect(b.watermark).toBe('MODEL-B');
        expect(a.watermark).not.toBe(b.watermark);
        expect(a.showWatermark).toBe(true);
        expect(b.showWatermark).toBe(true);
        expect(a.disableTransitionEffectOnLoad).toBeFalsy();
        expect(b.disableTransitionEffectOnLoad).toBeFalsy();
    });
});
