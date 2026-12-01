// Noise-print consistency across a derivation chain:
//  - re-learning on any asset supersedes every print on the whole chain
//  - deleting clears the whole chain, and denoise then fails with 409 no_noiseprint
//  - reads resolve the print nearest to the target (derivedFrom walk) and
//    denoise responses report that asset in noisePrint.storedOn
//  - a parallel learn/delete storm always ends in a state equivalent to some
//    serial order: no half-written or orphan files, all chain prints identical
import { freePort } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readWav } from '../server/audio.js';
import { runJob } from '../server/features/spectral-worker.js';

const SR = 48000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klang-noiseprint-chain-'));

// ── server harness ─────────────────────────────────────────────────────────
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
let server, pid;
async function j(method, url, body) {
  const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', 'X-Actor': 'agent:chain-test' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const projectDir = () => path.join(dir, 'data', 'projects', pid);
const printDir = () => path.join(projectDir(), 'noiseprints');
const assetWav = (id) => path.join(projectDir(), 'assets', `${id}.wav`);
const listPrintFiles = async () => fs.existsSync(printDir()) ? fs.readdirSync(printDir()) : [];
const readPrint = async (id) => JSON.parse(await fsp.readFile(path.join(printDir(), `${id}.json`), 'utf8'));

before(async () => {
  server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT, KLANG_DATA: path.join(dir, 'data') }, stdio: 'pipe' });
  for (let i = 0; i < 200; i++) {
    try { await fetch(BASE + '/api'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  pid = (await j('POST', '/api/projects', { name: 'Print chain', sampleRate: SR })).data.id;
});
after(() => { server?.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

// Two unrelated clips with a noise-only first second.
async function importAsset(name, seed) {
  const f = path.join(dir, `${name}.wav`);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=f=800:d=4:sample_rate=48000',
    '-f', 'lavfi', '-i', `anoisesrc=d=4:c=white:a=0.03:r=48000:seed=${seed}`,
    '-filter_complex', '[0]volume=0.5,adelay=1000:all=1[s];[s][1]amix=inputs=2:normalize=0:duration=longest', f]);
  const res = await fetch(`${BASE}/api/projects/${pid}/assets?name=${name}`, { method: 'POST', body: fs.readFileSync(f), headers: { 'Content-Type': 'audio/wav' } });
  assert.equal(res.status, 201);
  return (await res.json()).id;
}
// Spectral attenuate creates a derived asset (derivedFrom → source).
async function derive(aid) {
  const r = await j('POST', `/api/projects/${pid}/assets/${aid}/spectral`, { action: 'attenuate', start: 1.5, end: 1.7, lowHz: 600, highHz: 1000, gainDb: -20, replaceInClips: false });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.asset.id;
}
const learn = (aid, start, end) => j('POST', `/api/projects/${pid}/assets/${aid}/noiseprint`, { start, end });
const drop = (aid) => j('DELETE', `/api/projects/${pid}/assets/${aid}/noiseprint`);
const getPrint = (aid) => j('GET', `/api/projects/${pid}/assets/${aid}/noiseprint`);
const denoise = (aid, body = {}) => j('POST', `/api/projects/${pid}/assets/${aid}/denoise-print`, body);

let A, B, C, X, xProfile;

test('setup: import two unrelated assets and build a chain A → B → C', async () => {
  A = await importAsset('a', 7);
  X = await importAsset('x', 99); // separate tree, must stay untouched
  B = await derive(A);
  C = await derive(B);
  const p = (await j('GET', `/api/projects/${pid}`)).data;
  const byId = Object.fromEntries(p.assets.map((a) => [a.id, a]));
  assert.equal(byId[B].derivedFrom, A);
  assert.equal(byId[C].derivedFrom, B);
  assert.equal(byId[X].derivedFrom, undefined);
});

test('re-learning on A supersedes the print for the whole chain; B denoises with the NEW print', async () => {
  const first = await learn(A, 0, 0.5);
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.noisePrint.storedOn, A);
  // B and C inherit A's print through derivedFrom.
  for (const id of [B, C]) {
    const g = await getPrint(id);
    assert.equal(g.data.noisePrint.storedOn, A);
    assert.equal(g.data.noisePrint.end, 0.5);
  }
  // Re-learn with different parameters on A.
  const second = await learn(A, 0, 0.9);
  assert.equal(second.status, 201);
  const fresh = await readPrint(A);
  assert.equal(fresh.end, 0.9);
  // Every chain member now reads the new profile; no stale 0.5 s print survives.
  for (const id of [A, B, C]) {
    const g = await getPrint(id);
    assert.ok(g.data.noisePrint, `no print for ${id}`);
    assert.equal(g.data.noisePrint.end, 0.9);
    assert.equal(g.data.noisePrint.start, 0);
  }
  // The unrelated tree X is untouched.
  const xBefore = await getPrint(X);
  assert.equal(xBefore.data.noisePrint, null);

  // Denoise B: response must name the asset the used print actually lives on (A), not B.
  const r = await denoise(B, { reductionDb: 18 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.noisePrint.storedOn, A);
  assert.equal(r.data.noisePrint.end, 0.9);
  const derivedWav = assetWav(r.data.asset.id);

  // Reference: run the same denoise worker job directly with the print B resolves to.
  const ref = path.join(dir, 'ref-denoise.wav');
  await runJob({ op: 'denoise', src: assetWav(B), dest: ref, profile: fresh, params: { reductionDb: 18, sensitivity: 5, smoothing: 0.5 } });
  const got = (await readWav(derivedWav)).channels[0];
  const want = (await readWav(ref)).channels[0];
  assert.equal(got.length, want.length);
  let worst = 0;
  for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
  assert.ok(worst < 1e-6, `B was not denoised with the new print (worst sample diff ${worst})`);
});

test('a print learned on B is nearest for B and C, while A keeps its own; storedOn follows the file used', async () => {
  const r = await learn(B, 0.1, 0.8);
  assert.equal(r.status, 201);
  // Chain fan-out: both files now carry the same new profile.
  const pa = await readPrint(A), pb = await readPrint(B);
  assert.deepEqual(pa, pb);
  // Resolution order: B's own file wins for B and C; A still resolves its own.
  assert.equal((await getPrint(B)).data.noisePrint.storedOn, B);
  assert.equal((await getPrint(C)).data.noisePrint.storedOn, B);
  assert.equal((await getPrint(A)).data.noisePrint.storedOn, A);
  // Denoising C reports B — where the used print lives — not the requested asset C.
  const d = await denoise(C, { reductionDb: 12 });
  assert.equal(d.status, 201, JSON.stringify(d.data));
  assert.equal(d.data.noisePrint.storedOn, B);

  // Divergent files (e.g. restored from an older archive): the nearest print
  // along derivedFrom still wins, matching the逐级回溯 semantics.
  const divergent = structuredClone(await readPrint(A));
  divergent.start = 0.2; divergent.end = 0.4; divergent.createdAt = '2020-01-01T00:00:00.000Z';
  await fsp.writeFile(path.join(printDir(), `${B}.json`), JSON.stringify(divergent));
  const gB = await getPrint(B), gC = await getPrint(C), gA = await getPrint(A);
  assert.equal(gB.data.noisePrint.storedOn, B);
  assert.ok(Math.abs(gB.data.noisePrint.end - 0.4) < 1e-6);
  assert.equal(gC.data.noisePrint.storedOn, B);
  assert.ok(Math.abs(gC.data.noisePrint.end - 0.4) < 1e-6);
  assert.equal(gA.data.noisePrint.storedOn, A);
  assert.ok(Math.abs(gA.data.noisePrint.end - 0.8) < 1e-6);
});

test('deleting on any chain member removes every chain print; denoise on A and B returns 409', async () => {
  // Restore the standard same-profile chain state first.
  assert.equal((await learn(A, 0, 0.7)).status, 201);
  assert.ok((await listPrintFiles()).includes(`${B}.json`));
  // A print on the unrelated tree exists and must survive the chain delete.
  assert.equal((await learn(X, 0, 0.6)).status, 201);
  xProfile = await readPrint(X);

  const d = await drop(B); // delete via the descendant, not the owner
  assert.equal(d.status, 204);
  const files = await listPrintFiles();
  assert.ok(!files.some((f) => [A, B, C].includes(f.replace(/\.json$/, ''))), `chain files left: ${files}`);
  assert.ok(!files.some((f) => f.endsWith('.tmp')), 'temp files left behind');
  // The other tree is untouched.
  assert.deepEqual(await readPrint(X), xProfile);

  for (const id of [A, B, C]) assert.equal((await getPrint(id)).data.noisePrint, null);
  for (const id of [A, B]) {
    const r = await denoise(id, {});
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'no_noiseprint');
  }
  // Inline learn via denoise still works and repopulates the chain.
  const inline = await denoise(A, { start: 0, end: 0.5, reductionDb: 10 });
  assert.equal(inline.status, 201, JSON.stringify(inline.data));
  assert.equal(inline.data.noisePrint.learnedNow, true);
  assert.equal((await getPrint(B)).data.noisePrint.end, 0.5);
  // Clean up again for the concurrency rounds.
  assert.equal((await drop(A)).status, 204);
  assert.deepEqual((await listPrintFiles()).filter((x) => !x.startsWith(`${X}.`)), []);
});

test('concurrent learn/delete on the same chain is serial-equivalent: no orphan or half-written files', async () => {
  const assetIds = await (await j('GET', `/api/projects/${pid}`)).data.assets.map((a) => a.id);
  const ranges = [[0, 0.4], [0, 0.6], [0.1, 0.8], [0, 0.9]];
  for (let round = 0; round < 6; round++) {
    const ops = [
      learn(A, ...ranges[round % ranges.length]),
      drop(B),
      learn(C, ...ranges[(round + 1) % ranges.length]),
      drop(A),
      learn(B, ...ranges[(round + 2) % ranges.length]),
    ];
    const settled = await Promise.allSettled(ops);
    for (const s of settled) {
      assert.equal(s.status, 'fulfilled');
      assert.ok(s.value.status === 201 || s.value.status === 204, JSON.stringify(s.value));
    }
    const files = await listPrintFiles();
    // No temp/half-written files, and every remaining file belongs to a real asset.
    assert.ok(files.every((f) => f.endsWith('.json')), `non-json/temp file: ${files}`);
    for (const f of files) assert.ok(assetIds.includes(f.replace(/\.json$/, '')), `orphan print ${f}`);

    const chainFiles = files.filter((f) => [A, B, C].includes(f.replace(/\.json$/, '')));
    if (chainFiles.length === 0) {
      // Serial order ending in delete: every chain read is empty, denoise → 409.
      for (const id of [A, B, C]) assert.equal((await getPrint(id)).data.noisePrint, null);
      assert.equal((await denoise(B, {})).status, 409);
    } else {
      // Serial order ending in learn: all surviving chain files hold the SAME profile,
      // and every chain member reads that profile.
      const profiles = await Promise.all(chainFiles.map((f) => fsp.readFile(path.join(printDir(), f), 'utf8')));
      for (let i = 1; i < profiles.length; i++) assert.equal(profiles[i], profiles[0]);
      const want = JSON.parse(profiles[0]);
      for (const id of [A, B, C]) {
        const g = await getPrint(id);
        assert.ok(g.data.noisePrint, `missing print for ${id}`);
        assert.equal(g.data.noisePrint.start, want.start);
        assert.equal(g.data.noisePrint.end, want.end);
      }
    }
    // The unrelated tree never changes.
    assert.deepEqual(await readPrint(X), xProfile);
  }

  // All-learn storm: the last serial learner's profile is what every file holds.
  await Promise.all([learn(A, 0, 0.45), learn(B, 0, 0.65), learn(C, 0.1, 0.75), learn(A, 0, 0.85)]);
  const files = await listPrintFiles();
  const chainFiles = files.filter((f) => [A, B, C].includes(f.replace(/\.json$/, '')));
  const profiles = await Promise.all(chainFiles.map((f) => fsp.readFile(path.join(printDir(), f), 'utf8')));
  for (let i = 1; i < profiles.length; i++) assert.equal(profiles[i], profiles[0]);
  const ends = [0.45, 0.65, 0.75, 0.85];
  const gotEnd = JSON.parse(profiles[0]).end;
  assert.ok(ends.some((e) => Math.abs(e - gotEnd) < 1e-6), `unexpected end ${gotEnd}`);
  assert.ok(files.every((f) => f.endsWith('.json')));
});

test('MCP noise_reduction reports the chain print it actually used and stays chain-consistent', async () => {
  const mcp = (name, args) => j('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  // Start from a clean chain, then learn on A only: B and C inherit via derivedFrom.
  assert.equal((await drop(A)).status, 204);
  assert.equal((await learn(A, 0, 0.55)).status, 201);
  assert.deepEqual((await listPrintFiles()).filter((f) => [A, B, C].includes(f.replace(/\.json$/, ''))), [`${A}.json`]);
  const r = await mcp('noise_reduction', { projectId: pid, assetId: C, reductionDb: 16 });
  assert.ok(!r.data.result?.isError, JSON.stringify(r.data));
  const body = JSON.parse(r.data.result.content[0].text);
  // C has no print of its own; the one used lives on A, so storedOn must be A — not C.
  assert.equal(body.noisePrint.storedOn, A);
  assert.ok(Math.abs(body.noisePrint.end - 0.55) < 1e-6);
  // MCP learnOnly on B supersedes the whole chain.
  const lo = await mcp('noise_reduction', { projectId: pid, assetId: B, learnOnly: true, start: 0.05, end: 0.6 });
  assert.ok(!lo.data.result?.isError, JSON.stringify(lo.data));
  // All chain members read the new profile; the nearest file wins for storedOn.
  assert.equal((await getPrint(A)).data.noisePrint.storedOn, A);
  assert.equal((await getPrint(B)).data.noisePrint.storedOn, B);
  assert.equal((await getPrint(C)).data.noisePrint.storedOn, B);
  for (const id of [A, B, C]) assert.ok(Math.abs((await getPrint(id)).data.noisePrint.end - 0.6) < 1e-6);
  // REST delete on the descendant clears the chain; MCP denoise without start/end then fails 409.
  assert.equal((await drop(C)).status, 204);
  const blocked = await mcp('noise_reduction', { projectId: pid, assetId: A });
  assert.ok(blocked.data.result?.isError, JSON.stringify(blocked.data));
  assert.match(blocked.data.result.content[0].text, /no_noiseprint/);
});
