/**
 * Core concurrency / cache verification for ChapterSession.
 *
 * Run with Node 24 (native TypeScript stripping):
 *   node --test verify/core-race.test.ts
 *
 * These tests drive the SAME session class used by the player module with a
 * controllable-delay fetch and hand-authored VTT fixtures, covering acceptance
 * checks A1 (latest request wins), A3 (source-bound cache invalidation) and
 * A4 (cache hit / request deduplication).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ChapterSession } from '../packages/video-player/javascript/modules/chapters/chapter-session.ts';
import { parseChaptersFromVTT } from '../packages/video-player/javascript/modules/chapters/vtt-chapters.ts';
import {
  ControlledFetch,
  vttResponse,
  flushAsync,
} from './controlled-fetch.ts';
import {
  URLS,
  EN_VTT,
  FR_VTT,
  DE_VTT,
  SOURCE_A_FR_VTT,
  SOURCE_B_FR_VTT,
} from './fixtures.ts';

test('A1: rapid en→fr→de switches settle on the last language even when en returns last', async () => {
  const fetch = new ControlledFetch();
  // Gates created in request order; resolution order below is de → fr → en,
  // i.e. the earliest request (en) returns last.
  const gateEn = fetch.gate('tr=lang-en');
  const gateFr = fetch.gate('tr=lang-fr');
  const gateDe = fetch.gate('tr=lang-de');

  const mounts: Array<{ lang: string; labels: string[] }> = [];
  const session = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: fetch.fetch,
    apply: (chapterList, langCode) => {
      mounts.push({ lang: langCode, labels: chapterList.map((c) => c.label) });
    },
  });

  // Fire all three switches back-to-back (synchronously), exactly like the
  // subtitle change handler reacting to rapid language selection.
  const resultEn = session.switchTo('en', URLS.raceEn);
  const resultFr = session.switchTo('fr', URLS.raceFr);
  const resultDe = session.switchTo('de', URLS.raceDe);

  // Each language issued exactly one fetch (no duplicate requests up front).
  assert.equal(fetch.countMatching('tr=lang-en'), 1);
  assert.equal(fetch.countMatching('tr=lang-fr'), 1);
  assert.equal(fetch.countMatching('tr=lang-de'), 1);

  // Force completion order: newest first, oldest last.
  gateDe.resolve(vttResponse(DE_VTT));
  await flushAsync(10);
  gateFr.resolve(vttResponse(FR_VTT));
  await flushAsync(10);
  gateEn.resolve(vttResponse(EN_VTT));
  await flushAsync(25);

  const [enResult, frResult, deResult] = await Promise.all([
    resultEn,
    resultFr,
    resultDe,
  ]);

  // The final visible language is the last selected one (de).
  assert.equal(session.currentLang, 'de');
  assert.equal(deResult.applied, true);
  assert.equal(deResult.reason, 'applied');
  assert.equal(deResult.chapterCount, parseChaptersFromVTT(DE_VTT).length);

  // Earlier requests are reported stale and never applied.
  assert.equal(enResult.applied, false);
  assert.equal(enResult.reason, 'stale');
  assert.equal(frResult.applied, false);
  assert.equal(frResult.reason, 'stale');

  // Only the winning swap reached the UI apply hook.
  assert.deepEqual(
    mounts.map((m) => m.lang),
    ['de'],
    'only the latest switch may mount chapters'
  );
  assert.deepEqual(mounts[0].labels, parseChaptersFromVTT(DE_VTT).map((c) => c.label));
  assert.ok(!mounts[0].labels.some((l) => l.includes('EN') || l.includes('FR')));

  // No extra fetches happened while settling.
  assert.equal(session.totalFetchCount(), 3);
});

test('A3: a source change orphans old in-flight loads; their late data never reaches the new cache or UI', async () => {
  // ── Source A: a fr chapter load is still in flight when the source changes ──
  const fetchA = new ControlledFetch();
  const gateAFr = fetchA.gate('source-a');
  const mountsA: string[] = [];
  const sessionA = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: fetchA.fetch,
    apply: (_list, lang) => {
      mountsA.push(lang);
    },
  });

  // Background pre-load for source A's French chapters (as init does).
  const loadAFr = sessionA.loadLanguage('fr', URLS.sourceAFr);
  await flushAsync(1);
  assert.equal(fetchA.exactCount(URLS.sourceAFr), 1);
  assert.deepEqual(sessionA.inflightLanguages(), ['fr']);

  // User switches source: the player runtime invalidates session A and creates
  // a fresh session B with an empty, source-bound cache.
  sessionA.invalidate();

  const fetchB = new ControlledFetch().vttRoute(
    'source-b/video.mp4/ik-genchapter.vtt',
    SOURCE_B_FR_VTT
  );
  const mountsB: Array<{ lang: string; labels: string[] }> = [];
  const sessionB = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: fetchB.fetch,
    apply: (list, lang) => {
      mountsB.push({ lang, labels: list.map((c) => c.label) });
    },
  });

  // On the new source the user selects French; B fetches its own VTT.
  const resultB = await sessionB.switchTo('fr', URLS.sourceBFr);
  assert.equal(resultB.applied, true);
  assert.equal(sessionB.currentLang, 'fr');
  assert.deepEqual(
    mountsB[0].labels,
    parseChaptersFromVTT(SOURCE_B_FR_VTT).map((c) => c.label)
  );

  // NOW the old source-A request returns with A-FR content.
  gateAFr.resolve(vttResponse(SOURCE_A_FR_VTT));
  await flushAsync(25);
  await loadAFr;

  // The old session discarded the late result: no cache write, no apply.
  assert.equal(sessionA.isActive, false);
  assert.equal(sessionA.hasCached('fr'), false);
  assert.deepEqual(sessionA.cachedLanguages(), []);
  assert.deepEqual(mountsA, []);

  // The new source cache holds exactly the new-source data.
  assert.equal(sessionB.hasCached('fr'), true);
  assert.deepEqual(
    sessionB.getCached('fr')!.map((c) => c.label),
    parseChaptersFromVTT(SOURCE_B_FR_VTT).map((c) => c.label)
  );
  assert.ok(
    sessionB.getCached('fr')!.every((c) => c.label.includes('nouvelle source')),
    'new source cache must not contain old-source chapters'
  );

  // A switch initiated on the orphaned session after invalidation is rejected.
  const lateA = await sessionA.switchTo('fr', URLS.sourceAFr);
  assert.equal(lateA.applied, false);
  assert.equal(lateA.reason, 'invalidated');
  assert.deepEqual(mountsA, []);
});

test('A4: switching back to a loaded language hits the cache and never refetches; concurrent loads dedupe', async () => {
  const fetch = new ControlledFetch()
    .vttRoute('tr=lang-en', EN_VTT)
    .vttRoute('tr=lang-fr', FR_VTT);
  const mounts: string[] = [];
  const session = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: fetch.fetch,
    apply: (_list, lang) => {
      mounts.push(lang);
    },
  });

  await session.switchTo('en', URLS.raceEn);
  await session.switchTo('fr', URLS.raceFr);
  await session.switchTo('en', URLS.raceEn); // switch back

  assert.equal(fetch.countMatching('tr=lang-en'), 1, 'en fetched exactly once');
  assert.equal(fetch.countMatching('tr=lang-fr'), 1, 'fr fetched exactly once');
  assert.equal(session.fetchCountFor('en'), 1);
  assert.deepEqual(mounts, ['en', 'fr', 'en']);
  assert.equal(session.currentLang, 'en');

  // Two concurrent loadLanguage calls for the same URL share one request.
  const fetch2 = new ControlledFetch();
  const gate = fetch2.gate('zh-chapters');
  const session2 = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: fetch2.fetch,
    apply: () => {},
  });
  const p1 = session2.loadLanguage('zh', 'https://chapters.verify.local/zh-chapters.vtt');
  const p2 = session2.loadLanguage('zh', 'https://chapters.verify.local/zh-chapters.vtt');
  assert.equal(fetch2.countMatching('zh-chapters'), 1);
  gate.resolve(vttResponse(EN_VTT));
  await flushAsync(10);
  const [l1, l2] = await Promise.all([p1, p2]);
  assert.equal(l1, l2, 'concurrent callers receive the same parsed list');
  assert.equal(fetch2.countMatching('zh-chapters'), 1);
});

test('apply chain serializes swaps: a slow earlier apply cannot leave a stale UI state', async () => {
  const fetch = new ControlledFetch()
    .vttRoute('lang-en', EN_VTT)
    .vttRoute('lang-de', DE_VTT);

  let releaseEnApply: () => void = () => {};
  const enApplyGate = new Promise<void>((resolve) => {
    releaseEnApply = resolve;
  });
  const mounted: string[] = [];

  const session = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: fetch.fetch,
    apply: async (_list, lang) => {
      mounted.push(lang);
      if (lang === 'en') {
        await enApplyGate; // simulate a slow UI teardown/mount
      }
    },
  });

  // en wins first and its (slow) apply is in flight.
  const enSwitch = session.switchTo('en', URLS.raceEn);
  await flushAsync(10);
  assert.deepEqual(mounted, ['en']);

  // de is requested while en's apply is still running; it must queue behind
  // and become the final state once the chain drains.
  const deSwitch = session.switchTo('de', URLS.raceDe);
  await flushAsync(10);
  assert.deepEqual(mounted, ['en'], 'de must not mount concurrently');

  releaseEnApply();
  const [enResult, deResult] = await Promise.all([enSwitch, deSwitch]);
  await flushAsync(10);

  // en's apply ran first (it mounted), but de became the newest request while
  // en's slow apply was in flight, so en's terminal result is stale. de's
  // queued swap then runs and is the final state.
  assert.equal(enResult.applied, false);
  assert.equal(enResult.reason, 'stale');
  assert.equal(deResult.applied, true);
  assert.equal(deResult.reason, 'applied');
  assert.deepEqual(mounted, ['en', 'de']);
  assert.equal(session.currentLang, 'de');
});
