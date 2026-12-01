// Verification for the cloud-smudge fixes. Driven through window.__ink with
// advance() only — no real mouse. Run with: node verify/smudge-check.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:5199';
const URL = `${BASE}/?debug=1`;

// Everything in this object is serialized into the page as window.api.
const api = {
  state() {
    const { air, flight } = window.__ink;
    const dirty = air.layers.map((L) => {
      const a = L.ctx.getImageData(0, 0, L.c.width, L.c.height).data;
      const b = L.clean.getContext('2d').getImageData(0, 0, L.clean.width, L.clean.height).data;
      let diff = 0;
      for (let i = 0; i < a.length; i += 4 * 37) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) diff++;
      }
      return diff;
    });
    return {
      pos: flight.pos.toArray().map((v) => +v.toFixed(1)),
      y: +flight.pos.y.toFixed(1), pitch: +flight.pitch.toFixed(2), speed: +flight.speed.toFixed(1),
      smudges: air.smudges,
      queue: air.queue.length,
      queued: air.layers.map((L) => L.queued),
      dirty,
    };
  },
  cloudDistances() {
    const { air, flight } = window.__ink;
    const out = [];
    for (let i = 0; i < air.layers.length; i += 2) {
      let best = 1e9;
      for (let k = 0; k < 2; k++) {
        const L = air.layers[i + k];
        const dx = flight.pos.x - L.cx, dy = flight.pos.y - L.cy, dz = flight.pos.z - L.cz;
        const u = (dx * L.rx + dz * L.rz) / L.w + 0.5, v = dy / L.h + 0.5;
        if (u > 0.02 && u < 0.98 && v > 0.02 && v < 0.98) {
          best = Math.min(best, Math.abs(dx * L.nx + dz * L.nz));
        }
      }
      out.push(+best.toFixed(2));
    }
    return out;
  },
  // bank/pitch keys aiming the plane at a world point; wide deadband so the
  // slow turn rate cannot overshoot into a fishtail
  steer(tx, ty, tz) {
    const { flight } = window.__ink;
    const dx = tx - flight.pos.x, dz = tz - flight.pos.z;
    let err = Math.atan2(-dx, -dz) - flight.yaw;
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    const keys = [];
    if (err > 0.22) keys.push('KeyA');
    if (err < -0.22) keys.push('KeyD');
    // input convention: KeyS pulls inP positive -> nose up, KeyW dives
    if (flight.pos.y < ty - 18 || flight.pitch < -0.12) keys.push('KeyS');
    if (flight.pitch > 0.3 || flight.pos.y > ty + 30) keys.push('KeyW');
    return keys;
  },
  advance(sec, keys) { return window.__ink.advance(sec, keys || []); },
  pause() { window.__ink.controls.pause('test'); window.__ink.timer.reset(); },
  resume() { window.__ink.controls.resume(); },
  pressR() { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' })); },
  drainFrames(n) {
    const { air } = window.__ink;
    let peak = 0;
    for (let f = 0; f < n; f++) {
      const q0 = air.queue.length;
      window.__ink.advance(1 / 60, []);
      peak = Math.max(peak, q0 - air.queue.length);
    }
    return { peak, left: air.queue.length };
  },
  starveTest() {
    const { air } = window.__ink;
    air.layers.forEach((L) => air.enqueue(L));
    const before = air.queue.length;
    let frames = 0;
    while (air.queue.length && frames < 60) { air.flushUploads(); frames++; }
    return { before, frames, left: air.queue.length };
  },
  // deterministic crossing: place the glider just short of the cloud, level,
  // pointed through its centre, then let the real flight model fly through
  crossCloud(cloudIdx, seconds = 6) {
    const { air, flight } = window.__ink;
    const L = air.layers[cloudIdx * 2];
    const back = 60;
    flight.pos.set(L.cx - L.rx * back, L.cy, L.cz - L.rz * back);
    // fwd = (-sin yaw, -cos yaw): to travel along (rx, rz), aim yaw at its negation
    flight.yaw = Math.atan2(-L.rx, -L.rz);
    flight.pitch = 0; flight.roll = 0; flight.speed = 20; flight._dir();
    const entered0 = air.smudges;
    window.__ink.advance(seconds, []);
    const d = this.cloudDistances()[cloudIdx];
    return { smudges: air.smudges - entered0, distNow: d };
  },
  // genuine paused/live frames with an explicit timestep, independent of rAF
  // wall-clock timing: dt 0 while controls.paused is exactly what the game
  // feeds frame() on a held frame
  realFrames(seconds) {
    const step = 1 / 60;
    for (let t = 0; t < seconds; t += step) window.__ink.frameAt(window.__ink.controls.paused ? 0 : step);
  },
  // fresh rendered frame -> luminance stats straight from the GL canvas.
  // frameAt(0) re-renders without advancing the simulation, so a screenshot
  // never sneaks a live (smearing) frame into a paused sequence.
  lumShot() {
    window.__ink.frameAt(0);
    const c = document.getElementById('view');
    const tmp = document.createElement('canvas');
    tmp.width = c.width; tmp.height = c.height;
    tmp.getContext('2d').drawImage(c, 0, 0);
    const d = tmp.getContext('2d').getImageData(0, 0, tmp.width, tmp.height).data;
    let sum = 0, n = 0, white = 0;
    for (let i = 0; i < d.length; i += 4 * 97) {
      const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
      sum += l; n++;
      if (l > 248) white++;
    }
    return { mean: sum / n, whiteFrac: white / n };
  },
};

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=d3d11'],          // real Intel GPU, stable in headless here
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__ink && window.__ink.air, { timeout: 30000 });
await page.evaluate((src) => {
  window.api = {};
  for (const [name, body] of Object.entries(src)) window.api[name] = eval(`(${body})`);
}, Object.fromEntries(Object.entries(api).map(([k, fn]) => [k, 'function ' + fn.toString()])));
await page.waitForTimeout(1500);
const ev = (fn, ...args) => page.evaluate(([f, a]) => window.api[f](...a), [fn, args]);

// ---- 0. boot: pristine sheets, empty queue --------------------------------
let st = await ev('state');
check('boot: upload queue empty', st.queue === 0, `queue=${st.queue}`);
check('boot: every cloud canvas pristine', st.dirty.every((d) => d === 0), `max=${Math.max(0, ...st.dirty)}`);

// ---- 1. fly through two ADJACENT clouds (indices 0 and 8) -----------------
const c0 = await ev('crossCloud', 0);
st = await ev('state');
const d0 = st.dirty[0] + st.dirty[1];
check('crossing cloud 0 creates smudge marks', c0.smudges > 0, JSON.stringify(c0));
check('cloud 0 sheet pixels differ from pristine', d0 > 0, `diff=${d0}`);

const c8 = await ev('crossCloud', 8);
st = await ev('state');
const d8 = st.dirty[16] + st.dirty[17];
check('crossing cloud 8 creates smudge marks', c8.smudges > 0, JSON.stringify(c8));
check('cloud 8 sheet pixels differ from pristine (multi-cloud reliable)', d8 > 0, `diff=${d8}`);
check('cloud 0 keeps its marks after flying into cloud 8', st.dirty[0] + st.dirty[1] > 0);

// ---- 1b. real steered flight also reaches a cloud (no teleport cheating) --
// begin a short glide away from the cloud, at its altitude: the rest is real
// key-steered flight through the actual flight model. A glider cannot climb
// 80 units on pitch alone, so the start altitude matches the sheet's.
await ev('pressR');
await page.evaluate(() => window.__ink.advance(2, []));      // let reset uploads drain
const wp = await page.evaluate(() => {
  const { air, flight } = window.__ink;
  const L = air.layers[0];
  const back = 150;
  flight.pos.set(L.cx - L.rx * back, L.cy, L.cz - L.rz * back);
  flight.yaw = Math.atan2(-L.rx, -L.rz);
  flight.pitch = 0; flight.roll = 0; flight.speed = 20; flight._dir();
  return [L.cx, L.cy, L.cz];
});
let reached = false, minD = 1e9, peakQ = 0, alive = true;
for (let t = 0; t < 40; t++) {
  const keys = await page.evaluate((p) => window.api.steer(...p), wp);
  await page.evaluate(([sec, k]) => window.api.advance(sec, k), [0.5, keys]);
  const dists = await ev('cloudDistances');
  minD = Math.min(minD, dists[0]);
  if (dists[0] < 6) reached = true;
  const s = await ev('state');
  peakQ = Math.max(peakQ, s.queue);
  if (s.y < 1.5) { alive = false; break; }
}
check('steered flight stays airborne', alive);
check('steered flight reaches cloud 0', reached, `closest=${minD}`);
st = await ev('state');
check('steered crossing leaves graphite', st.dirty[0] + st.dirty[1] > 0, `diff=${st.dirty[0] + st.dirty[1]}`);
check('in-flight queue stays bounded (no same-frame burst)', peakQ <= 18, `peak=${peakQ}`);

// ---- 2. queue drains and never starves under the 3/frame budget -----------
await page.evaluate(() => window.__ink.advance(1, []));
st = await ev('state');
check('queue drains after flight', st.queue === 0 && st.queued.every((q) => !q), `queue=${st.queue}`);
const starve = await ev('starveTest');
check('all 18 layers reach an upload (no starvation)', starve.left === 0 && starve.before === 18, JSON.stringify(starve));
check('full queue needs multiple budgeted frames (3 per frame)', starve.frames >= 6, `frames=${starve.frames}`);

// ---- 3. R resets canvases and queues a budgeted refresh -------------------
const r0 = await page.evaluate(() => {
  window.api.pressR();
  const s = window.api.state();
  return { canvasClean: s.dirty.every((d) => d === 0), queuedAll: s.queued.every(Boolean), qlen: s.queue };
});
check('R: every canvas restored to pristine', r0.canvasClean);
check('R: all 18 layers queued for refresh', r0.queuedAll && r0.qlen === 18, JSON.stringify(r0));
const drain = await ev('drainFrames', 12);
check('R: no frame uploads more than the budget', drain.peak <= 3, `peak=${drain.peak}`);
check('R: refresh fully drains within a few frames', drain.left === 0, `left=${drain.left}`);
st = await ev('state');
check('R: canvases stay clean after draining', st.dirty.every((d) => d === 0));

// ---- 4. pending upload already queued survives reset, once ----------------
const preserve = await page.evaluate(() => {
  const { air } = window.__ink;
  air.enqueue(air.layers[3]);
  air.reset();
  return {
    kept: air.layers[3].queued && air.queue.includes(air.layers[3]),
    noDupes: air.queue.filter((L) => L === air.layers[3]).length === 1,
    qlen: air.queue.length,
  };
});
check('reset preserves pending refresh, no duplicate', preserve.kept && preserve.noDupes && preserve.qlen === 18, JSON.stringify(preserve));
await page.evaluate(() => window.__ink.advance(2, []));

// ---- 5. pause / resume: held frame, no jump or white flash ----------------
const cross = await ev('crossCloud', 0);        // fresh smudges to look at
// let all pre-pause activity settle, then enter pause BEFORE taking the
// baseline so no live frame can land between baseline and the held frames
await ev('pause');
const pauseFlag = await page.evaluate(() => window.__ink.controls.paused);
const pre = await ev('state');
const lumPre = await ev('lumShot');
await ev('realFrames', 1);                          // a real paused second: dt must be 0
const lumPaused = await ev('lumShot');
const paused = await ev('state');
const flagAfter = await page.evaluate(() => window.__ink.controls.paused);
await ev('resume');
await ev('realFrames', 0.5);
const lumResume = await ev('lumShot');
const resumed = await ev('state');
console.log('luminance', JSON.stringify({ lumPre, lumPaused, lumResume }), 'cross', JSON.stringify(cross));
console.log('pause flags', pauseFlag, flagAfter, 'smudges', pre.smudges, '->', paused.smudges);

check('pause: smudge state frozen while paused',
  paused.smudges === pre.smudges && paused.queue === pre.queue,
  `smudges ${pre.smudges}->${paused.smudges}, queue ${pre.queue}->${paused.queue}`);
check('pause: frame visually holds',
  Math.abs(lumPaused.mean - lumPre.mean) < 6,
  `${lumPre.mean.toFixed(1)} -> ${lumPaused.mean.toFixed(1)}`);
check('resume: no full-frame white flash',
  lumResume.whiteFrac < 0.25 && Math.abs(lumResume.mean - lumPaused.mean) < 30,
  `mean ${lumPaused.mean.toFixed(1)} -> ${lumResume.mean.toFixed(1)}, white ${lumResume.whiteFrac.toFixed(3)}`);
check('resume: existing smudges survive (no state jump)',
  resumed.smudges === paused.smudges || resumed.dirty.some((d) => d > 0),
  `smudges ${paused.smudges} -> ${resumed.smudges}`);

// ---- errors ----------------------------------------------------------------
const errs = logs.filter((l) => l.includes('pageerror') || l.includes('Device Lost') || l.startsWith('[error]'));
check('no page/device errors', errs.length === 0, errs.join(' | ').slice(0, 240));
console.log(logs.find((l) => l.includes('[gpu]')) || 'no gpu log');

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
