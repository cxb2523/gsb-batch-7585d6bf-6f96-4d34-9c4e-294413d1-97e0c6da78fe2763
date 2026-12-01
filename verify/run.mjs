/**
 * One-command verification for the chapter race / cache fix.
 *
 *   node verify/run.mjs
 *
 * It bundles the TypeScript verification entry points with the esbuild that
 * ships in the workspace (no extra install) and runs:
 *   1. verify/core-race.test.ts   — pure ChapterSession latest-wins / source
 *      cache / cache-hit tests (node:test)
 *   2. verify/integration.ts     — the REAL initChapterMarkers module driven
 *      by a mock Video.js player, hand-made VTT and controllable fetch
 *
 * Exit code is non-zero if either suite fails.
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, 'dist');
mkdirSync(distDir, { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'warning',
};

console.log('Bundling verification suites with esbuild…');
await build({
  ...common,
  entryPoints: [join(here, 'core-race.test.ts')],
  outfile: join(distDir, 'core-race.test.mjs'),
});
await build({
  ...common,
  entryPoints: [join(here, 'integration.ts')],
  outfile: join(distDir, 'integration.mjs'),
  // The real chapters module pulls in chapterMarkerProgressBar, which evaluates
  // against video.js at import time. The harness uses a mock player, so alias
  // video.js to a tiny stub for the Node bundle (the production build uses the
  // real video.js). Type-only `video.js/dist/types/player` imports are erased.
  alias: { 'video.js': join(here, 'stubs', 'video-js-stub.ts') },
});

function runNode(args, label) {
  console.log(`\n${'='.repeat(72)}\n${label}\n${'='.repeat(72)}`);
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: here });
  if (result.error) {
    console.error(result.error);
    return 1;
  }
  return result.status ?? 1;
}

let exitCode = 0;
exitCode = runNode(['--test', join(distDir, 'core-race.test.mjs')], 'CORE: ChapterSession race + cache tests') || exitCode;
exitCode = runNode([join(distDir, 'integration.mjs')], 'INTEGRATION: real chapters module + mock player + controlled fetch') || exitCode;

console.log(`\nVerification runner finished with exit code ${exitCode}`);
process.exit(exitCode);
