// ==============================================
// 生成“连续切换模型”本地样例所需的两个微型 .splat 模型与 meta.json
// 用法：node scripts/gen-sample-models.mjs
// 产物：public/sample-models/model-a.splat|model-a.meta.json
//       public/sample-models/model-b.splat|model-b.meta.json
//
// .splat 单条记录 32 字节（与 src/reall3d/modeldata/wasm/open.cpp 的 s() 解析约定一致）：
//   0..11  x,y,z float32（世界坐标）
//   12..23 sx,sy,sz float32（高斯轴尺度）
//   24..27 r,g,b,a uint8
//   28..31 rw,rx,ry,rz uint8（四元数分量编码：q*128+128；单位四元数=255,128,128,128）
// 脚本零依赖、确定性（固定种子），可重复运行。
// ==============================================
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'public/sample-models');
mkdirSync(outDir, { recursive: true });

/** 确定性伪随机数（mulberry32） */
function rng(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function writeRecord(buf, i, x, y, z, sx, sy, sz, r, g, b, a = 255) {
    const o = i * 32;
    buf.writeFloatLE(x, o + 0);
    buf.writeFloatLE(y, o + 4);
    buf.writeFloatLE(z, o + 8);
    buf.writeFloatLE(sx, o + 12);
    buf.writeFloatLE(sy, o + 16);
    buf.writeFloatLE(sz, o + 20);
    buf[o + 24] = r;
    buf[o + 25] = g;
    buf[o + 26] = b;
    buf[o + 27] = a;
    // 单位旋转
    buf[o + 28] = 255; // rw = (1*128+128)
    buf[o + 29] = 128; // rx = 0
    buf[o + 30] = 128; // ry = 0
    buf[o + 31] = 128; // rz = 0
}

/** 模型 A：暖色调“球体”（球壳 + 内部散射），360 点 */
function buildModelA() {
    const rand = rng(20261202);
    const count = 360;
    const buf = Buffer.alloc(count * 32);
    for (let i = 0; i < count; i++) {
        const shell = i < 260;
        // 均匀球面方向
        const u = rand() * 2 - 1;
        const theta = rand() * Math.PI * 2;
        const s = Math.sqrt(1 - u * u);
        const radius = shell ? 1.55 + (rand() - 0.5) * 0.18 : 0.25 + rand() * 1.1;
        const x = s * Math.cos(theta) * radius;
        const y = u * radius * 0.9;
        const z = s * Math.sin(theta) * radius;
        const scale = 0.05 + rand() * 0.09;
        // 暖橙 -> 红 -> 金黄 渐变
        const t = rand();
        const r = Math.min(255, 220 + Math.floor(t * 35));
        const g = Math.floor(70 + t * 130);
        const b = Math.floor(20 + rand() * 60);
        writeRecord(buf, i, x, y, z, scale, scale * (0.8 + rand() * 0.4), scale, r, g, b);
    }
    return buf;
}

/** 模型 B：冷色调“立方体网格”（六面点阵 + 棱边加密），320 点 */
function buildModelB() {
    const rand = rng(778899);
    const half = 1.35;
    const perFace = 42; // 每面 6x7 网格近似
    const edgeCount = 68;
    const count = 6 * perFace + edgeCount; // 320
    const buf = Buffer.alloc(count * 32);
    let i = 0;
    const palette = [
        [80, 200, 255], // 青
        [60, 120, 255], // 蓝
        [180, 240, 255], // 浅蓝白
        [120, 90, 255], // 蓝紫
    ];
    const put = (x, y, z) => {
        const scale = 0.05 + rand() * 0.08;
        const [r, g, b] = palette[Math.floor(rand() * palette.length)];
        writeRecord(buf, i++, x, y, z, scale, scale * (0.8 + rand() * 0.4), scale, r, g, b);
    };
    // 六个面的网格点（带轻微抖动）
    const n = 6;
    for (let face = 0; face < 6; face++) {
        for (let k = 0; k < perFace; k++) {
            const a = ((k % n) / (n - 1)) * 2 * half - half + (rand() - 0.5) * 0.05;
            const c = (Math.floor(k / n) / (Math.ceil(perFace / n) - 1)) * 2 * half - half + (rand() - 0.5) * 0.05;
            const jitter = (rand() - 0.5) * 0.05;
            if (face === 0) put(half + jitter, a, c); // +X
            else if (face === 1) put(-half + jitter, a, c); // -X
            else if (face === 2) put(a, half + jitter, c); // +Y
            else if (face === 3) put(a, -half + jitter, c); // -Y
            else if (face === 4) put(a, c, half + jitter); // +Z
            else put(a, c, -half + jitter); // -Z
        }
    }
    // 12 条棱上的加密点
    const edges = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) edges.push([sx * half, sy * half, 0]); // 占位，下面直接枚举
    void edges;
    const edgeDefs = [];
    for (const a of [-1, 1]) for (const b of [-1, 1]) {
        edgeDefs.push({ fixed: [a * half, b * half], axis: 'z' });
        edgeDefs.push({ fixed: [a * half, b * half], axis: 'y' });
        edgeDefs.push({ fixed: [a * half, b * half], axis: 'x' });
    }
    const perEdge = Math.floor(edgeCount / edgeDefs.length); // 5
    for (const def of edgeDefs) {
        for (let k = 0; k < perEdge; k++) {
            const t = (k / (perEdge - 1)) * 2 * half - half;
            const j = (rand() - 0.5) * 0.04;
            if (def.axis === 'z') put(def.fixed[0] + j, def.fixed[1] + j, t);
            else if (def.axis === 'y') put(def.fixed[0] + j, t, def.fixed[1] + j);
            else put(t, def.fixed[0] + j, def.fixed[1] + j);
        }
    }
    // 若点数不足 count（整除误差），用中心附近点补齐
    while (i < count) put((rand() - 0.5) * 0.4, (rand() - 0.5) * 0.4, (rand() - 0.5) * 0.4);
    return buf;
}

const metaA = {
    name: 'Aurora-Sphere-A',
    watermark: 'MODEL-A',
    showWatermark: true,
    qualityLevel: 5,
    sortType: 1,
    // 故意不设置 disableTransitionEffectOnLoad：用于观察每次切换都重新播放加载过渡
    _sample: 'local switch-models fixture A (warm sphere)',
};
const metaB = {
    name: 'Frost-Cube-B',
    watermark: 'MODEL-B',
    showWatermark: true,
    qualityLevel: 5,
    sortType: 1,
    _sample: 'local switch-models fixture B (cool cube)',
};

writeFileSync(resolve(outDir, 'model-a.splat'), buildModelA());
writeFileSync(resolve(outDir, 'model-b.splat'), buildModelB());
writeFileSync(resolve(outDir, 'model-a.meta.json'), JSON.stringify(metaA, null, 2));
writeFileSync(resolve(outDir, 'model-b.meta.json'), JSON.stringify(metaB, null, 2));

console.log('sample models written to', outDir);
console.log('  model-a.splat', 360 * 32, 'bytes (360 splats) + model-a.meta.json');
console.log('  model-b.splat', 320 * 32, 'bytes (320 splats) + model-b.meta.json');
