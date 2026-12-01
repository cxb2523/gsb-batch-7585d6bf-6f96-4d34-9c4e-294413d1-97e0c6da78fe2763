/**
 * End-to-end verification of the REAL chapters module
 * (packages/video-player/javascript/modules/chapters/chapters.ts) against a
 * mock Video.js player, hand-authored VTT fixtures and a controllable fetch.
 *
 * Bundle + run (from repo root, uses the installed esbuild):
 *   ./node_modules/.bin/esbuild verify/integration.ts \
 *     --bundle --platform=node --format=esm --outfile=verify/dist/integration.mjs
 *   node verify/dist/integration.mjs
 *
 * Covers acceptance checks A1–A5 through the actual init/subtitle-sync/
 * cleanup wiring:
 *   I1 (A1+A2) rapid en→fr→de subtitle switches with en's fetch resolving
 *      last → final de chapters, exactly one track/label/progress control.
 *   I2 (A3) source switch while old-source fr load is in flight → late old
 *      response never pollutes the new source; new-source fr renders.
 *   I3 (A4) en→fr→en within one source → en fetched once (cache hit).
 *   I4 (A5) manual object / manual VTT URL / auto-generate entries all render.
 */
import { initChapterMarkers } from '../packages/video-player/javascript/modules/chapters/chapters';
import { ControlledFetch, vttResponse, flushAsync } from './controlled-fetch';
import { createMockPlayer, sleep, type MockPlayer } from './mock-player';
import {
  URLS,
  EN_VTT,
  FR_VTT,
  DE_VTT,
  SOURCE_A_BASE_VTT,
  SOURCE_A_FR_VTT,
  SOURCE_B_BASE_VTT,
  SOURCE_B_FR_VTT,
  MANUAL_URL_VTT,
  SIMPLE_AUTO_VTT,
} from './fixtures';

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${name}`, detail === undefined ? '' : JSON.stringify(detail));
  }
}

async function scenario(title: string, fn: () => Promise<void>): Promise<void> {
  console.log(`\n=== ${title} ===`);
  try {
    await fn();
  } catch (error) {
    failed += 1;
    console.error('  ✗ scenario threw:', error);
  }
}

const opts = { imagekitId: 'verify-local' } as never;
const labelsOf = (track: { cues: Array<{ text: string }> }) => track.cues.map((c) => c.text);

async function main(): Promise<void> {
  // ─────────────────────────────────────────────────────────────────────────
  // I1: A1 + A2 — rapid language switches, oldest request returns last
  // ─────────────────────────────────────────────────────────────────────────
  await scenario('I1/A1+A2  rapid en→fr→de, en resolves last (real module wiring)', async () => {
    const fetch = new ControlledFetch();
    const gateEn = fetch.gate('tr=lang-en');
    const gateFr = fetch.gate('tr=lang-fr');
    const gateDe = fetch.gate('tr=lang-de');
    fetch.vttRoute('race/demo.mp4/ik-genchapter.vtt', SOURCE_A_BASE_VTT); // base (last in route order)
    fetch.installGlobal();

    const mp: MockPlayer = createMockPlayer(600);
    mp.addSubtitle('en');
    mp.addSubtitle('fr');
    mp.addSubtitle('de');

    const source = {
      src: URLS.raceVideo,
      chapters: true,
      textTracks: [
        { autoGenerate: true, translations: [{ langCode: 'en' }, { langCode: 'fr' }, { langCode: 'de' }] },
      ],
    };

    await initChapterMarkers(mp.player as never, source as never, opts);
    await sleep(25); // let the deferred change-listener attach + initial sync run

    // Base chapters were mounted on init (the base VTT route returns A-BASE).
    check('auto entry mounts base chapters',
      labelsOf(mp.currentChapterTrack()).join('|') === 'A-BASE Opening|A-BASE Body',
      labelsOf(mp.currentChapterTrack()));
    check('base: exactly one chapter track', mp.chapterTracks().length === 1);
    check('base: one chapter label element', mp.chapterDisplayElements().length === 1);
    check('base: one live progress control', Boolean(mp.liveChapterControl()));
    check('preload started one fetch per translation',
      fetch.countMatching('tr=lang-en') === 1 &&
      fetch.countMatching('tr=lang-fr') === 1 &&
      fetch.countMatching('tr=lang-de') === 1,
      fetch.calls);
    check('subtitle change listener attached once', mp.changeListenerCount() === 1, mp.changeListenerCount());

    // Rapidly select en → fr → de with enough spacing for the 50ms debounce so
    // each switch enters the session; all three share the gated preload loads.
    mp.selectLanguage('en');
    await sleep(85);
    mp.selectLanguage('fr');
    await sleep(85);
    mp.selectLanguage('de');
    await sleep(85);

    // Force completion order: de (newest) first, fr next, en (oldest) last.
    gateDe.resolve(vttResponse(DE_VTT));
    await flushAsync(15);
    gateFr.resolve(vttResponse(FR_VTT));
    await flushAsync(15);
    gateEn.resolve(vttResponse(EN_VTT));
    await flushAsync(40);
    await sleep(20);

    // A1: final chapters are exactly the last-selected language (de).
    const finalTracks = mp.chapterTracks();
    check('A1: exactly one chapters text track after the race', finalTracks.length === 1,
      finalTracks.map((t) => t.cues.length));
    check('A1: final track labels are German (last selection)',
      JSON.stringify(labelsOf(finalTracks[0])) ===
        JSON.stringify(['DE Kapitel Anfang', 'DE Hauptthema', 'DE Kapitel Ende']),
      labelsOf(finalTracks[0]));
    check('A1: no English/French labels leaked into the final track',
      !labelsOf(finalTracks[0]).some((l) => /EN |FR /.test(l)));

    // A2: no residual label / control duplicates.
    check('A2: exactly one control-bar chapter label', mp.chapterDisplayElements().length === 1,
      mp.chapterDisplayElements().length);
    const liveControl = mp.liveChapterControl();
    check('A2: exactly one live ChapterMarkersProgressBarControl',
      Boolean(liveControl) && liveControl!.options.chapters.map((c) => c.label).join('|') ===
        'DE Kapitel Anfang|DE Hauptthema|DE Kapitel Ende',
      mp.controlsCreated.map((c) => ({ disposed: c.disposed, labels: c.options.chapters.map((x) => x.label) })));
    const liveControls = mp.controlsCreated.filter((c) => !c.disposed);
    check('A2: only one progress control is alive (previous ones disposed)', liveControls.length === 1,
      mp.controlsCreated.map((c) => c.disposed));

    // Label display is driven by cuechange and shows the current DE cue.
    mp.fireCueChangeForCurrentChapter(0);
    check('A2: chapter label shows the active German cue', mp.chapterLabelText() === 'DE Kapitel Anfang',
      mp.chapterLabelText());

    // No duplicate fetches from the switches (they reused the in-flight loads).
    check('A1/A4: en/fr/de each fetched exactly once despite switches',
      fetch.countMatching('tr=lang-en') === 1 &&
      fetch.countMatching('tr=lang-fr') === 1 &&
      fetch.countMatching('tr=lang-de') === 1,
      fetch.calls);
    check('no chapter errors logged', mp.logs.error.length === 0, mp.logs.error);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // I2: A3 — source switch invalidates old in-flight loads
  // ─────────────────────────────────────────────────────────────────────────
  await scenario('I2/A3  source switch while old-source fr load is in flight', async () => {
    const fetch = new ControlledFetch();
    const gateAFr = fetch.gate('source-a/video.mp4/ik-genchapter.vtt?tr=lang-fr');
    fetch.vttRoute('source-a/video.mp4/ik-genchapter.vtt', SOURCE_A_BASE_VTT);
    const gateBFr = fetch.gate('source-b/video.mp4/ik-genchapter.vtt?tr=lang-fr');
    fetch.vttRoute('source-b/video.mp4/ik-genchapter.vtt', SOURCE_B_BASE_VTT);
    fetch.installGlobal();

    const mp: MockPlayer = createMockPlayer(600);
    mp.addSubtitle('fr');

    const sourceA = {
      src: URLS.sourceAVideo,
      chapters: true,
      textTracks: [{ autoGenerate: true, translations: [{ langCode: 'fr' }] }],
    };
    await initChapterMarkers(mp.player as never, sourceA as never, opts);
    await sleep(25);

    check('A-source base mounted', labelsOf(mp.currentChapterTrack()).join('|') ===
      'A-BASE Opening|A-BASE Body', labelsOf(mp.currentChapterTrack()));
    check('A-source fr preload request is in flight (1 fetch)',
      fetch.exactCount(URLS.sourceAFr) === 1, fetch.calls);
    check('one change listener on source A', mp.changeListenerCount() === 1);

    // Switch to source B BEFORE A's fr request returns — this is the pollution
    // window from the bug report.
    const sourceB = {
      src: URLS.sourceBVideo,
      chapters: true,
      textTracks: [{ autoGenerate: true, translations: [{ langCode: 'fr' }] }],
    };
    await initChapterMarkers(mp.player as never, sourceB as never, opts);
    await sleep(25);

    check('A3: old subtitle listener removed and new one attached (count=1)',
      mp.changeListenerCount() === 1, mp.changeListenerCount());
    check('B-source base mounted after switch (A UI torn down)',
      labelsOf(mp.currentChapterTrack()).join('|') === 'B-BASE Opening nouvelle source|B-BASE Body nouvelle source',
      labelsOf(mp.currentChapterTrack()));
    check('A3: chapter track count is 1 after source switch', mp.chapterTracks().length === 1);
    check('B-source fr preload started', fetch.exactCount(URLS.sourceBFr) === 1, fetch.calls);

    // The old source-A fr request finally returns with old-source chapters.
    gateAFr.resolve(vttResponse(SOURCE_A_FR_VTT));
    await flushAsync(25);
    await sleep(20);

    check('A3: late old-source response did NOT replace B base chapters',
      labelsOf(mp.currentChapterTrack()).join('|') ===
        'B-BASE Opening nouvelle source|B-BASE Body nouvelle source',
      labelsOf(mp.currentChapterTrack()));
    check('A3: no A-FR label present on the player',
      !mp.chapterTracks().some((t) => labelsOf(t).some((l) => l.includes('A-FR'))));

    // User selects French on the NEW source.
    mp.selectLanguage('fr');
    await sleep(85);
    gateBFr.resolve(vttResponse(SOURCE_B_FR_VTT));
    await flushAsync(40);
    await sleep(20);

    const tracks = mp.chapterTracks();
    check('A3: new source shows exactly one chapter track', tracks.length === 1, tracks.length);
    check('A3: new-source French chapters rendered',
      JSON.stringify(labelsOf(tracks[0])) ===
        JSON.stringify(['B-FR Ouverture nouvelle source', 'B-FR Contenu nouvelle source']),
      labelsOf(tracks[0]));
    check('A3: old-source French chapters never applied',
      !labelsOf(tracks[0]).some((l) => l.includes('A-FR')));
    check('A2/A3: single label element and live control',
      mp.chapterDisplayElements().length === 1 && Boolean(mp.liveChapterControl()));
    mp.fireCueChangeForCurrentChapter(0);
    check('A3: label shows new-source French cue',
      mp.chapterLabelText() === 'B-FR Ouverture nouvelle source', mp.chapterLabelText());

    // Cache binding: old URL fetched once (preload), new URL fetched once;
    // switching to fr on B reused the in-flight B load (no second request).
    check('A3/A4: source A fr fetched exactly once', fetch.exactCount(URLS.sourceAFr) === 1);
    check('A3/A4: source B fr fetched exactly once', fetch.exactCount(URLS.sourceBFr) === 1);
    check('no chapter errors logged', mp.logs.error.length === 0, mp.logs.error);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // I3: A4 — cache hit on switching back within the same source
  // ─────────────────────────────────────────────────────────────────────────
  await scenario('I3/A4  en→fr→en within one source reuses cache', async () => {
    const fetch = new ControlledFetch()
      .vttRoute('tr=lang-en', EN_VTT)
      .vttRoute('tr=lang-fr', FR_VTT)
      .vttRoute('cache/demo.mp4/ik-genchapter.vtt', SOURCE_A_BASE_VTT);
    fetch.installGlobal();

    const mp: MockPlayer = createMockPlayer(600);
    mp.addSubtitle('en');
    mp.addSubtitle('fr');

    const source = {
      src: 'https://chapters.verify.local/cache/demo.mp4',
      chapters: true,
      textTracks: [{ autoGenerate: true, translations: [{ langCode: 'en' }, { langCode: 'fr' }] }],
    };
    await initChapterMarkers(mp.player as never, source as never, opts);
    await sleep(25);

    mp.selectLanguage('en');
    await sleep(85);
    mp.selectLanguage('fr');
    await sleep(85);
    mp.selectLanguage('en'); // switch back — must be a cache hit
    await sleep(85);

    check('A4: en URL fetched exactly once (preload) — switch-back did not refetch',
      fetch.countMatching('tr=lang-en') === 1, fetch.calls);
    check('A4: fr URL fetched exactly once', fetch.countMatching('tr=lang-fr') === 1);
    check('A4: only base+en+fr requests total', fetch.calls.length === 3, fetch.calls);
    check('final chapters are English again',
      JSON.stringify(labelsOf(mp.currentChapterTrack())) ===
        JSON.stringify(['EN Opening Chapter', 'EN Main Topic', 'EN Closing Chapter']),
      labelsOf(mp.currentChapterTrack()));
    check('A2: still exactly one track/label/control',
      mp.chapterTracks().length === 1 &&
      mp.chapterDisplayElements().length === 1 &&
      mp.controlsCreated.filter((c) => !c.disposed).length === 1);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // I4: A5 — the three existing entry behaviors
  // ─────────────────────────────────────────────────────────────────────────
  await scenario('I4/A5  manual VTT URL entry', async () => {
    const fetch = new ControlledFetch().vttRoute('manual/custom-chapters.vtt', MANUAL_URL_VTT);
    fetch.installGlobal();
    const mp: MockPlayer = createMockPlayer(600);

    await initChapterMarkers(
      mp.player as never,
      { src: 'https://chapters.verify.local/manual/video.mp4', chapters: { url: URLS.manualUrlVtt } } as never,
      opts
    );

    check('manual URL: VTT fetched once', fetch.exactCount(URLS.manualUrlVtt) === 1, fetch.calls);
    const track = mp.currentChapterTrack();
    check('manual URL: cues parsed and added',
      JSON.stringify(labelsOf(track)) ===
        JSON.stringify(['URL Entry Chapter One', 'URL Entry Chapter Two']),
      labelsOf(track));
    check('manual URL: one track/label/control',
      mp.chapterTracks().length === 1 &&
      mp.chapterDisplayElements().length === 1 &&
      Boolean(mp.liveChapterControl()));
    mp.fireCueChangeForCurrentChapter(1);
    check('manual URL: label updates on cuechange', mp.chapterLabelText() === 'URL Entry Chapter Two',
      mp.chapterLabelText());
    check('manual URL: no subtitle sync listener (single-language entry)',
      mp.changeListenerCount() === 0, mp.changeListenerCount());
    check('manual URL: control carries parsed chapters',
      mp.liveChapterControl()!.options.chapters.every((c) => c.label.startsWith('URL Entry')));
  });

  await scenario('I4/A5  manual chapter object entry (no fetch)', async () => {
    const fetch = new ControlledFetch(); // no routes: any fetch would 404 and be recorded
    fetch.installGlobal();
    const mp: MockPlayer = createMockPlayer(600);

    await initChapterMarkers(
      mp.player as never,
      {
        src: 'https://chapters.verify.local/manual-object/video.mp4',
        chapters: { 0: 'Introduction', 146: 'Main Content', 302: 'Advanced Topics' },
      } as never,
      opts
    );

    check('manual object: no network fetch at all', fetch.calls.length === 0, fetch.calls);
    const track = mp.currentChapterTrack();
    check('manual object: 3 cues with correct labels', labelsOf(track).join('|') ===
      'Introduction|Main Content|Advanced Topics', labelsOf(track));
    check('manual object: cue times derive end-times from next entry / duration',
      JSON.stringify(track.cues.map((c) => [c.startTime, c.endTime])) ===
        JSON.stringify([[0, 146], [146, 302], [302, 600]]),
      track.cues.map((c) => [c.startTime, c.endTime]));
    check('manual object: progress control receives the markers',
      mp.liveChapterControl()!.options.chapters.length === 3 &&
      mp.liveChapterControl()!.options.chapters[2].endTime === 600);
    check('manual object: one track/label and no sync listener',
      mp.chapterTracks().length === 1 &&
      mp.chapterDisplayElements().length === 1 &&
      mp.changeListenerCount() === 0);
  });

  await scenario('I4/A5  auto-generate entry without translations (baseline)', async () => {
    const fetch = new ControlledFetch().vttRoute('simple/demo.mp4/ik-genchapter.vtt', SIMPLE_AUTO_VTT);
    fetch.installGlobal();
    const mp: MockPlayer = createMockPlayer(120);

    await initChapterMarkers(
      mp.player as never,
      { src: 'https://chapters.verify.local/simple/demo.mp4', chapters: true } as never,
      opts
    );
    await sleep(15);

    check('auto (no translations): base VTT fetched and rendered',
      JSON.stringify(labelsOf(mp.currentChapterTrack())) ===
        JSON.stringify(['Simple Auto Chapter 1', 'Simple Auto Chapter 2']),
      labelsOf(mp.currentChapterTrack()));
    check('auto (no translations): one track/label/control',
      mp.chapterTracks().length === 1 &&
      mp.chapterDisplayElements().length === 1 &&
      Boolean(mp.liveChapterControl()));
    check('auto (no translations): no subtitle sync setup', mp.changeListenerCount() === 0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // I5: source switch tears down the subtitle sync listener and cancels a
  //     pending debounced switch (no late timer can apply old chapters)
  // ─────────────────────────────────────────────────────────────────────────
  await scenario('I5  source change removes sync listener and cancels pending debounce', async () => {
    const fetch = new ControlledFetch()
      .vttRoute('race/demo.mp4/ik-genchapter.vtt', SOURCE_A_BASE_VTT)
      .vttRoute('tr=lang-en', EN_VTT)
      .vttRoute('source-b/manual.mp4/ik-genchapter.vtt', SOURCE_B_BASE_VTT);
    fetch.installGlobal();

    const mp: MockPlayer = createMockPlayer(600);
    mp.addSubtitle('en');

    const sourceA = {
      src: URLS.raceVideo,
      chapters: true,
      textTracks: [{ autoGenerate: true, translations: [{ langCode: 'en' }] }],
    };
    await initChapterMarkers(mp.player as never, sourceA as never, opts);
    await sleep(25);
    check('source A: sync listener attached', mp.changeListenerCount() === 1);

    // Fire an en change whose 50ms debounce is still pending, then switch to a
    // manual-object source immediately (before the debounce fires).
    mp.selectLanguage('en');
    const sourceB = {
      src: 'https://chapters.verify.local/source-b/manual.mp4',
      chapters: { 0: 'B Manual Start', 10: 'B Manual End' },
    };
    await initChapterMarkers(mp.player as never, sourceB as never, opts);
    await sleep(120); // well past the old 50ms debounce window

    check('I5: old subtitle change listener removed after source switch',
      mp.changeListenerCount() === 0, mp.changeListenerCount());
    const tracks = mp.chapterTracks();
    check('I5: only the new manual-object chapters remain',
      tracks.length === 1 && labelsOf(tracks[0]).join('|') === 'B Manual Start|B Manual End',
      tracks.map(labelsOf));
    check('I5: the cancelled debounce never applied the old EN chapters',
      !tracks.some((t) => labelsOf(t).some((l) => l.includes('EN '))));
    check('I5: exactly one label and one live control',
      mp.chapterDisplayElements().length === 1 &&
      mp.controlsCreated.filter((c) => !c.disposed).length === 1);
    check('I5: no chapter errors logged', mp.logs.error.length === 0, mp.logs.error);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // I6: two init calls overlap (metadata wait) — the newer source must win and
  // the stale auto init must never mount its chapters over the new source.
  // ─────────────────────────────────────────────────────────────────────────
  await scenario('I6  overlapping initChapterMarkers calls: newer source generation wins', async () => {
    const fetch = new ControlledFetch()
      .vttRoute('overlap-a/demo.mp4/ik-genchapter.vtt', SOURCE_A_BASE_VTT);
    fetch.installGlobal();

    const mp: MockPlayer = createMockPlayer(600);

    const sourceA = {
      src: 'https://chapters.verify.local/overlap-a/demo.mp4',
      chapters: true,
      textTracks: [{ autoGenerate: true, translations: [{ langCode: 'fr' }] }],
    };
    const sourceB = {
      src: 'https://chapters.verify.local/overlap-b/video.mp4',
      chapters: { 0: 'Overlap B One', 20: 'Overlap B Two' },
    };

    // Fire both inits back-to-back without awaiting the first. The mock
    // readyState() is 1, so both resume from the metadata await as microtasks
    // in call order; A is the stale generation by the time its async URL build
    // settles and B installs its session.
    const initA = initChapterMarkers(mp.player as never, sourceA as never, opts);
    const initB = initChapterMarkers(mp.player as never, sourceB as never, opts);
    await Promise.all([initA, initB]);
    await sleep(30);

    const tracks = mp.chapterTracks();
    check('I6: exactly one chapter track after overlapping inits', tracks.length === 1, tracks.length);
    check('I6: final chapters belong to the newer (manual object) source',
      JSON.stringify(labelsOf(tracks[0])) === JSON.stringify(['Overlap B One', 'Overlap B Two']),
      tracks.map(labelsOf));
    check('I6: manual object cue end-times use the next entry / duration',
      JSON.stringify(tracks[0].cues.map((c) => [c.startTime, c.endTime])) ===
        JSON.stringify([[0, 20], [20, 600]]),
      tracks[0].cues.map((c) => [c.startTime, c.endTime]));
    check('I6: stale auto source never mounted its VTT chapters',
      !tracks.some((t) => labelsOf(t).some((l) => l.includes('A-BASE'))));
    check('I6: single label and single live control',
      mp.chapterDisplayElements().length === 1 &&
      mp.controlsCreated.filter((c) => !c.disposed).length === 1,
      mp.controlsCreated.map((c) => c.disposed));
    check('I6: no errors logged', mp.logs.error.length === 0, mp.logs.error);
  });

  await scenario('entry edge cases: null source and source without chapters', async () => {
    const fetch = new ControlledFetch().vttRoute('', SIMPLE_AUTO_VTT);
    fetch.installGlobal();
    const mp: MockPlayer = createMockPlayer();

    await initChapterMarkers(mp.player as never, null, opts);
    check('null source resolves without throwing and creates no tracks',
      mp.chapterTracks().length === 0 && mp.chapterDisplayElements().length === 0);

    await initChapterMarkers(
      mp.player as never,
      { src: 'https://chapters.verify.local/no-chapters/video.mp4' } as never,
      opts
    );
    check('source without chapters cleans and renders nothing',
      mp.chapterTracks().length === 0 && mp.liveChapterControl() === undefined);
  });

  console.log(`\n────────────────────────────────────────────`);
  console.log(`Verification result: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('Verification harness failed:', error);
  process.exit(1);
});
