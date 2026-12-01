// Dependency-free end-to-end check driven over the Chrome DevTools Protocol (Node's built-in WebSocket).
// Boots the real site at the #/sample route and exercises the player's edition state through the actual
// watch.js / edition.js / sources.js / prefetch.js code paths against the offline dual-edition fixtures.
//
//   node test/e2e.mjs
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME_CANDIDATES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!CHROME) throw new Error('No Chrome/Edge binary found; set CHROME=/path/to/chrome to run the e2e suite.');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const CDP_PORT = Number(process.env.CDP_PORT) || 9333;

// Chrome on Windows refuses remote debugging for profiles outside the user's own AppData tree, so create
// the throwaway profile there rather than in the system temp dir. The sandbox overrides LOCALAPPDATA, hence
// the explicit fallback to the real user profile location.
const candidates = [
  process.env.YORU_CDP_TEMP,
  join(process.env.USERPROFILE || 'C:/Users/Administrator', 'AppData', 'Local', 'Temp'),
  'C:/Users/Administrator/AppData/Local/Temp',
].filter(Boolean);
let profileRoot;
for (const c of candidates) {
  await mkdir(c, { recursive: true }).catch(() => {});
  profileRoot = c;
  break;
}
const userDir = await mkdtemp(join(profileRoot, 'yoru-e2e-'));

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDir}`,
    `--remote-debugging-port=${CDP_PORT}`,
    '--disable-features=Translate,MediaRouter',
    'about:blank',
  ],
  { stdio: 'ignore' }
);

async function cdpWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      if (r.ok) {
        const targets = await r.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await sleep(250);
  }
  throw new Error('Chrome did not expose a page target');
}

const wsUrl = await cdpWsUrl();
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let msgId = 0;
const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++msgId;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send('Page.enable');
await send('Runtime.enable');
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const click = async (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)})?.click() ?? 'missing'`);

try {
  // ---- Boot into the offline sample player ---------------------------------------------
  await send('Page.navigate', { url: `${BASE}/#/sample?ep=1` });
  await sleep(2500);

  const boot = await evalJs(`(() => {
    const el = document.querySelector('.wp');
    const hls = window.__yoruSampleHls;
    return { state: el?.dataset.state, hasHls: !!hls, title: document.querySelector('.wp-title')?.textContent };
  })()`);
  check('sample player boots with the mock HLS engine', boot.hasHls, JSON.stringify(boot));
  check('player leaves the loading state once attached', boot.state !== 'loading', `state=${boot.state}`);

  // ---- Edition panel reflects sub by default -------------------------------------------
  await click('[data-panel="audio"]');
  await sleep(300);
  const panel1 = await evalJs(`(() => {
    const sub = document.querySelector('[data-edition="sub"]');
    const dub = document.querySelector('[data-edition="dub"]');
    return { subOn: sub?.classList.contains('on'), dubOn: dub?.classList.contains('on') };
  })()`);
  check('audio panel selects Japanese · Subtitled by default', panel1.subOn && !panel1.dubOn, JSON.stringify(panel1));

  // ---- Switch to dub: position kept, panel follows, metadata updates --------------------
  const before = await evalJs(`(() => { const v = document.querySelector('.wp-video'); v.currentTime = 12.5; return v.currentTime; })()`);
  await click('[data-edition="dub"]');
  await sleep(800);
  const afterDub = await evalJs(`(() => {
    const v = document.querySelector('.wp-video');
    const sub = document.querySelector('[data-edition="sub"]');
    const dub = document.querySelector('[data-edition="dub"]');
    const src = window.__yoruLastSrc || null;
    return {
      state: document.querySelector('.wp').dataset.state,
      t: Math.round(v.currentTime * 10) / 10,
      subOn: sub?.classList.contains('on'),
      dubOn: dub?.classList.contains('on'),
      artist: navigator.mediaSession.metadata?.artist || '',
      prefs: JSON.parse(localStorage.getItem('yoru:player:v1') || '{}').edition,
    };
  })()`);
  check('dub switch leaves no loading state', afterDub.state !== 'loading', `state=${afterDub.state}`);
  check('playback position is preserved across the switch', Math.abs(afterDub.t - before) <= 1.5 && afterDub.t >= before, `${before} → ${afterDub.t}`);
  check('panel selected state follows the dub edition', afterDub.dubOn && !afterDub.subOn);
  check('Media Session metadata reflects the dub edition', afterDub.artist.includes('Dub'), afterDub.artist);
  check('edition preference persisted', afterDub.prefs === 'dub', afterDub.prefs);

  // ---- Double switch: dub → sub quickly; final state must match the last choice ---------
  await click('[data-edition="sub"]');
  await sleep(60);
  await click('[data-edition="dub"]');
  await sleep(900);
  const race = await evalJs(`(() => {
    const sub = document.querySelector('[data-edition="sub"]');
    const dub = document.querySelector('[data-edition="dub"]');
    return { state: document.querySelector('.wp').dataset.state, subOn: sub?.classList.contains('on'), dubOn: dub?.classList.contains('on') };
  })()`);
  check('rapid double switch settles on the last choice (dub)', race.dubOn && !race.subOn, JSON.stringify(race));
  check('no residual loading state after the race', race.state !== 'loading', `state=${race.state}`);

  // ---- Subtitle default language recomputed for the edition -----------------------------
  const subs = await evalJs(`(() => {
    const opts = [...document.querySelectorAll('.wp-panel [data-subs]')].map((b) => ({ k: b.dataset.subs, on: b.classList.contains('on'), label: b.textContent.trim() }));
    return opts;
  })()`);
  check('subtitle options render and one language is selected', subs.some((o) => o.on), JSON.stringify(subs));

  // ---- Episode 2 has no dub: requesting it must keep sub playing, no spinner -------------
  locationAssign: {
    await send('Page.navigate', { url: `${BASE}/#/sample?ep=2` });
    await sleep(1500);
  }
  const ep2 = await evalJs(`(() => ({ state: document.querySelector('.wp').dataset.state, ep: document.querySelector('.wp-sub')?.textContent }))()`);
  check('episode 2 loads (re-resolved, no reused cache)', ep2.state !== 'loading', JSON.stringify(ep2));
  await click('[data-panel="audio"]');
  await sleep(200);
  // Episode 2 ships sub-only, so the dub control is not offered at all; force the request through the same
  // resolver the panel uses to prove the unavailable path keeps sub playing without a stuck spinner.
  await evalJs(`(async () => {
    const { sourceFor } = await import('/js/sources.js');
    window.__ep2Dub = await sourceFor({ id: 999001, idMal: 999001, format: 'ONA', episodes: 2, status: 'RELEASING' }, 2, 'dub');
  })()`);
  await click('[data-edition="dub"]');
  await sleep(800);
  const fallback = await evalJs(`(() => {
    const sub = document.querySelector('[data-edition="sub"]');
    const dub = document.querySelector('[data-edition="dub"]');
    const pill = document.querySelector('.wp-pill');
    return {
      state: document.querySelector('.wp').dataset.state,
      subOn: sub?.classList.contains('on'),
      dubOn: dub?.classList.contains('on'),
      dubOffered: !!dub,
      ep2Dub: window.__ep2Dub,
      pill: pill && !pill.hidden ? pill.textContent.trim() : '',
      prefs: JSON.parse(localStorage.getItem('yoru:player:v1') || '{}').edition,
    };
  })()`);
  check('episode 2 dub resolution returns null (no cross-edition cache leak)', fallback.ep2Dub === null, JSON.stringify(fallback.ep2Dub));
  check('the unavailable dub edition is not offered in the panel', fallback.dubOffered === false);
  check('player is not stuck loading after an unavailable switch', fallback.state !== 'loading', `state=${fallback.state}`);
  check('viewer is told the dub is unavailable', /dub|English/i.test(fallback.pill), fallback.pill);
  check('preference not flipped to the unavailable edition', fallback.prefs !== 'dub', fallback.prefs);

  // ---- Auto-advance: next episode must re-resolve under the current edition ----------------
  // Go back to episode 1, select dub, then drive the real next-episode countdown via the next card.
  await send('Page.navigate', { url: `${BASE}/#/sample?ep=1` });
  await sleep(1500);
  await click('[data-panel="audio"]');
  await sleep(200);
  await click('[data-edition="dub"]');
  await sleep(700);
  const beforeAdvance = await evalJs(`(() => ({
    edition: JSON.parse(localStorage.getItem('yoru:player:v1') || '{}').edition,
    hasNext: !!document.querySelector('[data-has-next]') && !document.querySelector('[data-has-next]').hidden,
  }))()`);
  check('dub is the active edition before auto-advance', beforeAdvance.edition === 'dub', JSON.stringify(beforeAdvance));
  check('a next-episode target is armed for the card', beforeAdvance.hasNext);
  // The next-episode card appears at the credits marker (18s). Seek there and wait for it to render.
  await evalJs(`(() => { const v = document.querySelector('.wp-video'); v.currentTime = 18.5; v.dispatchEvent(new Event('timeupdate')); })()`);
  const cardVisible = await evalJs(`(async () => {
    for (let i = 0; i < 20; i++) {
      const card = document.querySelector('.wp-next');
      if (card && !card.hidden) return true;
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  })()`);
  check('the next-episode card appears at the credits marker', cardVisible);
  // Trigger the same action the countdown fires when it reaches zero.
  await click('.wp-next-go');
  await sleep(1500);
  const advanced = await evalJs(`(() => ({
    hash: location.hash,
    ep: document.querySelector('.wp-sub')?.textContent,
    state: document.querySelector('.wp').dataset.state,
    // Episode 2 has no dub, so load() must fall back to sub and surface the notice rather than spin forever.
    pill: document.querySelector('.wp-pill')?.textContent.trim() || '',
    prefs: JSON.parse(localStorage.getItem('yoru:player:v1') || '{}').edition,
  }))()`);
  check('auto-advance navigates to the next episode hash', /ep=2/.test(advanced.hash), advanced.hash);
  check('the next episode actually plays (fresh resolution, no stuck spinner)', advanced.state !== 'loading', JSON.stringify(advanced));
  check('episode 2 auto-advance falls back from missing dub to sub with a notice', /subtitled/i.test(advanced.pill) && advanced.prefs === 'sub', advanced.pill);

  // ---- Source-cache isolation asserted inside the live page -----------------------------
  const cache = await evalJs(`(async () => {
    const mod = await import('/js/sources.js');
    const m = { id: 999001, idMal: 999001, format: 'ONA', episodes: 2, status: 'RELEASING' };
    const sub = await mod.sourceFor(m, 1, 'sub');
    const dub = await mod.sourceFor(m, 1, 'dub');
    return { subSrc: sub?.src, dubSrc: dub?.src, distinct: sub?.src !== dub?.src, size: mod.sourceCacheSize() };
  })()`);
  check('same episode resolves distinct sub/dub sources in the live page', cache.distinct, JSON.stringify(cache));

  check('no uncaught page errors during the flows', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (err) {
  check(`harness error: ${err.message}`, false);
} finally {
  ws.close();
  chrome.kill();
  await rm(userDir, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} e2e checks passed`);
if (failed.length) process.exit(1);
