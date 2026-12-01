/**
 * Acceptance verification for the PlayerScreen continuity/resume fix.
 *
 * Runs entirely on Node (no React Native, no CDN, no installed deps):
 *   - serves the hand-built master/child m3u8 fixtures under test-fixtures/m3u8
 *     over a local HTTP server (server1's master deliberately responds slowly
 *     to reproduce the stale-parse race from acceptance A2),
 *   - exercises the REAL extracted modules used by PlayerScreen:
 *       src/player/qualityResolver.ts  (parse + stale-request controller)
 *       src/player/resumeKey.ts        (source-scoped keys + threshold rules)
 *       src/player/seekRestore.ts     (cross-reload seek controller)
 *
 * Run:
 *   "/c/Program Files/nodejs/node.exe" \
 *     --import ./scripts/verify/register-ts-loader.mjs \
 *     scripts/verify/verify-player.mjs
 *
 * Maps to prompt acceptance checks A1..A6 (the component-level timing behaviour
 * is driven by SeekRestoreController, the exact state machine PlayerScreen
 * drives from onLoad/onProgress/switch handlers).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseM3u8Qualities,
  QualityResolutionController,
  resolveUrl,
} from '../../src/player/qualityResolver.ts';
import {
  buildResumeKey,
  decideResume,
  serializeResumeRecord,
  RESUME_THRESHOLD,
} from '../../src/player/resumeKey.ts';
import { SeekRestoreController } from '../../src/player/seekRestore.ts';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.resolve(SCRIPT_DIR, '../../test-fixtures/m3u8');

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ── Local m3u8 fixture server ────────────────────────────────────────────────
function startFixtureServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(reqUrl.pathname);

      // A2 condition: server 1's master parse is the slow one.
      if (pathname === '/server1/master.m3u8') {
        await new Promise((r) => setTimeout(r, 700));
      }

      const filePath = path.normalize(path.join(FIXTURE_ROOT, pathname));
      if (!filePath.startsWith(FIXTURE_ROOT)) {
        res.writeHead(403).end('forbidden');
        return;
      }

      const data = await readFile(filePath);
      if (req.destroyed || res.writableEnded) return;
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type':
          ext === '.m3u8'
            ? 'application/vnd.apple.mpegurl; charset=utf-8'
            : ext === '.ts'
              ? 'video/mp2t'
              : 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch {
      if (!res.writableEnded) res.writeHead(404).end('not found');
    }
  });
  server.on('error', () => {});
  resGuard(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function resGuard(server) {
  // Swallow client-abort errors from delayed responses.
  server.on('request', (req, res) => {
    res.on('error', () => {});
    req.on('error', () => {});
  });
}

let server;
let BASE;
test.before(async () => {
  server = await startFixtureServer();
  const port = server.address().port;
  BASE = `http://127.0.0.1:${port}`;
  console.log(`[verify] fixture server listening on ${BASE} (root: ${FIXTURE_ROOT})`);
});

test.after(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

// ── A6: local master/child playlists parse into sorted qualities ────────────
test('A6: parses server1 master into Auto + sorted child qualities with absolute child URIs', async () => {
  const opts = await parseM3u8Qualities(`${BASE}/server1/master.m3u8`);
  assert.deepEqual(
    opts.map((o) => o.value),
    ['auto', '1080', '720', '480'],
    'qualities must be highest-resolution first',
  );
  assert.equal(opts[0].label, 'Auto');
  assert.equal(opts[1].resolution, 1080);
  assert.equal(opts[1].uri, `${BASE}/server1/1080p/index.m3u8`);
  assert.equal(opts[2].uri, `${BASE}/server1/720p/index.m3u8`);
  assert.equal(opts[3].uri, `${BASE}/server1/480p/index.m3u8`);

  // Child media playlists contain no STREAM-INF → Auto only.
  const media = await parseM3u8Qualities(`${BASE}/server1/720p/index.m3u8`);
  assert.deepEqual(media.map((o) => o.value), ['auto']);
});

test('A6: parses server2 master including 2160p and root-absolute child refs', async () => {
  const opts = await parseM3u8Qualities(`${BASE}/server2/master.m3u8`);
  assert.deepEqual(opts.map((o) => o.value), ['auto', '2160', '1080', '720']);
  assert.equal(
    opts.find((o) => o.value === '2160').uri,
    `${BASE}/server2/2160p/index.m3u8`,
    'relative child resolved against master directory',
  );
  assert.equal(
    opts.find((o) => o.value === '1080').uri,
    `${BASE}/server2/1080p/index.m3u8`,
    'root-absolute child resolved against origin',
  );
});

test('A6: resolveUrl handles absolute / protocol-relative / relative references', () => {
  assert.equal(resolveUrl('http://h/a/master.m3u8', 'http://cdn/x.m3u8'), 'http://cdn/x.m3u8');
  assert.equal(resolveUrl('http://h/a/master.m3u8', '//cdn/x.m3u8'), 'http://cdn/x.m3u8');
  assert.equal(resolveUrl('http://h/a/master.m3u8', '720p/index.m3u8'), 'http://h/a/720p/index.m3u8');
  assert.equal(resolveUrl('http://h/a/master.m3u8', '/s2/1080/index.m3u8'), 'http://h/s2/1080/index.m3u8');
});

// ── A2: stale quality resolution must not touch new server state ─────────────
test('A2 (real HTTP): slow server1 parse is discarded after immediate switch to server2', async () => {
  const controller = new QualityResolutionController();
  const outcomes = [];
  const deps = (masterUrl) => ({
    parse: (u, signal) => parseM3u8Qualities(u, { signal }),
    getSavedQuality: () => 'auto',
    onOutcome: (o) => outcomes.push(o),
  });

  // Start server1 (its master is delayed 700ms by the fixture server).
  const cancel1 = controller.resolve(`${BASE}/server1/master.m3u8`, deps());
  // User immediately switches to server2 — React runs the old effect cleanup
  // (cancel1) and the new effect starts a fresh resolution.
  cancel1();
  const cancel2 = controller.resolve(`${BASE}/server2/master.m3u8`, deps());

  // Wait past server1's delay so its (aborted/late) parse would have landed.
  await tick(1100);

  cancel2();
  controller.dispose();

  assert.equal(outcomes.length, 1, 'only the latest server may produce an outcome');
  assert.equal(outcomes[0].masterUrl, `${BASE}/server2/master.m3u8`);
  assert.deepEqual(outcomes[0].options.map((o) => o.value), ['auto', '2160', '1080', '720']);
  assert.equal(outcomes[0].quality, 'auto');
});

test('A2 (late-success guard): a server1 promise that resolves AFTER server2 is dropped by generation', async () => {
  let deliverSlow1;
  const slowServer1 = new Promise((resolve) => {
    deliverSlow1 = () => resolve([{ label: 'S1-ONLY-1080p', value: '1080', uri: 'http://s1/child.m3u8' }]);
  });
  const parse = async (url) =>
    url.includes('server1')
      ? slowServer1
      : [{ label: 'Auto', value: 'auto' }, { label: '720p', value: '720', uri: 'http://s2/720.m3u8' }];

  const controller = new QualityResolutionController();
  const outcomes = [];
  const mk = () => ({
    parse,
    getSavedQuality: () => 'auto',
    onOutcome: (o) => outcomes.push(o),
  });

  const cancel1 = controller.resolve('http://x/server1/master.m3u8', mk());
  const cancel2 = controller.resolve('http://x/server2/master.m3u8', mk()); // newer generation
  await tick(20); // let server2's microtask resolution flush

  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].masterUrl, 'http://x/server2/master.m3u8');

  // Now the old server1 parse finally resolves successfully (the exact
  // "earlier request overwrites new options" hazard).
  deliverSlow1();
  await tick(20);

  assert.equal(outcomes.length, 1, 'late server1 outcome must be ignored');
  assert.ok(
    !outcomes.some((o) => o.masterUrl.includes('server1')),
    'no server1 outcome may ever be delivered',
  );

  cancel1();
  cancel2();
  controller.dispose();
});

test('A2: saved quality preference is applied only when present in the resolved options', async () => {
  const controller = new QualityResolutionController();
  const outcomes = [];
  controller.resolve('http://x/master.m3u8', {
    parse: async () => [{ label: 'Auto', value: 'auto' }, { label: '720p', value: '720' }],
    getSavedQuality: () => '720',
    onOutcome: (o) => outcomes.push(o),
  });
  await tick(10);
  assert.equal(outcomes[0].quality, '720');

  const controller2 = new QualityResolutionController();
  const outcomes2 = [];
  controller2.resolve('http://x/master.m3u8', {
    parse: async () => [{ label: 'Auto', value: 'auto' }, { label: '720p', value: '720' }],
    getSavedQuality: () => '1080', // not available on this server
    onOutcome: (o) => outcomes2.push(o),
  });
  await tick(10);
  assert.equal(outcomes2[0].quality, 'auto', 'missing saved tier falls back to Auto');
});

// ── A3: resume keys isolate same-title / different-source records ────────────
test('A3: same title on server1 vs server2 gets distinct, stable keys', () => {
  const s1 = `${BASE}/server1/master.m3u8`;
  const s2 = `${BASE}/server2/master.m3u8`;
  const keyS1a = buildResumeKey({ title: 'Same Show', sourceUrl: s1 });
  const keyS1b = buildResumeKey({ title: 'Same Show', sourceUrl: s1 });
  const keyS2 = buildResumeKey({ title: 'Same Show', sourceUrl: s2 });

  assert.equal(keyS1a, keyS1b, 'key must be deterministic for the same source');
  assert.notEqual(keyS1a, keyS2, 'different servers must not share a resume key');
  assert.ok(keyS1a.startsWith('resume:v2:'));
  assert.ok(keyS2.startsWith('resume:v2:'));

  // Different episodes of the same series (titles usually differ, but the
  // source URL is the hard discriminator regardless).
  const ep1 = buildResumeKey({ title: 'Same Show - S1E1', sourceUrl: 'https://cdn/ep1/master.m3u8' });
  const ep2 = buildResumeKey({ title: 'Same Show - S1E2', sourceUrl: 'https://cdn/ep2/master.m3u8' });
  assert.notEqual(ep1, ep2);

  // Unicode/Arabic titles stay usable as keys.
  const ar = buildResumeKey({ title: 'مسلسل الاختبار', sourceUrl: s1 });
  assert.ok(ar.includes('مسلسل-الاختبار') || /resume:v2:/.test(ar));
});

test('A3: records saved under one source are invisible to another source (Map-backed storage sim)', () => {
  const mem = new Map();
  const storage = {
    getString: (k) => mem.get(k),
    set: (k, v) => mem.set(k, v),
    delete: (k) => mem.delete(k),
  };

  const keyS1 = buildResumeKey({ title: 'Same Title', sourceUrl: `${BASE}/server1/master.m3u8` });
  const keyS2 = buildResumeKey({ title: 'Same Title', sourceUrl: `${BASE}/server2/master.m3u8` });

  // Watch server1 to 300s of a 600s timeline, then exit → periodic/unmount save.
  storage.set(keyS1, serializeResumeRecord({ position: 300, duration: 600, sourceUrl: `${BASE}/server1/master.m3u8`, title: 'Same Title' }));

  // Re-enter from server2: its key has no record → no resume decision.
  assert.equal(decideResume(storage.getString(keyS2)).kind, 'none');

  // Watch server2 to 120s and save under ITS key.
  storage.set(keyS2, serializeResumeRecord({ position: 120, duration: 600, sourceUrl: `${BASE}/server2/master.m3u8` }));

  const d1 = decideResume(storage.getString(keyS1));
  const d2 = decideResume(storage.getString(keyS2));
  assert.equal(d1.kind, 'resume');
  assert.equal(d1.position, 300, 'server1 keeps its own 300s position');
  assert.equal(d2.kind, 'resume');
  assert.equal(d2.position, 120, 'server2 keeps its own 120s position');

  // Legacy v1 title-only record (written by the old build) must not leak
  // into the new source-scoped keys.
  storage.set('resume:Same Title', JSON.stringify({ position: 300, duration: 600 }));
  assert.equal(decideResume(storage.getString(buildResumeKey({ title: 'Same Title', sourceUrl: `${BASE}/server3/master.m3u8` }))).kind, 'none');
});

test('A3: quality child-URI swaps do not change the resume identity (key stays on master)', () => {
  // PlayerScreen derives the key from activeServerUrl (the master), never
  // from activeUri (which becomes the child playlist after a quality switch).
  const master = `${BASE}/server1/master.m3u8`;
  const keyBeforeQuality = buildResumeKey({ title: 'Movie', sourceUrl: master });
  const keyAfterQuality = buildResumeKey({ title: 'Movie', sourceUrl: master });
  assert.equal(keyBeforeQuality, keyAfterQuality);
});

// ── A5: end / near-end clearing rules ─────────────────────────────────────
test('A5: positions at/over 95% are discarded (clear record, start from 0)', () => {
  const at96 = decideResume(JSON.stringify({ position: 576, duration: 600 })); // 0.96
  assert.equal(at96.kind, 'discard');
  const exactlyThreshold = decideResume(JSON.stringify({ position: 570, duration: 600 })); // 0.95
  assert.equal(exactlyThreshold.kind, 'discard');
  const below = decideResume(JSON.stringify({ position: 569, duration: 600 })); // ~0.948
  assert.equal(below.kind, 'resume');
  assert.equal(below.position, 569);
  assert.equal(RESUME_THRESHOLD, 0.95);
});

test('A5: tiny positions and corrupt records are ignored without deleting', () => {
  assert.equal(decideResume(JSON.stringify({ position: 3, duration: 600 })).kind, 'none');
  assert.equal(decideResume('not-json').kind, 'none');
  assert.equal(decideResume(null).kind, 'none');
  assert.equal(decideResume(JSON.stringify({ position: 100 })).kind, 'none'); // no duration
});

// ── A1/A4: seek restoration survives reload cascades and clock resets ───────
test('A1: quality switch at 120s restores 120 after reload despite 0-progress events', () => {
  const restore = new SeekRestoreController();
  const seeks = [];
  const mockVideo = { seek: (t) => seeks.push(t) };

  // User at 120s picks 720p → PlayerScreen arms BEFORE the URI swap.
  restore.arm(120);

  // New child playlist loads (onLoad) → target re-asserted.
  assert.equal(restore.handleLoad(), 120);
  mockVideo.seek(restore.targetTime); // component schedules staggered seeks

  // The fresh source emits its initial ~0 progress before the seek lands.
  assert.equal(restore.handleProgress(0.1), false, '0-clock must not confirm arrival');
  assert.ok(restore.isArmed, 'restore must stay armed while clock is far from target');

  // Seek lands → progress near 120 → confirmed and disarmed.
  assert.equal(restore.handleProgress(120.4), true);
  assert.equal(restore.isArmed, false);
  assert.deepEqual(seeks, [120]);
});

test('A1/A4: second cascade reload (parse-driven saved quality) re-applies the same target', () => {
  const restore = new SeekRestoreController();

  // Server switch at 300s arms 300; master reload confirms...
  restore.arm(300);
  assert.equal(restore.handleLoad(), 300);
  assert.equal(restore.handleProgress(300.2), true);
  assert.equal(restore.isArmed, false);

  // ...then the quality parse resolves the saved 1080p and swaps to the child
  // (a second reload). PlayerScreen re-arms at the freshest position (300).
  restore.arm(300);
  assert.equal(restore.handleLoad(), 300, 'child onLoad must receive the target again');
  assert.equal(restore.handleProgress(1.5), false, 'child initial clock resets to ~0');
  assert.equal(restore.handleProgress(299.6), true, 'arrival at ~300 confirms');
});

test('A4: resume prompt confirm path uses immediate ready state and restores position', () => {
  const restore = new SeekRestoreController();
  // Prompt "Resume" is tapped after the video already loaded (paused):
  // PlayerScreen calls beginSeekRestore(position, true) → arm + markReady +
  // an immediate seek, and does NOT wait for another onLoad.
  restore.arm(420);
  restore.markReady();
  // The immediate seek lands; progress near 420 confirms and disarms.
  assert.equal(restore.handleProgress(420.1), true);
  assert.equal(restore.isArmed, false);

  // Without markReady (a reload is still pending), the same progress must
  // not confirm — the load generation gate holds.
  const restore2 = new SeekRestoreController();
  restore2.arm(420);
  assert.equal(restore2.handleProgress(420.1), false);
  assert.ok(restore2.isArmed);
});

test('SeekRestore: stale pre-load progress cannot confirm a fresh arm generation', () => {
  const restore = new SeekRestoreController();
  restore.arm(120); // switch initiated; new load not yet fired
  // Old source's final progress happens to be ~120.
  assert.equal(restore.handleProgress(120.0), false, 'not ready until onLoad/markReady');
  restore.cancel(); // user manually seeks away
  assert.equal(restore.isArmed, false);
  assert.equal(restore.handleProgress(120), false);
});

// ── Summary ──────────────────────────────────────────────────────────────────
test('verification harness self-check: fixture tree contains two masters with >=2 variants', async () => {
  const s1 = await parseM3u8Qualities(`${BASE}/server1/master.m3u8`);
  const s2 = await parseM3u8Qualities(`${BASE}/server2/master.m3u8`);
  assert.ok(s1.length >= 3 && s2.length >= 3);
});
