# Player continuity / resume verification

This directory contains a dependency-free acceptance harness for the
PlayerScreen fix (quality-switch continuity, stale quality-parse race,
source-scoped resume keys, 95% end clearing).

## What it runs

`verify-player.mjs` uses Node's built-in `node:test` and:

1. Serves the hand-built master/child HLS fixtures from
   `../../test-fixtures/m3u8/` over a local HTTP server.
   `server1/master.m3u8` deliberately responds with a 700 ms delay so the
   stale-parse race (acceptance A2) is reproducible without a real CDN.
2. Imports the **real** framework-agnostic modules used by `PlayerScreen`:
   - `src/player/qualityResolver.ts` — m3u8 parsing +
     `QualityResolutionController` (generation/abort stale-request guard)
   - `src/player/resumeKey.ts` — title+source resume keys and the
     resume/discard decision rules
   - `src/player/seekRestore.ts` — cross-reload seek restoration controller
3. Covers acceptance checks A1–A6:
   - A1: switch at 120 s → reload re-seeks to ~120; fresh-source `0`
     progress events do not move the bar.
   - A2: slow server-1 parse result is dropped after an immediate switch to
     server 2 (both via real HTTP + abort/cleanup and via a late-resolving
     promise that bypasses abort).
   - A3: same title on two servers / episodes gets distinct keys; records
     are stored and read per source; legacy `resume:<title>` records do not
     leak into v2 keys.
   - A4: auto-resume and prompt-confirm paths arm the restore correctly,
     including the master→child parse cascade.
   - A5: position ratio ≥ 0.95 discards the record; tiny/corrupt records
     are ignored.
   - A6: the local master/child playlists parse into resolution-sorted
     options with correctly resolved child URIs (relative, root-absolute,
     absolute).

The `ts-resolve-hooks.mjs` loader hook only adds extensionless `.ts`
resolution for plain Node; the React Native/Metro/Jest toolchain resolves
the imports normally.

## Run

Requires Node ≥ 24 (type stripping is built in). From the repo root:

```sh
npm run verify:player
# or directly:
node --import ./scripts/verify/register-ts-loader.mjs scripts/verify/verify-player.mjs
```

Expected result: `tests 16 / pass 16 / fail 0`.

## Component-level Jest coverage

The actual `PlayerScreen` wiring (real component rendered with
react-test-renderer and mocked native boundaries) is covered by:

- `src/player/__tests__/*.test.ts` — unit tests for the three modules
- `src/screens/__tests__/PlayerScreen.continuity.test.tsx` — drives the real
  button handlers and Video `onLoad/onProgress/onEnd` callbacks for A1–A5,
  including rapid server switching and two-mount source isolation.

Run all Jest tests from the repo root:

```sh
npm test
```

Support mocks live in `../../test-support/` (RN, navigation, video,
in-memory storage). The Jest config is `../../jest.config.js`.
