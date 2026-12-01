// ==============================================
// 验收 A1~A5 的浏览器端到端测试（Playwright + 本机 Chrome / SwiftShader）
// 样例页：/sample/switch-models.html?manual=1（测试显式驱动，避免自动加载竞态）
// 运行：npm run gen:sample && npm run test:e2e
// ==============================================
import { test, expect, type Page, type ConsoleMessage } from '@playwright/test';

const PAGE_URL = 'http://localhost:3199/sample/switch-models.html?manual=1';

interface LabState {
    ready: boolean;
    currentModel: 'A' | 'B' | null;
    seq: number;
    generation: number | null;
    visibleRadius: number | null;
    lightRadius: number | null;
    pointMode: boolean | null;
    showWaterMark: boolean | null;
    shDegree: number | null;
    minPixelDiameter: number | null;
    qualityLevel: number | null;
    sortType: number | null;
    disableTransitionEffectOnLoad: boolean | null;
    watermark: string;
    canvasCount: number;
    traceLen: number;
    settledSeq: number;
}

async function gotoLab(page: Page): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg: ConsoleMessage) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    await page.goto(PAGE_URL, { waitUntil: 'load' });
    await page.waitForFunction(() => !!(window as any).__switchLab, null, { timeout: 30_000 });
    // 注意：?manual=1 不自动加载模型，SplatMesh 材质在首个模型计数就绪后才创建，
    // 因此这里只确认实验室挂载与 WebGL 可用；ready 由各用例 load+waitSettled 保证。
    const glOk = await page.evaluate(() => {
        const c = document.createElement('canvas');
        return !!(c.getContext('webgl2') || c.getContext('webgl'));
    });
    expect(glOk, '浏览器必须提供 WebGL 上下文').toBe(true);
    return errors;
}

async function state(page: Page): Promise<LabState> {
    return page.evaluate(() => (window as any).__switchLab.getState());
}

async function pixelColors(page: Page) {
    return page.evaluate(() => (window as any).__switchLab.samplePixels());
}

test.describe('Reall3dViewer 连续切换状态隔离（A1~A6）', () => {
    test('A1/A3/A4：A 完成后切 B —— 新过渡重放、水印换 B、options 落到新模型', async ({ page }) => {
        const errors = await gotoLab(page);

        // ---- 加载 A 并等待过渡收尾 ----
        const seqA = await page.evaluate(() => (window as any).__switchLab.load('A'));
        expect(seqA).toBe(1);
        await page.evaluate((s: number) => (window as any).__switchLab.waitSettled(s, 30_000), seqA);
        const sA = await state(page);
        expect(sA.currentModel).toBe('A');
        expect(sA.watermark).toBe('MODEL-A');
        expect(sA.showWaterMark).toBe(true);
        expect(sA.canvasCount).toBe(1);

        // A 的过渡曲线确实推进过（currentVisibleRadius 曾明显 > 0）
        const aTrace = await page.evaluate((seq: number) => {
            const tr = (window as any).__switchLab.trace.filter((d: any) => d.seq === seq);
            return { maxVr: Math.max(0, ...tr.map((d: any) => d.vr)), maxLr: Math.max(0, ...tr.map((d: any) => d.lr)) };
        }, seqA);
        expect(aTrace.maxVr).toBeGreaterThan(0.5);
        expect(aTrace.maxLr).toBeGreaterThan(0.01); // 默认 ModelCenterCirccle 光圈也走过

        // 页面像素级验收：A 画面以暖橙为主（夹具颜色可区分，且证明像素采样有效）
        const pxA = await pixelColors(page);
        expect(pxA.warm, `模型 A 画面应偏暖橙：${JSON.stringify(pxA)}`).toBeGreaterThan(pxA.cool * 2);

        // ---- 切换 B（A 已完整结束）----
        const seqB = await page.evaluate(() => (window as any).__switchLab.load('B'));
        expect(seqB).toBe(2);

        // 等待 B 的过渡收尾（内部含完整的重置→圆圈扩大→光圈→收敛）
        await page.evaluate((s: number) => (window as any).__switchLab.waitSettled(s, 30_000), seqB);

        const sB = await state(page);
        expect(sB.currentModel).toBe('B');
        // A3：水印必须是 B 的文字，不残留 A
        expect(sB.watermark).toBe('MODEL-B');
        expect(sB.watermark).not.toContain('MODEL-A');
        expect(sB.showWaterMark).toBe(true);
        expect(sB.pointMode).toBe(false); // 默认点云开场 → 光圈过渡后收敛为正常模式
        expect(sB.settledSeq).toBe(seqB);

        // A1：B 这一轮（重置后的新会话代次）trace 重新出现完整的半径爬升。
        // 注意 seq 在 lab.load 开头即递增，而 SplatLoadSessionReset 在 meta 拉取后的
        // addModel 派发中才换代；因此只统计 gen === sessionGen 的“重置后”样本，
        // 排除 meta 拉取窗口内仍属于上一代的前导帧。
        const bTrace = await page.evaluate((seq: number) => {
            const lab = (window as any).__switchLab;
            const sessionGen = lab.session.currentGeneration;
            const trAll = lab.trace.filter((d: any) => d.seq === seq);
            const tr = trAll.filter((d: any) => d.gen === sessionGen);
            const first = tr.slice(0, 12);
            return {
                count: tr.length,
                maxVr: Math.max(0, ...tr.map((d: any) => d.vr)),
                maxLr: Math.max(0, ...tr.map((d: any) => d.lr)),
                minFirstVr: Math.min(...first.map((d: any) => d.vr)),
                gens: [...new Set(trAll.map((d: any) => d.gen))].sort((a, b) => a - b),
                sessionGen,
            };
        }, seqB);
        expect(bTrace.count).toBeGreaterThan(30);
        expect(bTrace.maxVr).toBeGreaterThan(0.5); // 新的圆圈扩大过渡真实发生
        expect(bTrace.maxLr).toBeGreaterThan(0.01); // 新的光圈扫过真实发生
        expect(bTrace.minFirstVr).toBeLessThan(0.05); // 重置后从初始值开始
        // 重置后的样本全部属于新代次；seq=B 的少量前导帧可能落在 meta 拉取窗口的上一代次（时序相关）
        expect(bTrace.gens).toContain(bTrace.sessionGen);
        expect(Math.min(...bTrace.gens)).toBeGreaterThanOrEqual(bTrace.sessionGen - 1);

        // 页面像素级验收（A3 的可观察核心）：B 上传成功后画面必须以冷蓝为主，
        // 不能残留 A 的暖橙球体（此前 image.data 被清空导致 B 上传失败、画面残留 A）
        const pxB = await pixelColors(page);
        expect(pxB.cool, `模型 B 画面应偏冷蓝且无 A 暖色残留：${JSON.stringify(pxB)}`).toBeGreaterThan(pxB.warm * 1.2);

        // 视觉留证（供人工查看）
        await page.screenshot({ path: 'test-results/e2e/after-b-settled.png', fullPage: false });

        // ---- A4：切换后 viewer.options() 写入 qualityLevel/sortType/pointcloud/disable 落到新模型 ----
        await page.evaluate(() =>
            (window as any).__switchLab.applyOptions({
                qualityLevel: 3,
                sortType: 2,
                pointcloudMode: false,
                disableTransitionEffectOnLoad: true,
            }),
        );
        await page.waitForFunction(
            () => {
                const s = (window as any).__switchLab.getState();
                return s.qualityLevel === 3 && s.sortType === 2 && s.pointMode === false && s.disableTransitionEffectOnLoad === true;
            },
            null,
            { timeout: 10_000 },
        );
        const sOpt = await state(page);
        expect(sOpt.qualityLevel).toBe(3);
        expect(sOpt.sortType).toBe(2);
        expect(sOpt.pointMode).toBe(false);
        expect(sOpt.disableTransitionEffectOnLoad).toBe(true);
        // 质量级别 L3（PC）对应的最小像素直径=2 已写入材质 uniform（旧模型/旧级别参数不覆盖）
        await page.waitForFunction(() => (window as any).__switchLab.getState().minPixelDiameter === 2, null, { timeout: 10_000 });

        // 再切回 A，确认 options 之后的新会话仍按新 meta/基线收敛且无异常
        const seqA2 = await page.evaluate(() => (window as any).__switchLab.load('A'));
        await page.evaluate((s: number) => (window as any).__switchLab.waitSettled(s, 30_000), seqA2);
        const sA2 = await state(page);
        expect(sA2.currentModel).toBe('A');
        expect(sA2.watermark).toBe('MODEL-A');

        expect(errors, `页面不应有未捕获异常/console.error：\n${errors.join('\n')}`).toEqual([]);
    });

    test('A2：A 过渡进行中立即切 B —— 旧会话失效、旧半径停推、B 从初始值重开', async ({ page }) => {
        const errors = await gotoLab(page);

        const race = await page.evaluate(() => (window as any).__switchLab.raceSwitch());
        // raceSwitch 内部：load A → 采到 vr>0.03 → 立即 load B
        expect(race.seqA).toBe(1);
        expect(race.seqB).toBe(2);
        expect(race.aVr).toBeGreaterThan(0.03); // 确实在 A 过渡中途切换

        // 等待 B 收尾
        await page.evaluate(() => (window as any).__switchLab.waitSettled((window as any).__switchLab.seq, 30_000));

        const analysis = await page.evaluate(() => {
            const lab = (window as any).__switchLab;
            const seqB = lab.seq;
            const sessionGen = lab.session.currentGeneration;
            const trAll = lab.trace.filter((d: any) => d.seq === seqB);
            // 只看 B 会话重置（换代）之后的样本，避免把 A 过渡中途的残留帧算到 B 头上
            const trB = trAll.filter((d: any) => d.gen === sessionGen);
            return {
                seqB,
                firstVr: trB.slice(0, 40).map((d: any) => d.vr),
                maxVr: Math.max(0, ...trB.map((d: any) => d.vr)),
                maxLr: Math.max(0, ...trB.map((d: any) => d.lr)),
                generation: sessionGen,
                oldGenStillActive: lab.session.isActive(1), // A 的会话代次
                raceInfo: lab.raceInfo,
                state: lab.getState(),
            };
        });

        // B 的过渡在重置后从近 0 的初始半径重新爬升（旧 A 循环已被代次作废）
        expect(Math.min(...analysis.firstVr)).toBeLessThan(0.05);
        expect(analysis.maxVr).toBeGreaterThan(0.5);
        expect(analysis.maxLr).toBeGreaterThan(0.01);
        // 旧会话代次已被 beginLoad 作废：旧循环回调被短路，不再推进共享 uniform
        expect(analysis.oldGenStillActive).toBe(false);
        expect(analysis.generation).toBeGreaterThanOrEqual(2);
        expect(analysis.state.watermark).toBe('MODEL-B');

        await page.screenshot({ path: 'test-results/e2e/race-b.png', fullPage: false });
        expect(errors, `竞态流程不应有异常：\n${errors.join('\n')}`).toEqual([]);
    });

    test('A5：dispose() 后在同一容器 new Reall3dViewer 并 addModel 不崩溃、不串状态', async ({ page }) => {
        const errors = await gotoLab(page);

        const seqA = await page.evaluate(() => (window as any).__switchLab.load('A'));
        await page.evaluate((s: number) => (window as any).__switchLab.waitSettled(s, 30_000), seqA);
        expect((await state(page)).canvasCount).toBe(1);

        // 销毁旧 viewer 并在同一 #gsviewer 容器重建（样例按钮等价逻辑）
        const recreated = await page.evaluate(() => (window as any).__switchLab.recreate());
        expect(recreated.canvasCount).toBe(1); // 旧 canvas 已移除、新 canvas 已挂载
        expect(recreated.generation).toBe(0); // 新会话控制器
        expect(recreated.currentModel).toBeNull();

        // 新实例加载 B
        const seqB = await page.evaluate(() => (window as any).__switchLab.load('B'));
        expect(seqB).toBe(1); // lab seq 已随重建复位
        await page.evaluate((s: number) => (window as any).__switchLab.waitSettled(s, 30_000), seqB);

        const s = await state(page);
        expect(s.currentModel).toBe('B');
        expect(s.watermark).toBe('MODEL-B'); // 新实例水印不携带旧实例 A
        expect(s.canvasCount).toBe(1);
        expect(s.ready).toBe(true);

        await page.screenshot({ path: 'test-results/e2e/recreated-b.png', fullPage: false });
        expect(errors, `dispose/重建流程不应有异常：\n${errors.join('\n')}`).toEqual([]);
    });

    test('A6：样例页面按钮可人工驱动 A⇄B 切换（UI 冒烟）', async ({ page }) => {
        const errors = await gotoLab(page);

        await page.click('#btnA');
        await page.waitForFunction(() => (window as any).__switchLab.getState().watermark === 'MODEL-A', null, { timeout: 30_000 });
        await expect(page.locator('#badgeModel')).toContainText('A');

        await page.click('#btnB');
        await page.waitForFunction(() => (window as any).__switchLab.getState().watermark === 'MODEL-B', null, { timeout: 30_000 });
        await expect(page.locator('#badgeModel')).toContainText('B');
        expect(await state(page)).toMatchObject({ currentModel: 'B', watermark: 'MODEL-B' });

        expect(errors, `UI 操作不应有异常：\n${errors.join('\n')}`).toEqual([]);
    });
});
