import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SUN_DIR, BODIES, KEYFRAMES, DISTANCES_KM, ACCENTS } from './config.js';
import * as S from './shaders.js';

const { gsap, ScrollTrigger, Lenis } = window;
gsap.registerPlugin(ScrollTrigger);

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const isTouch = matchMedia('(pointer: coarse)').matches;
const lowPower = isTouch || navigator.hardwareConcurrency <= 4;
const N = KEYFRAMES.length;
const v3 = (a) => new THREE.Vector3(...a);
const SUN = v3(SUN_DIR).normalize();

/* ---------------- renderer / scene ---------------- */
const canvas = document.getElementById('webgl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
let dpr = Math.min(devicePixelRatio, lowPower ? 1.25 : 1.5);
renderer.setPixelRatio(dpr);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 4000);
scene.add(camera);
const clockStart = performance.now();
const uTime = { value: 0 };

scene.add(new THREE.AmbientLight(0xffffff, 0.12));
const sunLight = new THREE.DirectionalLight(0xfff1e0, 3.2);
sunLight.position.copy(SUN).multiplyScalar(100);
scene.add(sunLight);

/* ---------------- sky: nebula + stars (follow the camera = at infinity) ---------------- */
const sky = new THREE.Group();
scene.add(sky);
sky.add(new THREE.Mesh(
  new THREE.SphereGeometry(1400, 48, 32),
  new THREE.ShaderMaterial({ vertexShader: S.skyVert, fragmentShader: S.skyFrag, uniforms: { uTime }, side: THREE.BackSide, depthWrite: false })
));
{
  const count = lowPower ? 5000 : 9000;
  const pos = new Float32Array(count * 3), col = new Float32Array(count * 3), size = new Float32Array(count), phase = new Float32Array(count);
  const bandN = new THREE.Vector3(0.3, 1, 0.25).normalize();
  const tmp = new THREE.Vector3(), c = new THREE.Color();
  const palette = [0xffffff, 0xcfe0ff, 0x9fc0ff, 0xfff0d8, 0xffd2a8];
  for (let i = 0; i < count; i++) {
    tmp.randomDirection();
    if (i % 2 === 0) { // half the stars hug the galactic band
      tmp.addScaledVector(bandN, -tmp.dot(bandN) * (0.75 + Math.random() * 0.25)).normalize();
    }
    tmp.multiplyScalar(900 + Math.random() * 300).toArray(pos, i * 3);
    c.set(palette[(Math.random() * palette.length) | 0]);
    const bright = Math.random() < 0.02 ? 2.6 : 0.6 + Math.random() * 0.9;
    c.multiplyScalar(bright).toArray(col, i * 3);
    size[i] = bright > 2 ? 3.4 + Math.random() * 2.5 : 1 + Math.random() * 1.8;
    phase[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  const stars = new THREE.Points(g, new THREE.ShaderMaterial({
    vertexShader: S.starVert, fragmentShader: S.starFrag,
    uniforms: { uTime, uPR: { value: dpr } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  stars.frustumCulled = false;
  sky.add(stars);
}

/* ---------------- planets ---------------- */
const planetMat = (frag, extra = {}) => new THREE.ShaderMaterial({
  vertexShader: S.planetVert, fragmentShader: frag,
  uniforms: { uSun: { value: SUN }, uTime, ...extra },
});
function atmosphere(body, color, scale, intensity) {
  const ra = body.r * scale;
  const m = new THREE.Mesh(new THREE.SphereGeometry(ra, 64, 48), new THREE.ShaderMaterial({
    vertexShader: S.atmoVert, fragmentShader: S.atmoFrag,
    uniforms: { uSun: { value: SUN }, uCenter: { value: v3(body.c) }, uColor: { value: new THREE.Color(color) }, uRp: { value: body.r }, uRa: { value: ra }, uIntensity: { value: intensity } },
    side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  m.position.copy(v3(body.c));
  scene.add(m);
}
const spinners = [];
function planet(body, material, { tilt = 0, spin = 0.02, seg = 128 } = {}) {
  const pivot = new THREE.Group();
  pivot.position.copy(v3(body.c));
  pivot.rotation.z = tilt;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(body.r, seg, seg * 0.75), material);
  pivot.add(mesh);
  scene.add(pivot);
  spinners.push([mesh, spin]);
  return { pivot, mesh };
}

const earth = planet(BODIES.earth, planetMat(S.earthFrag), { tilt: 0.41, spin: 0.018 });
{
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(BODIES.earth.r * 1.012, 128, 96), new THREE.ShaderMaterial({
    vertexShader: S.planetVert, fragmentShader: S.cloudFrag, uniforms: { uSun: { value: SUN }, uTime },
    transparent: true, depthWrite: false,
  }));
  earth.pivot.add(clouds);
  spinners.push([clouds, 0.024]);
}
atmosphere(BODIES.earth, 0x4f9dff, 1.14, 1.0);

planet(BODIES.moon, planetMat(S.moonFrag), { tilt: 0.1, spin: 0.01, seg: 96 });
planet(BODIES.mars, planetMat(S.marsFrag), { tilt: 0.44, spin: 0.02, seg: 96 });
atmosphere(BODIES.mars, 0xff8a5c, 1.06, 0.8);

const gas = (c, bands, turb, spot, rim) => planetMat(S.gasFrag, {
  uC1: { value: new THREE.Color(c[0]) }, uC2: { value: new THREE.Color(c[1]) }, uC3: { value: new THREE.Color(c[2]) }, uC4: { value: new THREE.Color(c[3]) },
  uBands: { value: bands }, uTurb: { value: turb }, uSpot: { value: spot }, uRim: { value: new THREE.Color(rim) },
});
planet(BODIES.jupiter, gas([0xd8c3a0, 0x9c6b45, 0xefe3cc, 0x6e4a33], 16, 1.6, 1, 0x6688aa), { tilt: 0.05, spin: 0.03 });
atmosphere(BODIES.jupiter, 0xc9a27a, 1.04, 0.5);

const saturn = planet(BODIES.saturn, gas([0xe6d3a8, 0xc7a86f, 0xf1e6c8, 0xa88a58], 22, 0.6, 0, 0x887755), { tilt: 0, spin: 0.028 });
atmosphere(BODIES.saturn, 0xe8cf9a, 1.04, 0.45);
{
  const b = BODIES.saturn;
  saturn.pivot.rotation.set(b.tilt[0] - Math.PI / 2, b.tilt[1], b.tilt[2]);
  saturn.mesh.rotation.x = Math.PI / 2; // keep bands horizontal relative to the ring plane
  const ring = new THREE.Mesh(new THREE.RingGeometry(b.ringIn, b.ringOut, 256, 1), new THREE.ShaderMaterial({
    vertexShader: S.ringVert, fragmentShader: S.ringFrag,
    uniforms: { uSun: { value: SUN }, uPlanet: { value: v3(b.c) }, uPR: { value: b.r }, uIn: { value: b.ringIn }, uOut: { value: b.ringOut } },
    side: THREE.DoubleSide, transparent: true, depthWrite: false,
  }));
  saturn.pivot.add(ring);
}
// spin Saturn around its own pole (object Y after the X rotation above)
spinners.splice(spinners.findIndex(([m]) => m === saturn.mesh), 1);

/* ---------------- camera path ---------------- */
let posCurve, lookCurve;
function buildCurves() {
  const portrait = innerWidth / innerHeight < 0.85;
  const pos = [], look = [];
  for (const k of KEYFRAMES) {
    if (k.pos) { pos.push(v3(k.pos)); look.push(v3(k.lookAt)); continue; }
    const b = BODIES[k.body], c = v3(b.c), r = b.r ?? b.rs * 3;
    pos.push(c.clone().add(v3(k.off).multiplyScalar(portrait ? 1.5 : 1)));
    look.push(portrait ? c.clone().add(new THREE.Vector3(0, -r * 0.85, 0)) : c.clone().add(v3(k.look)));
  }
  posCurve = new THREE.CatmullRomCurve3(pos, false, 'centripetal');
  lookCurve = new THREE.CatmullRomCurve3(look, false, 'centripetal');
}
buildCurves();

/* ---------------- asteroid belt ---------------- */
const belt = { mesh: null, data: [], dust: null };
{
  const count = lowPower ? 900 : 1800;
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const d = 1 + 0.22 * Math.sin(x * 3.1 + y * 1.7) * Math.cos(z * 2.3 - x) + 0.12 * Math.sin(y * 5.3 + z * 4.1);
    p.setXYZ(i, x * d * 1.25, y * d * 0.85, z * d);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0x7a6d60, roughness: 0.95, metalness: 0.05, flatShading: true, transparent: true, opacity: 0 });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const path = posCurve.getPoints(600);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3(), col = new THREE.Color();
  let i = 0, guard = 0;
  while (i < count && guard++ < count * 20) {
    t.set(-70 + Math.random() * 160, -16 + Math.random() * 32, -175 - Math.random() * 130);
    if (path.some((pp) => pp.distanceToSquared(t) < 36)) continue;
    const sc = 0.12 + Math.pow(Math.random(), 3) * 2.2;
    const axis = new THREE.Vector3().randomDirection();
    const d = { pos: t.clone(), scale: sc, axis, angle: Math.random() * 6.28, speed: (Math.random() - 0.5) * 0.6 };
    belt.data.push(d);
    q.setFromAxisAngle(axis, d.angle);
    mesh.setMatrixAt(i, m.compose(t, q, s.setScalar(sc)));
    mesh.setColorAt(i, col.setHSL(0.07 + Math.random() * 0.04, 0.18 + Math.random() * 0.15, 0.3 + Math.random() * 0.25));
    i++;
  }
  mesh.count = i;
  scene.add(mesh);
  belt.mesh = mesh;

  const dc = lowPower ? 2000 : 4500, dp = new Float32Array(dc * 3);
  for (let j = 0; j < dc; j++) { dp[j * 3] = -80 + Math.random() * 180; dp[j * 3 + 1] = -20 + Math.random() * 40; dp[j * 3 + 2] = -165 - Math.random() * 150; }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  belt.dust = new THREE.Points(dg, new THREE.PointsMaterial({ size: 0.18, color: 0xd9b48a, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
  scene.add(belt.dust);
}

/* ---------------- warp streaks (camera-space) ---------------- */
const streakU = { uTravel: { value: 0 }, uStretch: { value: 0 }, uDepth: { value: 140 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(0xbfd8ff) } };
{
  const n = lowPower ? 350 : 700, pos = new Float32Array(n * 6), tail = new Float32Array(n * 2), seed = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, r = 3 + Math.pow(Math.random(), 0.6) * 26, z = -Math.random() * 140;
    for (let k = 0; k < 2; k++) {
      pos.set([Math.cos(a) * r, Math.sin(a) * r * 0.7, z], (i * 2 + k) * 3);
      tail[i * 2 + k] = k; seed[i * 2 + k] = (i % 7) / 7;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aTail', new THREE.BufferAttribute(tail, 1));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const streaks = new THREE.LineSegments(g, new THREE.ShaderMaterial({
    vertexShader: S.streakVert, fragmentShader: S.streakFrag,
    uniforms: streakU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  streaks.frustumCulled = false;
  streaks.visible = !reduced;
  camera.add(streaks);
}

/* ---------------- post-processing ---------------- */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bh = new ShaderPass(S.BlackHoleShader);
{
  const u = bh.uniforms, b = BODIES.bh;
  u.uCamPos.value = camera.position; u.uInvProj.value = camera.projectionMatrixInverse; u.uCamWorld.value = camera.matrixWorld;
  u.uViewProj.value = new THREE.Matrix4(); u.uBH.value = v3(b.c); u.uS.value = b.rs; u.uSteps.value = lowPower ? 160 : 260;
  u.uTilt.value = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.22, 0, 0.12))).transpose();
}
composer.addPass(bh);
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.85, 0.65, 0.82);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const film = new ShaderPass(S.FilmShader);
composer.addPass(film);

/* ---------------- DOM: split headlines ---------------- */
function split(el) {
  const out = document.createDocumentFragment();
  const addWords = (text, em) => text.split(/(\s+)/).forEach((w) => {
    if (!w) return;
    if (/^\s+$/.test(w)) { out.append(' '); return; }
    const word = document.createElement('span'); word.className = 'w' + (em ? ' is-em' : '');
    [...w].forEach((ch) => { const c = document.createElement('span'); c.className = 'c'; c.textContent = ch; word.append(c); });
    out.append(word);
  });
  el.childNodes.forEach((n) => {
    if (n.nodeType === 3) addWords(n.textContent, false);
    else if (n.tagName === 'BR') out.append(document.createElement('br'));
    else addWords(n.textContent, true);
  });
  el.setAttribute('aria-label', el.textContent.trim().replace(/\s+/g, ' '));
  el.textContent = '';
  el.append(out);
  [...el.children].forEach((c) => c.setAttribute('aria-hidden', 'true'));
}
document.querySelectorAll('[data-split]').forEach(split);

const sections = [...document.querySelectorAll('.chapter')];
const rail = document.querySelector('.rail');
sections.forEach((sec, i) => {
  const b = document.createElement('button');
  b.className = 'rail__item'; b.type = 'button';
  b.innerHTML = `<span class="rail__label">${String(i).padStart(2, '0')} ${sec.dataset.name}</span><span class="rail__bar"></span>`;
  b.setAttribute('aria-label', `Go to ${sec.dataset.name}`);
  // Unified chapter flow: resolve the target index first, then let the jump
  // controller own the camera transition (see `requestChapter` below).
  b.addEventListener('click', () => requestChapter(i));
  rail.append(b);
});
const railItems = [...rail.children];

/* ---------------- smooth scroll ---------------- */
const lenis = new Lenis({ lerp: reduced ? 1 : 0.075, smoothWheel: !reduced, wheelMultiplier: 0.9, touchMultiplier: 1.4 });
lenis.on('scroll', ScrollTrigger.update);
lenis.stop();
// "Return to Earth" is just another chapter jump — same unified flow, with the
// long 4s reverse flight the outro promises (reduced-motion still snaps).
const REVERSE_EASE = (t) => (t < 0.5 ? 8 * t ** 4 : 1 - Math.pow(-2 * t + 2, 4) / 2);
document.querySelector('[data-home]').addEventListener('click', () => requestChapter(0, { duration: 4200, ease: REVERSE_EASE }));
// The brand links to #top; route it through the chapter flow too so it cannot
// bypass the camera/HUD alignment (native anchor jumps would teleport scroll).
document.querySelector('.brand').addEventListener('click', (e) => { e.preventDefault(); requestChapter(0); });

/* ---------------- pointer + cursor ---------------- */
const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
const cursor = document.querySelector('.cursor');
let cx = innerWidth / 2, cy = innerHeight / 2, tx = cx, ty = cy;
addEventListener('pointermove', (e) => {
  pointer.x = e.clientX / innerWidth * 2 - 1; pointer.y = e.clientY / innerHeight * 2 - 1;
  tx = e.clientX; ty = e.clientY;
  cursor.classList.toggle('is-hover', !!e.target.closest('a, button'));
});
if (isTouch) cursor.remove();

/* ---------------- HUD ---------------- */
const hud = {
  dist: document.querySelector('[data-dist]'), vel: document.querySelector('[data-vel]'),
  ch: document.querySelector('[data-ch]'), clock: document.querySelector('[data-clock]'), hint: document.querySelector('.scroll-hint'),
};
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
const LY = 9.461e12, C = 299792;
function fmtDist(km) {
  if (km >= LY * 0.01) return `${(km / LY).toLocaleString('en', { maximumFractionDigits: km > LY * 10 ? 0 : 2 })} ly`;
  if (km < 1e5) return `${Math.round(km).toLocaleString('en')} km`;
  return `${compact.format(km)} km`;
}
const logD = DISTANCES_KM.map((d) => Math.log10(1 + d));
const distAt = (x) => { const i = Math.min(Math.floor(x), N - 2), f = x - i; return Math.pow(10, logD[i] + (logD[i + 1] - logD[i]) * f) - 1; };

let activeIdx = -1;
function setActive(i) {
  if (i === activeIdx) return;
  activeIdx = i;
  document.documentElement.style.setProperty('--accent', ACCENTS[i]);
  railItems.forEach((b, j) => {
    b.classList.toggle('is-active', j === i);
    if (j === i) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
  hud.ch.textContent = `${String(i).padStart(2, '0')} / ${String(N - 1).padStart(2, '0')}`;
}

/* ---------------- chapter reveals ---------------- */
function countUp(el) {
  const end = parseFloat(el.dataset.count), dec = +(el.dataset.dec || 0), o = { v: 0 };
  if (el._countTween) el._countTween.kill(); // a fast jump can re-enter a section; never stack counters
  el._countTween = gsap.to(o, { v: end, duration: 1.6, ease: 'power3.out', onUpdate: () => { el.textContent = o.v.toLocaleString('en', { minimumFractionDigits: dec, maximumFractionDigits: dec }); } });
}
function setupReveals() {
  sections.forEach((sec) => {
    const tl = gsap.timeline({ paused: true, defaults: { ease: 'power4.out' } });
    const add = (sel, from, to, at) => { const els = sec.querySelectorAll(sel); if (els.length) tl.fromTo(els, from, to, at); };
    add('.kicker', { y: 20, opacity: 0 }, { y: 0, opacity: 1, duration: 0.9 }, 0);
    add('.headline .c', { yPercent: 115, rotate: 6 }, { yPercent: 0, rotate: 0, duration: 1.15, stagger: reduced ? 0 : 0.018 }, 0.05);
    add('.body, .cta, .quote-by', { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 1, stagger: 0.08 }, 0.35);
    add('.stat', { y: 20, opacity: 0 }, { y: 0, opacity: 1, duration: 0.9, stagger: 0.08 }, 0.5);
    const play = () => { tl.timeScale(1).play(); sec.querySelectorAll('[data-count]').forEach(countUp); };
    const rev = () => tl.timeScale(1.8).reverse();
    ScrollTrigger.create({ trigger: sec, start: 'top 62%', end: 'bottom 38%', onEnter: play, onEnterBack: play, onLeave: rev, onLeaveBack: rev });
  });
}

/* ---------------- frame loop ---------------- */
let camT = 0, velS = 0, travel = 0, last = performance.now(), velKmS = 0, prevCamX = 0;
let frameAvg = 16, frames = 0;
const smoother = (x) => x * x * x * (x * (x * 6 - 15) + 10);
const tmpPos = new THREE.Vector3(), tmpLook = new THREE.Vector3();
const bm = new THREE.Matrix4(), bq = new THREE.Quaternion(), bs = new THREE.Vector3();

function targetT() {
  const prog = lenis.limit > 0 ? THREE.MathUtils.clamp(lenis.animatedScroll / lenis.limit, 0, 1) : 0;
  const f = prog * (N - 1);
  const i = Math.min(Math.floor(f), N - 2);
  const e = smoother(THREE.MathUtils.clamp((f - i - 0.18) / 0.64, 0, 1));
  return { t: (i + e) / (N - 1), f };
}

/* ---------------- unified chapter jump ----------------
 * One clock for every chapter navigation: rail clicks, the Return-to-Earth CTA,
 * the brand, `?at=N` deep links and browser history. While a jump is active it is
 * the ONLY writer of camT; the camera, every camera-linked effect and the HUD all
 * read that same camT each frame. The jump mirrors its eased progress into the
 * real scroll position through Lenis (immediate writes — no competing Lenis
 * tween), so ScrollTrigger/DOM stay aligned and the landing is exact.
 * A new request replaces the active jump (last intent wins); wheel/touch,
 * keyboard and scrollbar input cancel it and normal scroll driving resumes from
 * the camera's live position. Reduced-motion and deep links land instantly. */
const JUMP_EASE_OUT = (p) => 1 - Math.pow(1 - p, 4);                 // power4.out — the rail flight
let jump = null;
let jumpSeq = 0;
const jumpLog = [];

function chapterAnchorY(i) {
  const sec = sections[i];
  const y = sec.getBoundingClientRect().top + window.scrollY;
  return Math.round(THREE.MathUtils.clamp(y, 0, lenis.limit));
}

function syncChapterURL(i) {
  try {
    const url = new URL(location.href);
    url.searchParams.set('at', String(i));
    history.replaceState(null, '', url);
  } catch { /* restricted history contexts (e.g. file://) — URL sync is optional */ }
}

function logJump(ev) {
  jumpLog.push({ ...ev, at: Math.round(performance.now()) });
  if (jumpLog.length > 40) jumpLog.shift();
}

function cancelJump(reason) {
  if (!jump) return;
  logJump({ type: 'cancel', id: jump.id, index: jump.index, reason });
  jump.cancelled = true;
  jump = null;
}

// Place camera + scroll directly on a chapter with no transition (deep link,
// prefers-reduced-motion, or a click that already targets the settled chapter).
function alignChapterInstant(i, { updateURL = true } = {}) {
  jump = null;
  const idx = THREE.MathUtils.clamp(Math.round(i), 0, N - 1);
  camT = idx / (N - 1);
  // Instant placement means the camera has no velocity: reset the telemetry
  // rate baseline so the HUD never ghosts a "Warp" impulse from the distance
  // model's one-frame jump (deep link / reduced motion / already-aligned click).
  prevCamX = idx;
  velKmS = 0;
  const y = chapterAnchorY(idx);
  lenis.scrollTo(y, { immediate: true, force: true });
  lenis.animatedScroll = y;
  lenis.targetScroll = y;
  setActive(idx);
  if (updateURL) syncChapterURL(idx);
  logJump({ type: 'instant', id: 0, index: idx });
  return idx;
}

function requestChapter(i, opts = {}) {
  const idx = THREE.MathUtils.clamp(Math.round(i), 0, N - 1);
  // Reduced motion or an explicit instant request (deep link) → direct定位.
  if (reduced || opts.instant) return alignChapterInstant(idx, { updateURL: opts.updateURL !== false });
  // A flight to this same chapter is already running — the last intent is identical.
  if (jump && !jump.cancelled && jump.index === idx) return jump.id;
  // Last intent wins: retire the previous transition. Only one camT writer exists.
  if (jump) {
    logJump({ type: 'retarget', id: jump.id, index: jump.index, to: idx });
    jump.cancelled = true;
  }
  const fromT = camT;
  const toT = idx / (N - 1);
  const toY = chapterAnchorY(idx);
  // Stop any Lenis smooth animation (wheel inertia etc.) so it cannot write scroll
  // while our mirrored jump owns the scroll position. reset() also re-syncs
  // Lenis's cached scroll to the native position — which is updated synchronously
  // by a click's scroll-into-view even before its scroll event is dispatched, so
  // baseline on the native value rather than Lenis's possibly-stale cache.
  lenis.reset();
  const fromY = Math.round(window.scrollY || lenis.animatedScroll || 0);
  if (Math.abs(toT - fromT) < 1e-6 && Math.abs(fromY - toY) <= 1) {
    return alignChapterInstant(idx);
  }
  const distChapters = Math.abs(toT - fromT) * (N - 1);
  const duration = opts.duration ?? THREE.MathUtils.clamp(1.5 + distChapters * 0.22, 1.5, 2.8) * 1000;
  jump = {
    id: ++jumpSeq, index: idx,
    fromT, toT, fromY, toY,
    start: performance.now(), duration,
    ease: opts.ease || JUMP_EASE_OUT,
    writtenY: fromY, prevY: fromY, speedPx: 0,
    cancelled: false,
  };
  syncChapterURL(idx);
  logJump({ type: 'start', id: jump.id, index: idx, duration: Math.round(duration) });
  return jump.id;
}

// Advance the active jump inside the frame loop. Returns the camera chapter float
// for the HUD/hint and a signed px/frame speed source for warp/FOV/roll effects.
function updateJump(now) {
  const j = jump;
  if (!j) return null;
  const p = THREE.MathUtils.clamp((now - j.start) / j.duration, 0, 1);
  const e = j.ease(p);
  camT = j.fromT + (j.toT - j.fromT) * e;
  const y = Math.round(j.fromY + (j.toY - j.fromY) * e);
  if (y !== j.writtenY) {
    lenis.scrollTo(y, { immediate: true, force: true });
    j.writtenY = y;
  }
  j.speedPx = y - j.prevY;
  j.prevY = y;
  if (p >= 1) {
    // Exact landing on the canonical chapter pair: curve keyframe t + section anchor.
    camT = j.toT;
    lenis.scrollTo(j.toY, { immediate: true, force: true });
    lenis.animatedScroll = j.toY;
    lenis.targetScroll = j.toY;
    logJump({ type: 'complete', id: j.id, index: j.index });
    jump = null;
  }
  return { f: camT * (N - 1), speedPx: j.speedPx };
}

// Manual input always supersedes a programmatic flight. Wheel/touch gestures reach
// Lenis's virtual-scroll emitter and cancel immediately (no grace). The native
// scroll listener is the backup for keyboard/scrollbar/scrollBy; a short birth
// grace avoids racing the queued scroll event from the initiating click's own
// scroll-into-view/focus adjustment.
lenis.on('virtual-scroll', () => cancelJump('gesture'));
addEventListener('scroll', () => {
  if (jump && performance.now() - jump.start > 120 && Math.abs(window.scrollY - jump.writtenY) > 2) {
    cancelJump('manual-scroll');
  }
}, { passive: true });

// Browser back/forward with ?at=N runs the same unified flow.
addEventListener('popstate', () => {
  const at = new URLSearchParams(location.search).get('at');
  requestChapter(at !== null && sections[+at] ? +at : 0);
});

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  uTime.value = (now - clockStart) / 1000;

  // While a chapter jump is active it drives camT directly (one clock for
  // camera + effects + HUD). Otherwise the scroll→dwell-mapped path drives it
  // with the usual exponential camera smoothing.
  let f;
  let speedSourcePx;
  const jumpState = updateJump(now);
  if (jumpState) {
    f = jumpState.f;
    speedSourcePx = jumpState.speedPx;
  } else {
    const tt = targetT();
    f = tt.f;
    camT += (tt.t - camT) * Math.min(1, dt * (reduced ? 20 : 5));
    speedSourcePx = reduced ? 0 : lenis.velocity;
  }
  const vel = reduced ? 0 : Math.min(Math.abs(speedSourcePx) / 45, 1);
  velS += (vel - velS) * Math.min(1, dt * 4);

  posCurve.getPoint(camT, tmpPos);
  lookCurve.getPoint(camT, tmpLook);
  pointer.sx += (pointer.x - pointer.sx) * 0.05; pointer.sy += (pointer.y - pointer.sy) * 0.05;
  camera.position.copy(tmpPos);
  camera.lookAt(tmpLook);
  if (!reduced) {
    camera.translateX(pointer.sx * 0.6); camera.translateY(-pointer.sy * 0.4);
    camera.rotateZ(-Math.sign(speedSourcePx || 0) * velS * 0.05);
  }
  camera.fov = 45 + velS * 17;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  sky.position.copy(camera.position);

  for (const [m, s] of spinners) m.rotation.y += dt * s;
  saturn.mesh.rotation.y += dt * 0.028;

  // Asteroid belt corridor centered near z ≈ -240. This is a pure function of the
  // camera's actual position (which is derived from the same camT as the HUD), so
  // it stays perfectly in sync during jumps in either direction: fade in on
  // approach from the Earth/Mars side and fade fully out past the far edge —
  // including a reverse flight from the black hole back toward the belt.
  const zNeg = -camera.position.z;
  const beltApproach = THREE.MathUtils.smoothstep(zNeg, 60, 125);
  const beltExit = 1 - THREE.MathUtils.smoothstep(zNeg, 285, 330);
  const beltFade = beltApproach * beltExit;
  belt.mesh.material.opacity = beltFade; belt.mesh.visible = beltFade > 0;
  belt.mesh.material.depthWrite = beltFade > 0.98;
  belt.dust.material.opacity = beltFade * 0.55;
  // asteroids tumble only while nearby
  if (camera.position.z < -150 && camera.position.z > -340) {
    const mesh = belt.mesh;
    for (let i = 0; i < mesh.count; i++) {
      const d = belt.data[i]; d.angle += d.speed * dt;
      bq.setFromAxisAngle(d.axis, d.angle);
      mesh.setMatrixAt(i, bm.compose(d.pos, bq, bs.setScalar(d.scale)));
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  travel += dt * (6 + velS * 260);
  streakU.uTravel.value = travel;
  streakU.uStretch.value = velS * 22;
  streakU.uOpacity.value = Math.pow(velS, 1.4) * 1.6;

  const x = camT * (N - 1);
  const u = bh.uniforms;
  u.uTime.value = uTime.value;
  u.uOn.value = THREE.MathUtils.smoothstep(x, 5.05, 5.6);
  u.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  bloom.strength = 0.85 - u.uOn.value * 0.4;
  bloom.radius = 0.65 - u.uOn.value * 0.3;
  film.uniforms.uTime.value = uTime.value;
  film.uniforms.uCA.value = reduced ? 0 : 0.0015 + velS * 0.009;

  composer.render();

  // HUD chapter number + right-rail highlight follow the CAMERA progress `x`
  // (the same camT that places the camera and drives every effect), so during a
  // jump they move with the picture instead of racing ahead to the target.
  setActive(THREE.MathUtils.clamp(Math.round(x), 0, N - 1));
  const km = distAt(x);
  // Velocity is the camera's own progress rate (chapters/s) mapped through the
  // same log distance model — so the readout moves with the picture during a
  // jump/manual scroll and returns to zero when the camera settles. A fast flush
  // rate near rest prevents the logarithmic "Warp" readout from ghosting.
  const camRate = Math.abs(x - prevCamX) / Math.max(dt, 1e-3);
  prevCamX = x;
  const dKmDx = Math.abs(distAt(Math.min(N - 1, x + 1e-3)) - distAt(Math.max(0, x - 1e-3))) / 2e-3;
  const instVelKmS = camRate * dKmDx;
  const velFilterK = Math.min(1, dt * (camRate < 0.05 ? 14 : 7));
  velKmS += (instVelKmS - velKmS) * velFilterK;
  if (instVelKmS === 0 && velKmS < 1) velKmS = 0;
  hud.dist.textContent = fmtDist(km);
  hud.vel.textContent = velKmS < 1 ? '0 km/s' : velKmS < C ? `${compact.format(velKmS)} km/s` : `Warp ${Math.log10(velKmS / C).toFixed(1)}`;
  const s = Math.floor(uTime.value);
  hud.clock.textContent = `T+ ${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  hud.hint.classList.toggle('is-hidden', f > 0.08);

  cx += (tx - cx) * 0.18; cy += (ty - cy) * 0.18;
  if (cursor.isConnected) cursor.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;

  // adaptive resolution: drop DPR if the GPU can't keep up (the black hole is the expensive bit)
  frameAvg += (dt * 1000 - frameAvg) * 0.05;
  if (++frames > 90 && frameAvg > 24 && dpr > 0.7) {
    dpr = Math.max(0.7, dpr - 0.2); frames = 0;
    renderer.setPixelRatio(dpr); composer.setPixelRatio(dpr); composer.setSize(innerWidth, innerHeight);
  }
}

/* ---------------- boot ---------------- */
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  buildCurves();
  ScrollTrigger.refresh();
});

async function boot() {
  const countEl = document.querySelector('.loader__count'), bar = document.querySelector('.loader__bar span');
  const o = { v: 0 };
  const counter = gsap.to(o, { v: 100, duration: 2.2, ease: 'power2.inOut', onUpdate: () => {
    countEl.textContent = String(Math.round(o.v)).padStart(3, '0');
    bar.style.transform = `scaleX(${o.v / 100})`;
  } });
  await new Promise((r) => requestAnimationFrame(r));
  // warm up: compile every material and the black-hole pass before the reveal
  camera.position.set(0, 0, 15); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  if (renderer.compileAsync) await renderer.compileAsync(scene, camera); else renderer.compile(scene, camera);
  bh.uniforms.uOn.value = 1; composer.render(); bh.uniforms.uOn.value = 0;
  await counter;

  gsap.ticker.add((time) => { lenis.raf(time * 1000); frame(performance.now()); });
  gsap.ticker.lagSmoothing(0);

  const tl = gsap.timeline();
  tl.to('.loader__inner', { yPercent: -120, opacity: 0, duration: 0.9, ease: 'power3.in' })
    .to('.loader', { opacity: 0, duration: 0.8, onComplete: () => document.querySelector('.loader').remove() }, '-=0.2')
    .to(film.uniforms.uFade, { value: 0, duration: 2.2, ease: 'power2.out' }, '<')
    .fromTo('.hud', { opacity: 0 }, { opacity: 1, duration: 1.2, stagger: 0.1 }, '-=1.4')
    .add(() => {
      lenis.start(); setupReveals(); document.body.classList.add('is-ready');
      // Deep link ?at=N: the SAME unified flow in instant mode — the page lands
      // directly on the chapter with camera, scroll and HUD aligned and no flight.
      const at = new URLSearchParams(location.search).get('at');
      if (at !== null && sections[+at]) requestChapter(+at, { instant: true });
    }, '-=1.6');
}

/* ---------------- inspection / acceptance hook ----------------
 * Read-only live state plus the same entry point the rail uses. Kept on window
 * so the behaviour can be verified by a static-server browser harness; it does
 * not change any rendering or interaction. */
window.__ODYSSEY__ = {
  version: 2,
  reduced,
  goto: (i, opts) => requestChapter(i, opts),
  cancel: () => cancelJump('api'),
  log: jumpLog,
  get state() {
    const camX = camT * (N - 1);
    return {
      ready: document.body.classList.contains('is-ready'),
      camT,
      camX,
      activeChapter: activeIdx,
      chText: hud.ch.textContent,
      distText: hud.dist.textContent,
      velText: hud.vel.textContent,
      scrollY: window.scrollY,
      lenisScroll: lenis.animatedScroll,
      limit: lenis.limit,
      anchorY: sections.map((s) => Math.round(s.getBoundingClientRect().top + window.scrollY)),
      jumpActive: !!jump,
      jumpTarget: jump ? jump.index : null,
      jumpId: jump ? jump.id : 0,
      jumpProgress: jump ? THREE.MathUtils.clamp((performance.now() - jump.start) / jump.duration, 0, 1) : 1,
      beltOpacity: belt.mesh.material.opacity,
      beltVisible: belt.mesh.visible,
      beltDustOpacity: belt.dust.material.opacity,
      bhOn: bh.uniforms.uOn.value,
      camPos: [camera.position.x, camera.position.y, camera.position.z],
      skyFollowError: camera.position.distanceTo(sky.position),
      urlAt: new URLSearchParams(location.search).get('at'),
    };
  },
};

boot();
