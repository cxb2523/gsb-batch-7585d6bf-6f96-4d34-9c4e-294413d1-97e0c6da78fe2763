// ==============================================
// 连续切换模型：本地可复现样例的驱动 + 观察台
// 对应验收 A1（新过渡重放）/ A2（旧循环停止）/ A3（水印更新）/ A4（options 落地）/ A5（dispose 重建）
// 对外暴露 window.__switchLab 供 Playwright / 人工控制台驱动与断言
// ==============================================
import { Reall3dViewer } from '../src/reall3d/viewer/Reall3dViewer';
import { WebGLRenderer } from 'three';
import { GetCachedWaterMark, GetOptions, OnSmallSceneShowDone } from '../src/reall3d/events/EventConstants';
import {
    VarCurrentLightRadius,
    VarCurrentVisibleRadius,
    VarMinPixelDiameter,
    VarPointMode,
    VarShDegree,
    VarShowWaterMark,
} from '../src/reall3d/meshs/splatmesh/WebglVars';
import { getTransitionSession } from '../src/reall3d/meshs/splatmesh/TransitionSession';

type ModelId = 'A' | 'B';

interface ModelDef {
    id: ModelId;
    url: string;
    watermark: string;
    label: string;
}

const MODELS: Record<ModelId, ModelDef> = {
    A: { id: 'A', url: '/sample-models/model-a.splat', watermark: 'MODEL-A', label: 'Aurora-Sphere-A（暖橙球体）' },
    B: { id: 'B', url: '/sample-models/model-b.splat', watermark: 'MODEL-B', label: 'Frost-Cube-B（冷蓝立方体）' },
};

interface TraceSample {
    t: number;
    seq: number;
    gen: number;
    vr: number;
    lr: number;
    pm: number;
    sh: number;
}

export interface LabState {
    ready: boolean;
    currentModel: ModelId | null;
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

/**
 * 本地字形服务桩：Reall3dViewer 的文字水印通过
 * POST https://reall3d.com/gsfont/api/getGaussianText 取字形点阵。
 * 样例默认拦截该请求并返回确定性点阵，使整个样例离线可复现；
 * 加 ?realwm=1 则走真实服务。
 */
function installGlyphStub(): void {
    if (new URLSearchParams(location.search).get('realwm')) return;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input: any, init?: any) => {
        const url: string = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/gsfont/api/getGaussianText')) {
            let text = 'WATERMARK';
            try {
                if (init?.body instanceof FormData) text = String(init.body.get('text') || text);
            } catch {
                /* ignore */
            }
            // 每个字符返回 5 个编码点（编码约定见 SetupGaussianText）
            const dataJson: number[][] = Array.from(text).map(() => {
                const pattern: Array<[number, number]> = [
                    [0.2, 0.2],
                    [0.8, 0.2],
                    [0.2, 0.8],
                    [0.8, 0.8],
                    [0.5, 0.5],
                ];
                return pattern.map(([px, py]) => {
                    const xIdx = 9 + Math.round(px * 2);
                    const yIdx = 9 + Math.round(py * 2);
                    return (yIdx + 10) * 20 + (xIdx + 10);
                });
            });
            return new Response(JSON.stringify({ success: true, data: JSON.stringify(dataJson) }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        return nativeFetch(input, init);
    };
}

class SwitchLab {
    public viewer: any = null;
    public splat: any = null;
    public session: ReturnType<typeof getTransitionSession> | null = null;
    public trace: TraceSample[] = [];
    public seq = 0;
    public currentId: ModelId | null = null;
    public settledSeq = -1;
    public last: TraceSample | null = null;
    public raceInfo: any = null;
    private activity: Record<number, boolean> = {};
    private autoTimer: ReturnType<typeof setTimeout> | null = null;
    private autoRunning = false;
    private hudTick = 0;

    constructor() {
        this.startSampler();
    }

    /** 绑定（或重建后重新绑定）一个 Reall3dViewer 实例 */
    public bind(viewer: Reall3dViewer): void {
        this.viewer = viewer;
        const splat = (viewer as any).splatMesh;
        this.splat = splat;
        this.session = splat?.events ? getTransitionSession(splat.events) : null;
        // 多监听：每次小场景展示完成（过渡收尾）都会触发，用于 waitSettled
        splat?.events?.on(
            OnSmallSceneShowDone,
            () => {
                this.settledSeq = this.seq;
                this.log(`OnSmallSceneShowDone：seq=${this.seq} 过渡收尾完成`, 'ok');
            },
            true,
        );
    }

    public log(msg: string, cls: '' | 'ok' | 'warn' = ''): void {
        const box = document.getElementById('log');
        if (!box) return;
        const div = document.createElement('div');
        if (cls) div.className = cls;
        const time = new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(Date.now() % 1000).padStart(3, '0');
        div.textContent = `[${time}] ${msg}`;
        box.appendChild(div);
        while (box.children.length > 60) box.removeChild(box.firstChild);
        box.scrollTop = box.scrollHeight;
    }

    /** 加载指定模型；返回本次加载的 seq */
    public async load(id: ModelId): Promise<number> {
        const def = MODELS[id];
        this.seq += 1;
        const seq = this.seq;
        this.currentId = id;
        this.settledSeq = -1;
        this.activity[seq] = false;
        this.raceInfo = null;
        this.log(`▶ addModel(${id}) seq=${seq} url=${def.url} watermark=${def.watermark}`);
        await this.viewer.addModel(def.url);
        this.log(`addModel(${id}) 调用已返回，加载/过渡在后台继续（观察曲线重启）`);
        return seq;
    }

    public waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
        const start = performance.now();
        return new Promise((resolve, reject) => {
            const tick = () => {
                if (pred()) return resolve();
                if (performance.now() - start > timeoutMs) return reject(new Error('waitFor timeout'));
                setTimeout(tick, 40);
            };
            tick();
        });
    }

    /** 等待某 seq 的加载过渡收尾（OnSmallSceneShowDone） */
    public async waitSettled(seq: number, timeoutMs = 25000): Promise<void> {
        await this.waitFor(() => this.settledSeq >= seq, timeoutMs);
        this.log(`seq=${seq} 已稳定（radii 归零、模式收敛）`, 'ok');
    }

    /** A 过渡进行中立即切换 B —— 复现 A2 竞态 */
    public async raceSwitch(): Promise<{ seqA: number; seqB: number; aGen: number | null; aVr: number | null; aLr: number | null }> {
        const seqA = await this.load('A');
        try {
            await this.waitFor(() => (this.last?.vr ?? 0) > 0.03, 4000);
        } catch {
            /* 即使没采到也继续，保证竞态可复现 */
        }
        const before = this.getState();
        this.raceInfo = { seqA, aGen: before.generation, aVr: before.visibleRadius, aLr: before.lightRadius };
        this.log(
            `⚡ 竞态切换 B：A 尚未结束 vr=${fmt(before.visibleRadius)} lr=${fmt(before.lightRadius)} gen=${before.generation}`,
            'warn',
        );
        const seqB = await this.load('B');
        return { seqA, seqB, aGen: before.generation, aVr: before.visibleRadius, aLr: before.lightRadius };
    }

    /** 演示 viewer.options() / splatMesh.options() 写入落到当前模型 */
    public applyOptions(patch: { qualityLevel?: number; sortType?: number; pointcloudMode?: boolean; disableTransitionEffectOnLoad?: boolean }): void {
        this.viewer.options(patch);
        this.splat?.options?.(patch);
        this.log(`options 写入：${JSON.stringify(patch)}`, 'ok');
    }

    /** dispose 当前 viewer 并在同一容器重建新实例（对应 A5） */
    public async recreate(): Promise<LabState> {
        this.stopAuto();
        this.log('调用 viewer.dispose() ...', 'warn');
        try {
            this.viewer?.dispose?.();
        } catch (e) {
            this.log('dispose 异常：' + (e as Error).message, 'warn');
        }
        document.querySelector('#gsviewer')?.querySelectorAll('canvas').forEach(c => c.remove());
        const v = new Reall3dViewer({
            root: '#gsviewer',
            renderer: createSampleRenderer(),
            autoRotate: false,
            debugMode: false,
            shDegree: 3,
            qualityLevel: 5,
            background: '#05070d',
        });
        this.bind(v);
        this.seq = 0;
        this.currentId = null;
        this.settledSeq = -1;
        this.trace.length = 0;
        this.activity = {};
        this.log('已在同一容器创建新 Reall3dViewer（新事件总线/新 SplatMesh/新 worker）', 'ok');
        return this.getState();
    }

    public toggleAuto(): void {
        if (this.autoRunning) {
            this.stopAuto();
            return;
        }
        this.autoRunning = true;
        const btn = document.getElementById('btnAuto');
        if (btn) btn.textContent = '停止自动交替';
        let toggle = false;
        const step = async () => {
            if (!this.autoRunning) return;
            const id: ModelId = toggle ? 'B' : 'A';
            toggle = !toggle;
            try {
                const seq = await this.load(id);
                await this.waitSettled(seq, 25000);
            } catch (e) {
                this.log('自动交替步骤异常：' + (e as Error).message, 'warn');
            }
            if (this.autoRunning) this.autoTimer = setTimeout(step, 1000);
        };
        void step();
    }

    private stopAuto(): void {
        this.autoRunning = false;
        if (this.autoTimer) clearTimeout(this.autoTimer);
        this.autoTimer = null;
        const btn = document.getElementById('btnAuto');
        if (btn) btn.textContent = '自动交替 A ⇄ B';
    }

    public getState(): LabState {
        const sm = this.splat;
        const u = sm?.material?.uniforms;
        const viewerOpts = this.viewer ? (this.viewer as any).events?.fire?.(GetOptions) : null;
        let watermark = '';
        try {
            watermark = (this.viewer as any)?.events?.fire?.(GetCachedWaterMark) ?? '';
        } catch {
            watermark = '';
        }
        return {
            ready: !!u,
            currentModel: this.currentId,
            seq: this.seq,
            generation: this.session?.currentGeneration ?? null,
            visibleRadius: num(u?.[VarCurrentVisibleRadius]?.value),
            lightRadius: num(u?.[VarCurrentLightRadius]?.value),
            pointMode: u?.[VarPointMode] ? !!u[VarPointMode].value : null,
            showWaterMark: u?.[VarShowWaterMark] ? !!u[VarShowWaterMark].value : null,
            shDegree: num(u?.[VarShDegree]?.value),
            minPixelDiameter: num(u?.[VarMinPixelDiameter]?.value),
            qualityLevel: viewerOpts?.qualityLevel ?? sm?.opts?.qualityLevel ?? null,
            sortType: viewerOpts?.sortType ?? sm?.opts?.sortType ?? null,
            disableTransitionEffectOnLoad: viewerOpts?.disableTransitionEffectOnLoad ?? sm?.opts?.disableTransitionEffectOnLoad ?? null,
            watermark,
            canvasCount: document.querySelectorAll('canvas.gsviewer-canvas').length,
            traceLen: this.trace.length,
            settledSeq: this.settledSeq,
        };
    }

    /**
     * 采样 WebGL 画布中心区域的颜色分布，用于页面级“画面确实是新模型”的像素验收
     * （样例使用 preserveDrawingBuffer:true 的 renderer，可随时 drawImage 读取）。
     * warm=暖橙像素数（模型 A 主色），cool=冷蓝像素数（模型 B 主色）。
     */
    public samplePixels(): { warm: number; cool: number; nonBg: number; avgR: number; avgG: number; avgB: number } {
        const canvas = document.querySelector('canvas.gsviewer-canvas') as HTMLCanvasElement | null;
        if (!canvas) return { warm: 0, cool: 0, nonBg: 0, avgR: 0, avgG: 0, avgB: 0 };
        const c = document.createElement('canvas');
        c.width = 96;
        c.height = 54;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) return { warm: 0, cool: 0, nonBg: 0, avgR: 0, avgG: 0, avgB: 0 };
        ctx.drawImage(canvas, 0, 0, c.width, c.height);
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let warm = 0;
        let cool = 0;
        let nonBg = 0;
        let rs = 0;
        let gs = 0;
        let bs = 0;
        for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            if (r < 28 && g < 34 && b < 48) continue; // 近黑背景 #05070d
            nonBg++;
            rs += r;
            gs += g;
            bs += b;
            if (r > b + 25 && r > 90) warm++;
            if (b > r + 18 && b > 90) cool++;
        }
        return {
            warm,
            cool,
            nonBg,
            avgR: Math.round(rs / (nonBg || 1)),
            avgG: Math.round(gs / (nonBg || 1)),
            avgB: Math.round(bs / (nonBg || 1)),
        };
    }

    /** 启动逐帧采样 + HUD/曲线绘制 */
    private startSampler(): void {
        const tick = () => {
            requestAnimationFrame(tick);
            const u = this.splat?.material?.uniforms;
            if (u) {
                const s: TraceSample = {
                    t: performance.now(),
                    seq: this.seq,
                    gen: this.session?.currentGeneration ?? -1,
                    vr: num(u[VarCurrentVisibleRadius]?.value) ?? 0,
                    lr: num(u[VarCurrentLightRadius]?.value) ?? 0,
                    pm: u[VarPointMode]?.value ? 1 : 0,
                    sh: num(u[VarShDegree]?.value) ?? 0,
                };
                this.trace.push(s);
                if (this.trace.length > 1500) this.trace.shift();
                if ((s.vr > 0.02 || s.lr > 0.01) && !this.activity[this.seq]) this.activity[this.seq] = true;
                this.last = s;
            }
            this.hudTick++;
            if (this.hudTick % 6 === 0) {
                updateHud(this);
                drawTrace(this);
            }
        };
        requestAnimationFrame(tick);
    }
}

function num(v: any): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function fmt(v: number | null | undefined): string {
    return v == null ? '-' : v.toFixed(4);
}

function updateHud(lab: SwitchLab): void {
    const s = lab.getState();
    const set = (id: string, text: string) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };
    set('badgeModel', s.currentModel ? `${s.currentModel} · ${MODELS[s.currentModel].label}` : '—');
    set('badgeGen', String(s.generation ?? 0));
    set('hudSeq', `#${s.seq} / gen=${s.generation ?? '-'}`);
    set('hudWm', s.watermark ? `“${s.watermark}”` : '（空）');
    set('hudPm', s.pointMode == null ? '-' : s.pointMode ? 'true（点云）' : 'false（正常）');
    set('hudSh', String(s.shDegree ?? '-'));
    set('hudQst', `Q${s.qualityLevel ?? '-'} / T${s.sortType ?? '-'}`);
    set('hudDis', s.disableTransitionEffectOnLoad ? 'true' : 'false');
    set('hudVr', fmt(s.visibleRadius));
    set('hudLr', fmt(s.lightRadius));
    const vrMax = 3;
    const lrMax = 3;
    const barVr = document.querySelector('#barVr > i') as HTMLElement | null;
    const barLr = document.querySelector('#barLr > i') as HTMLElement | null;
    if (barVr) barVr.style.width = `${Math.min(100, ((s.visibleRadius ?? 0) / vrMax) * 100)}%`;
    if (barLr) barLr.style.width = `${Math.min(100, ((s.lightRadius ?? 0) / lrMax) * 100)}%`;
}

/** 绘制半径曲线 + 切换边界 */
function drawTrace(lab: SwitchLab): void {
    const canvas = document.getElementById('traceCanvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const data = lab.trace.slice(-420);
    if (data.length < 2) return;
    const maxV = Math.max(0.5, ...data.map(d => Math.max(d.vr, d.lr)));
    const x = (i: number) => (i / (data.length - 1)) * W;
    const y = (v: number) => H - 6 - (v / maxV) * (H - 12);

    // 切换边界（seq 变化处）
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([3, 3]);
    for (let i = 1; i < data.length; i++) {
        if (data[i].seq !== data[i - 1].seq) {
            ctx.beginPath();
            ctx.moveTo(x(i), 0);
            ctx.lineTo(x(i), H);
            ctx.stroke();
        }
    }
    ctx.setLineDash([]);

    const drawLine = (key: 'vr' | 'lr', color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        data.forEach((d, i) => {
            const px = x(i);
            const py = y(d[key]);
            i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
        });
        ctx.stroke();
    };
    drawLine('vr', '#22d3ee');
    drawLine('lr', '#f472b6');
}

// ---- 启动 ----
installGlyphStub();

// 样例专用 renderer：保留绘图缓冲，便于自动化/控制台随时对画布做像素级取色验收
function createSampleRenderer(): WebGLRenderer {
    const renderer = new WebGLRenderer({
        antialias: false,
        stencil: false,
        premultipliedAlpha: false,
        precision: 'highp',
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
    });
    // 传入自定义 renderer 时 Reall3dViewer 不会再 setSize，这里按容器尺寸初始化
    const root = document.querySelector('#gsviewer') as HTMLElement | null;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1));
    renderer.setSize(root?.clientWidth || window.innerWidth, root?.clientHeight || window.innerHeight);
    return renderer;
}

const viewer = new Reall3dViewer({
    root: '#gsviewer',
    renderer: createSampleRenderer(),
    autoRotate: false,
    debugMode: false,
    shDegree: 3,
    qualityLevel: 5,
    background: '#05070d',
});

const lab = new SwitchLab();
lab.bind(viewer);
(window as any).__switchLab = lab;
lab.log('样例已启动：默认将手动点击按钮或调用 window.__switchLab.load("A")');

const on = (id: string, fn: () => void | Promise<void>) => {
    document.getElementById(id)?.addEventListener('click', () => {
        Promise.resolve(fn()).catch(e => lab.log('操作失败：' + (e as Error).message, 'warn'));
    });
};
on('btnA', async () => {
    const seq = await lab.load('A');
    await lab.waitSettled(seq).catch(() => undefined);
});
on('btnB', async () => {
    const seq = await lab.load('B');
    await lab.waitSettled(seq).catch(() => undefined);
});
on('btnAuto', () => lab.toggleAuto());
on('btnRace', async () => {
    await lab.raceSwitch();
    const seqB = lab.seq;
    await lab.waitSettled(seqB).catch(() => undefined);
});
on('btnRecreate', async () => {
    await lab.recreate();
    const seq = await lab.load('A');
    await lab.waitSettled(seq).catch(() => undefined);
});
on('btnClearLog', () => {
    const box = document.getElementById('log');
    if (box) box.innerHTML = '';
});
on('btnApplyOpts', () => {
    const q = Number((document.getElementById('qSelect') as HTMLSelectElement).value);
    const st = Number((document.getElementById('stSelect') as HTMLSelectElement).value);
    const pm = (document.getElementById('pmCheck') as HTMLInputElement).checked;
    const dis = (document.getElementById('disableCheck') as HTMLInputElement).checked;
    lab.applyOptions({ qualityLevel: q, sortType: st, pointcloudMode: pm, disableTransitionEffectOnLoad: dis });
});

// 便于无头测试与控制台：自动加载 A（可通过 ?manual=1 关闭）
if (!new URLSearchParams(location.search).get('manual')) {
    lab.load('A')
        .then(seq => lab.waitSettled(seq))
        .then(() => lab.log('A 首轮加载过渡完成，可点击 B 观察重新过渡', 'ok'))
        .catch(e => lab.log('自动加载 A 失败：' + (e as Error).message, 'warn'));
}
