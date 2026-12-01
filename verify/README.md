# Chapters concurrency & source-bound cache — verification

This directory contains a self-contained verification of the chapter module
fix. It uses **hand-authored local WebVTT fixtures** (`fixtures.ts`) and a
**controllable-delay fetch double** (`controlled-fetch.ts`) — no network, no
real video file and no browser required.

## What was fixed

`packages/video-player/javascript/modules/chapters/`

- `chapter-session.ts` (new): source-scoped chapter cache + latest-request-wins
  arbitration. Every language switch gets a monotonic token; a response is
  mounted only if its switch is still the newest and the session is still bound
  to the current source. UI application is serialized and re-validated.
- `vtt-chapters.ts` (new): framework-free VTT parser + `ChapterMarker` type.
- `cleanup-registry.ts` (new): dependency-free cleanup registry (re-exported
  from `javascript/utils.ts` for backwards compatibility).
- `chapters.ts` (rewritten): one `ChapterSession` per video source, held in a
  per-player `WeakMap` runtime. `initChapterMarkers` resets the runtime on each
  source (`loadstart`): the old session is invalidated (in-flight loads become
  stale and never write the cache or apply), chapter tracks/label/progress
  control and the subtitle `change` listener + debounce timers are torn down.
  Same-source re-selected languages hit the cache / in-flight dedupe.
- `chapterMarkerProgressBar.ts`: parser/types moved to the pure module
  (re-exported), null-safe `duration()` handling.
- `javascript/index.ts`: explicit side-effect import of the component module so
  `ChapterMarkersProgressBarControl` still registers in the bundle.

All three existing entries are preserved: `chapters: true` (auto-generate, with
translation sync), `chapters: { url }` (manual VTT URL) and
`chapters: { [seconds]: title }` (manual object).

## Run

From the repository root (Node ≥ 22 for the direct TypeScript test path; the
runner bundles with the workspace esbuild and runs on the installed Node 24):

```bash
# One command — bundles both suites with the workspace esbuild and runs them:
node verify/run.mjs

# Or run the pure core suite directly on Node 24 (native TS stripping):
node --test verify/core-race.test.ts

# Or bundle/run the integration suite manually (the video.js alias keeps the
# Node bundle free of the real video.js runtime; run.mjs does this for you):
./node_modules/.bin/esbuild verify/integration.ts --bundle --platform=node \
  --format=esm --outfile=verify/dist/integration.mjs \
  --alias:video.js=./verify/stubs/video-js-stub.ts
node verify/dist/integration.mjs
```

`verify/dist/` is generated output (git-ignored via the root `dist` rule? no —
add it if needed; it is disposable).

## Coverage mapped to the task acceptance checks

| Check | Scenario | Where |
| --- | --- | --- |
| A1 | en→fr→de fired back-to-back; gates resolve **de first, fr, en last**; final applied language is `de`; en/fr results are `stale`; only the winning swap reaches `apply` | `core-race.test.ts` test 1; `integration.ts` I1 (real `initChapterMarkers` + simulated subtitle `change` events with the 50 ms debounce) |
| A2 | After the race: exactly one `kind=chapters` remote track, one `.vjs-control-bar-chapter-display` label, one live `ChapterMarkersProgressBarControl` (previous controls disposed); cuechange label shows the current German cue | `integration.ts` I1 |
| A3 | Old source-A `fr` load pending at source switch to B; old gate resolves with A-FR data afterwards; old session cache stays empty, new source cache holds B data; selecting `fr` on B renders B-FR only; A URL fetched once | `core-race.test.ts` test 2; `integration.ts` I2 |
| A4 | en→fr→en in one source: `en` fetch count stays 1 (cache hit); concurrent same-language loads dedupe to one request | `core-race.test.ts` test 3; `integration.ts` I3 |
| A5 | Manual object (no fetch, derived end-times from `duration`), manual VTT URL (fetch + parse + cue/label/control), auto-generate without translations all render; null source / source without chapters are safe | `integration.ts` I4 + edge cases |
| Lifecycle | Source switch while a debounced subtitle switch is pending cancels the timer and removes the `change` listener; no stale apply | `integration.ts` I5 |
| Overlap | Two `initChapterMarkers` calls overlapping during the metadata wait: the stale auto init is retired by session identity and never mounts over the newer manual-object source | `integration.ts` I6 |
| Serialization | A slow earlier `apply` queues behind a newer switch; mounts never interleave and the newest language is final | `core-race.test.ts` test 4 |

The integration harness uses a `MockPlayer` implementing exactly the Video.js
surface touched by the chapter module (`textTracks`/`remoteTextTracks`,
`addRemoteTextTrack`/`removeRemoteTextTrack`, `getChild`/`addChild`, `$`,
`log`, `duration`, `readyState`, `one`, `isDisposed`) plus a minimal DOM shim
(`FakeElement`, class-list/selector semantics, `VTTCue`).
