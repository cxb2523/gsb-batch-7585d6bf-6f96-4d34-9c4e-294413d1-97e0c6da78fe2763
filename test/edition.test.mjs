// Edition state-machine tests: switch races, load invalidation, unavailable fallback, prefs persistence.
import { EditionController, normalizeEdition, editionLabel, defaultSubLang } from '../js/edition.js';
import { test, assert, eq, report } from './helpers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await test('normalizeEdition only accepts sub/dub', () => {
  eq(normalizeEdition('dub'), 'dub');
  eq(normalizeEdition('sub'), 'sub');
  eq(normalizeEdition('hsub'), 'sub');
  eq(normalizeEdition(undefined), 'sub');
  eq(normalizeEdition(null), 'sub');
});

await test('init reads the persisted preference', () => {
  const prefs = { edition: 'dub' };
  const c = new EditionController({ getPref: (k) => prefs[k], setPref: (k, v) => (prefs[k] = v) });
  eq(c.init(), 'dub');
  eq(c.current, 'dub');
});

await test('successful switch updates the edition and persists it', async () => {
  const prefs = {};
  const c = new EditionController({ getPref: (k) => prefs[k], setPref: (k, v) => (prefs[k] = v) });
  c.init('sub');
  let applied = null;
  const out = await c.switchTo('dub', async () => ({ src: 'dub.m3u8' }), { onApply: async (src) => (applied = src) });
  eq(out.ok, true);
  eq(c.current, 'dub');
  eq(prefs.edition, 'dub');
  eq(applied.src, 'dub.m3u8');
  eq(c.switching, false, 'switching flag cleared after apply');
});

await test('unavailable target keeps the original edition, no state mutation', async () => {
  const c = new EditionController();
  c.init('sub');
  let unavailableFor = null;
  const out = await c.switchTo('dub', async () => null, { onUnavailable: (e) => (unavailableFor = e) });
  eq(out.ok, false);
  eq(out.stale, undefined);
  eq(c.current, 'sub', 'edition stays sub');
  eq(unavailableFor, 'dub');
  eq(c.switching, false, 'no residual busy state');
});

await test('two rapid switches: the first (slow) result is discarded, final state wins', async () => {
  const c = new EditionController();
  c.init('sub');
  const applied = [];
  // First switch resolves slowly; second switch resolves fast.
  const slowResolve = () => sleep(40).then(() => ({ src: 'dub-slow.m3u8' }));
  const fastResolve = () => sleep(5).then(() => ({ src: 'sub-fast.m3u8' }));
  const p1 = c.switchTo('dub', slowResolve, { onApply: async (s) => applied.push(s.src) });
  const p2 = c.switchTo('sub', fastResolve, { onApply: async (s) => applied.push(s.src) });
  const [r1, r2] = await Promise.all([p1, p2]);
  eq(r1.stale, true, 'first switch reported stale');
  eq(r1.ok, false);
  eq(r2.ok, true, 'second switch applied');
  eq(c.current, 'sub', 'final edition equals the last choice');
  eq(applied.length, 1, 'only the last switch applied a source');
  eq(applied[0], 'sub-fast.m3u8');
  eq(c.switching, false, 'no residual loading state after the race settles');
});

await test('switching back to the edition that lost the race still works afterwards', async () => {
  const c = new EditionController();
  c.init('sub');
  const p1 = c.switchTo('dub', () => sleep(30).then(() => ({ src: 'd1' })), {});
  const p2 = c.switchTo('sub', () => ({ src: 's1' }), { onApply: async () => {} });
  await Promise.all([p1, p2]);
  eq(c.current, 'sub');
  const r3 = await c.switchTo('dub', () => ({ src: 'd2' }), { onApply: async () => {} });
  eq(r3.ok, true);
  eq(c.current, 'dub');
});

await test('an episode load (beginLoad) invalidates an in-flight switch', async () => {
  const c = new EditionController();
  c.init('sub');
  const p = c.switchTo('dub', () => sleep(30).then(() => ({ src: 'dub' })), { onApply: async () => {
    throw new Error('must not apply after a new load began');
  } });
  await sleep(5);
  c.beginLoad('sub'); // user jumps to another episode mid-switch
  const r = await p;
  eq(r.stale, true);
  eq(c.current, 'sub');
  eq(c.switching, false);
});

await test('cancel() retires every pending switch', async () => {
  const c = new EditionController();
  c.init('sub');
  const p = c.switchTo('dub', () => sleep(20).then(() => ({ src: 'x' })), { onApply: async () => {
    throw new Error('cancelled switch must not apply');
  } });
  c.cancel();
  const r = await p;
  eq(r.stale, true);
  eq(c.switching, false);
});

await test('switching to the current edition while idle is a no-op', async () => {
  const c = new EditionController();
  c.init('dub');
  let called = 0;
  const r = await c.switchTo('dub', async () => {
    called++;
    return { src: 'x' };
  });
  eq(r.same, true);
  eq(called, 0, 'resolver not invoked');
});

await test('labels and default subtitle language are edition-derived', () => {
  eq(editionLabel('dub'), 'English · Dub');
  eq(editionLabel('sub'), 'Japanese · Subtitled');
  eq(defaultSubLang('dub', 'ja'), 'en', 'dub always defaults to English subs');
  eq(defaultSubLang('sub', 'ja'), 'ja', 'sub honours the saved language');
  eq(defaultSubLang('sub', 'en'), 'en');
});

await report();
