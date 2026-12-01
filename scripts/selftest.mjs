#!/usr/bin/env node
/**
 * selftest.mjs - end-to-end checks for the renderer and the animation helpers.
 *
 *   node scripts/selftest.mjs            run everything (about 2 minutes, software WebGL is fine)
 *
 * Uses only Node's built-in test runner, ffmpeg/ffprobe and Chrome. Needs no network and no npm packages.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const render = path.join(here, 'render.mjs');
const smoke = path.join(root, 'templates', 'smoke-test.html');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c3v-selftest-'));
const SIZE = ['--width', '320', '--height', '180'];

const run = (args, opts = {}) => {
  const r = spawnSync(process.execPath, [render, ...args], { encoding: 'utf8', timeout: 180000, ...opts });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const ok = (args) => { const r = run(args); assert.equal(r.code, 0, r.out); return r.out; };
const probe = (file) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,nb_read_frames,width,height,r_frame_rate', '-of', 'json', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const streams = JSON.parse(r.stdout).streams;
  return { video: streams.find((s) => s.codec_type === 'video'), audio: streams.find((s) => s.codec_type === 'audio') };
};
/** Pixel format and colour tags of the first video stream. */
const colorTags = (file) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_space,color_primaries,color_transfer,color_range', '-of', 'json', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { pix_fmt, color_range, color_space, color_transfer, color_primaries } = JSON.parse(r.stdout).streams[0];
  return { pix_fmt, color_range, color_space, color_transfer, color_primaries };
};
const BT709 = { color_range: 'tv', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' };
const hasEncoder = (name) => (spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '').includes(name);
/** Raw RGBA of the first frame (decoding VP9 with libvpx keeps the alpha plane). */
const firstFrameRGBA = (file, w, h, decoder) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', ...(decoder ? ['-c:v', decoder] : []), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, String(r.stderr));
  return (x, y) => [...r.stdout.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
};
const writeScene = (name, html) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'index.html'), html); return path.join(d, 'index.html'); };

test('toolchain doctor passes and lists ffprobe, encoders and drawtext', () => {
  const out = ok(['--doctor']);
  for (const label of ['ffprobe', 'ffmpeg encoder libx264', 'ffmpeg encoder libvpx-vp9', 'ffmpeg encoder prores_ks', 'ffmpeg filter drawtext']) {
    assert.match(out, new RegExp(`^(OK|MISSING \\(optional\\))  ${label} `, 'm'), label);
  }
});

test('doctor fails without libx264 and only warns about optional encoders and drawtext', { skip: process.platform === 'win32' && 'needs a shell-script ffmpeg' }, () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'fake-ffmpeg-'));
  fs.writeFileSync(path.join(dir, 'ffmpeg'), '#!/bin/sh\ncase "$*" in *-encoders*) printf "%s\\n" "$FAKE_ENCODERS";; *-filters*) printf "%s\\n" "$FAKE_FILTERS";; esac\n', { mode: 0o755 });
  const doctor = (encoders) => run(['--doctor'], { env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH, FAKE_ENCODERS: encoders, FAKE_FILTERS: ' .. scale  V->V  Scale' } });

  const x264only = doctor(' V....D libx264              libx264 H.264\n V....D libx264rgb           libx264 H.264 RGB');
  assert.equal(x264only.code, 0, x264only.out);
  assert.match(x264only.out, /^OK  ffmpeg encoder libx264 /m);
  for (const name of ['encoder libvpx-vp9', 'encoder prores_ks', 'filter drawtext']) assert.match(x264only.out, new RegExp(`^MISSING \\(optional\\)  ffmpeg ${name} `, 'm'));
  assert.match(x264only.out, /optional features marked above are unavailable/);

  const none = doctor(' V....D libx264rgb           libx264 H.264 RGB\n VFS... prores_ks_vulkan     Apple ProRes');
  assert.notEqual(none.code, 0, none.out);
  assert.match(none.out, /^MISSING  ffmpeg encoder libx264 /m);
  assert.match(none.out, /^MISSING \(optional\)  ffmpeg encoder prores_ks /m);
  assert.match(none.out, /Toolchain is incomplete/);
});

test('math helpers', async () => {
  const m = await import(pathToFileURL(path.join(root, 'templates', 'starter', 'lib', 'math.js')));
  for (const [name, fn] of Object.entries(m.ease)) { assert.ok(Math.abs(fn(0)) < 1e-9, `${name}(0)`); assert.ok(Math.abs(fn(1) - 1) < 1e-9, `${name}(1)`); }
  assert.equal(m.clamp(-2, 0, 10), 0);
  assert.equal(m.clamp(5, 0, 10), 5);
  assert.equal(m.clamp(15, 10, 0), 10);
  assert.equal(m.remap(5, 0, 10, 100, 200), 150);
  assert.equal(m.remap(-5, 0, 10, 100, 200), 100);
  assert.equal(m.remap(15, 0, 10, 100, 200), 200);
  assert.equal(m.remap(5, 2, 2, 100, 200), 100);
  assert.equal(m.smoothstep(0, 10, -1), 0);
  assert.equal(m.smoothstep(0, 10, 5), 0.5);
  assert.equal(m.smoothstep(0, 10, 12), 1);
  assert.equal(m.smoothstep(2, 2, 2), 1);
  assert.equal(m.smoothstep(2, 2, 1), 0);
  assert.equal(m.seg(0, 1, 2, m.ease.linear), 0);
  assert.equal(m.seg(2, 1, 2, m.ease.linear), 0.5);
  assert.equal(m.seg(9, 1, 2, m.ease.linear), 1);
  assert.equal(m.seg(1, 1, 0, m.ease.linear), 1);
  assert.equal(m.seg(0, 1, 0, m.ease.linear), 0);
  assert.equal(m.seg(1, 1, -2, m.ease.linear), 1);
  assert.deepEqual(m.keys([[0, [0, 10]], [2, [4, 20]]], 1, m.ease.linear), [2, 15]);
  assert.equal(m.keys([[0, 5], [2, 9]], -3), 5);
  assert.equal(m.keys([[0, 5], [2, 9]], 99), 9);
  assert.equal(m.keys([[2, 7]], 0), 7);
  assert.equal(m.keys([[0, 0], [1, 10], [1, 50], [3, 60]], 1, m.ease.linear), 10);
  assert.equal(m.keys([[0, 0], [1, 10], [1, 50], [3, 60]], 2, m.ease.linear), 55);
  assert.equal(m.keys([[1, 10], [1, 50]], 1), 10);
  const startArr = [1, 2, 3];
  const endArr = [4, 5, 6];
  const kf = [[0, startArr], [2, endArr]];
  const outStart = m.keys(kf, -1);
  const outEnd = m.keys(kf, 5);
  assert.deepEqual(outStart, [1, 2, 3]);
  assert.deepEqual(outEnd, [4, 5, 6]);
  assert.notEqual(outStart, startArr);
  assert.notEqual(outEnd, endArr);
  assert.throws(() => m.keys([], 0), /at least one keyframe/);
  const a = m.rng(42), b = m.rng(42);
  for (let i = 0; i < 100; i++) { const v = a(); assert.equal(v, b()); assert.ok(v >= 0 && v < 1); }
  assert.deepEqual(m.audio(1), { rms: 0, low: 0, mid: 0, high: 0 }); // no window.__audio: silence
  globalThis.window = { __audio: { rate: 10, rms: [0, 1], low: [0, 1], mid: [0, 1], high: [0, 1] } };
  assert.equal(m.audio(0.05).rms, 0.5);
  assert.equal(m.audio(99).low, 1);
  globalThis.window = { __audio: { start: 2, rate: 8, rms: [0, 1], low: [0, 1], mid: [0, 1], high: [0, 1] } };
  assert.equal(m.audio(2.0625).rms, 0.5); // the envelope starts at 2 s: audio(t) maps t into it
  assert.equal(m.audio(1).rms, 0); // before the envelope start: the first sample
  assert.equal(m.audio(99).low, 1);
  delete globalThis.window;
});

test('video render: size, fps, frame count', () => {
  const f = path.join(tmp, 'plain.mp4');
  ok([smoke, '--out', f, '--duration', '1', ...SIZE]);
  const { video } = probe(f);
  assert.equal(video.nb_read_frames, '30');
  assert.equal(video.width, 320);
  assert.equal(video.height, 180);
  assert.equal(video.r_frame_rate, '30/1');
  assert.ok(!fs.existsSync(f + '.work'), 'work folder cleaned up');
});

test('MP4 output is converted and tagged as BT.709', () => {
  // Players read untagged HD video as BT.709; converting with ffmpeg's default BT.601 matrix shifted saturated colours.
  const scene = writeScene('bt709', '<!doctype html><body style="margin:0;background:#ff0000"><script>window.__duration=0.2;window.seek=()=>{};window.__ready=true;</script>');
  const f = path.join(tmp, 'bt709.mp4'), fw = path.join(tmp, 'bt709-workers.mp4');
  ok([scene, '--out', f, ...SIZE]);
  ok([scene, '--out', fw, '--workers', '2', ...SIZE]);
  for (const file of [f, fw]) assert.deepEqual(colorTags(file), { pix_fmt: 'yuv420p', ...BT709 }, file);
  // Decoding with the BT.709 matrix must give the red back.
  const d = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-frames:v', '1', '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 });
  assert.equal(d.status, 0, String(d.stderr));
  const px = [...d.stdout.subarray((90 * 320 + 160) * 3, (90 * 320 + 160) * 3 + 3)];
  assert.ok(px[0] > 245 && px[1] < 12 && px[2] < 12, `pure red came back as ${px}`);
});

test('the Blender encode line in references/blender.md writes BT.709 video', () => {
  const md = fs.readFileSync(path.join(root, 'references', 'blender.md'), 'utf8');
  const line = md.split('\n').find((l) => l.startsWith('ffmpeg ') && l.includes('frame_%04d.png'));
  assert.ok(line, 'encode line found');
  const py = fs.readFileSync(path.join(root, 'templates', 'blender', 'render_blender.py'), 'utf8');
  assert.ok(py.includes(line), 'render_blender.py shows the same encode line');
  const dir = fs.mkdtempSync(path.join(tmp, 'blender-'));
  fs.mkdirSync(path.join(dir, 'frames'));
  const g = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=0.1:r=30', path.join(dir, 'frames', 'frame_%04d.png')]);
  assert.equal(g.status, 0, String(g.stderr));
  const args = line.match(/"[^"]*"|\S+/g).slice(1).map((a) => a.replace(/^"|"$/g, ''));
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(colorTags(path.join(dir, 'video.mp4')), { pix_fmt: 'yuv420p', ...BT709 });
});

test('--start/--end renders only that range', () => {
  const f = path.join(tmp, 'range.mp4');
  ok([smoke, '--out', f, '--start', '0.5', '--end', '1', '--fps', '20', ...SIZE]);
  assert.equal(probe(f).video.nb_read_frames, '10');
});

test('--start past the scene end, --end before --start and --end with --duration are reported clearly', () => {
  const scene = writeScene('range-errors', '<!doctype html><script>window.__duration=1;window.seek=()=>{};window.__ready=true;</script>');
  const past = run([scene, '--out', path.join(tmp, 'past.mp4'), '--start', '5', ...SIZE]);
  assert.notEqual(past.code, 0);
  assert.match(past.out, /--start 5s is at or past the end of the scene \(window\.__duration = 1s\)/);
  assert.doesNotMatch(past.out, /Unknown duration/);
  const backwards = run([scene, '--out', path.join(tmp, 'back.mp4'), '--start', '0.8', '--end', '0.5', ...SIZE]);
  assert.notEqual(backwards.code, 0);
  assert.match(backwards.out, /--end \(0\.5s\) must be after --start \(0\.8s\)/);
  const f = path.join(tmp, 'end-and-duration.mp4');
  const both = ok([smoke, '--out', f, '--end', '0.5', '--duration', '2', ...SIZE]);
  assert.match(both, /using --end 0\.5s and ignoring --duration 2s/);
  assert.equal(probe(f).video.nb_read_frames, '15');
});

test('stills whose times round to the same two decimals get different files', () => {
  const d = path.join(tmp, 'stills-close');
  ok([smoke, '--stills', '0.001,0.004,0.5', '--out', d, ...SIZE]);
  assert.deepEqual(fs.readdirSync(d).sort(), ['frame_000.001s.png', 'frame_000.004s.png', 'frame_000.50s.png']);
});

test('progress is printed line by line when stderr is not a terminal', () => {
  const out = ok([smoke, '--out', path.join(tmp, 'progress.mp4'), '--duration', '1', ...SIZE]);
  assert.doesNotMatch(out, /\r/);
  const lines = out.split('\n').filter((l) => /^\s*frame \d+\/30 /.test(l));
  assert.ok(lines.length >= 5 && lines.length <= 11, lines.join('\n'));
  assert.match(lines.at(-1), /frame 30\/30 /);
});

test('--version prints the newest released version from the CHANGELOG', () => {
  const r = run(['--version']);
  assert.equal(r.code, 0, r.out);
  const released = /^## \[(\d+\.\d+\.\d+)\]/m.exec(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'))[1];
  assert.equal(r.out.trim(), released);
});

test('--blur keeps the frame count', () => {
  const f = path.join(tmp, 'blur.mp4');
  ok([smoke, '--out', f, '--duration', '1', '--blur', '4', ...SIZE]);
  assert.equal(probe(f).video.nb_read_frames, '30');
});

test('--workers matches a single-worker render', () => {
  const one = path.join(tmp, 'w1.mp4'), many = path.join(tmp, 'w3.mp4');
  ok([smoke, '--out', one, '--duration', '1', ...SIZE]);
  ok([smoke, '--out', many, '--duration', '1', '--workers', '3', ...SIZE]);
  assert.equal(probe(many).video.nb_read_frames, '30');
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', one, '-i', many, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  const avg = Number(/average:([\d.]+|inf)/.exec(r.stderr)?.[1].replace('inf', '99'));
  assert.ok(avg > 40, `frames differ between worker counts (PSNR ${avg})`);
});

test('stills and contact sheet', () => {
  const d = path.join(tmp, 'stills');
  ok([smoke, '--stills', '0,0.5,1', '--sheet', '--out', d, ...SIZE]);
  assert.deepEqual(fs.readdirSync(d).sort(), ['frame_000.00s.png', 'frame_000.50s.png', 'frame_001.00s.png', 'sheet.png']);
});

test('--sheet labels the stills and is written for a single still too', () => {
  // On Windows drawtext crashed without a font file and the sheet silently lost its labels; one still wrote no sheet.
  const scene = writeScene('sheet-white', '<!doctype html><body style="margin:0;background:#fff"><script>window.__duration=1;window.seek=()=>{};window.__ready=true;</script>');
  const labelled = (file, w, h) => {
    const px = firstFrameRGBA(file, w, h);
    let dark = 0;
    for (let y = 9; y < 20; y++) for (let x = 9; x < 30; x++) dark += px(x, y)[0] < 200;
    return dark > 20;
  };
  const two = path.join(tmp, 'sheet-two');
  ok([scene, '--stills', '0,0.5', '--sheet', '--out', two, ...SIZE]);
  assert.ok(labelled(path.join(two, 'sheet.png'), 640, 180), 'no time label box on a two-still sheet');

  const d = path.join(tmp, 'sheet-one');
  const out = ok([scene, '--stills', '0.5', '--sheet', '--out', d, ...SIZE]);
  assert.doesNotMatch(out, /without time labels/);
  assert.deepEqual(fs.readdirSync(d).sort(), ['frame_000.50s.png', 'sheet.png']);
  assert.ok(labelled(path.join(d, 'sheet.png'), 320, 180), 'no time label box on a one-still sheet');
  assert.ok(firstFrameRGBA(path.join(d, 'sheet.png'), 320, 180)(300, 160)[0] > 250, 'rest of the cell is the white still');
});

test('--alpha writes a transparent WebM', { skip: !hasEncoder('libvpx-vp9') }, () => {
  const f = path.join(tmp, 'alpha.webm');
  ok([smoke, '--out', f, '--duration', '0.5', '--alpha', '--query', 'alpha', ...SIZE]);
  const px = firstFrameRGBA(f, 320, 180, 'libvpx-vp9');
  assert.equal(px(2, 2)[3], 0, 'corner is transparent');
  assert.equal(px(160, 90)[3], 255, 'centre of the cube is opaque');
  assert.deepEqual(colorTags(f), { pix_fmt: 'yuv420p', ...BT709 }); // VP9 keeps alpha in a side stream, so ffprobe shows yuv420p
});

test('--alpha writes a transparent ProRes 4444 .mov tagged BT.709', { skip: !hasEncoder('prores_ks') }, () => {
  const f = path.join(tmp, 'alpha.mov');
  ok([smoke, '--out', f, '--duration', '0.5', '--alpha', '--query', 'alpha', ...SIZE]);
  const px = firstFrameRGBA(f, 320, 180);
  assert.equal(px(2, 2)[3], 0, 'corner is transparent');
  assert.equal(px(160, 90)[3], 255, 'centre of the cube is opaque');
  const { pix_fmt, color_range, ...tags } = colorTags(f);
  assert.match(pix_fmt, /^yuva444p/); // the ProRes decoder reports 10 or 12 bit depending on the ffmpeg version
  assert.ok(color_range === 'tv' || color_range === undefined, color_range); // ProRes is always limited range; ffmpeg 6 does not report it
  assert.deepEqual(tags, { color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' });
});

test('starter --alpha --query alpha preserves transparent background', () => {
  const starter = path.join(tmp, 'starter-alpha');
  fs.cpSync(path.join(root, 'templates', 'starter'), starter, { recursive: true });
  const outDir = path.join(tmp, 'starter-alpha-stills');
  ok([path.join(starter, 'index.html'), '--stills', '3', '--alpha', '--query', 'alpha', '--out', outDir, ...SIZE]);
  const px = firstFrameRGBA(path.join(outDir, 'frame_003.00s.png'), 320, 180);
  assert.equal(px(2, 2)[3], 0, 'corner is transparent');
  assert.equal(px(160, 90)[3], 255, 'centre of the hero is opaque');
});

test('--alpha rejects an mp4 output', () => {
  const r = run([smoke, '--out', path.join(tmp, 'x.mp4'), '--alpha', ...SIZE]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /webm|mov/);
});

test('too-short viewports are rejected instead of hanging', () => {
  const r = run([smoke, '--out', path.join(tmp, 'tiny.mp4'), '--width', '320', '--height', '120']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /at least 160/);
});

test('CLI validates numeric and enum options and supports --flag=value', () => {
  const cases = [
    [['--width=320', '--height=120'], /at least 160/],
    [['--width', 'abc'], /--width must be a finite number/],
    [['--width', '0'], /--width must be at least 2/],
    [['--fps', '0'], /--fps must be greater than 0/],
    [['--scale', '-1'], /--scale must be greater than 0/],
    [['--blur', '0'], /--blur must be at least 1/],
    [['--shutter', '0'], /--shutter must be greater than 0/],
    [['--workers', 'abc'], /--workers must be a finite number/],
    [['--timeout', 'abc'], /--timeout must be a finite number/],
    [['--crf', '99'], /--crf must be at most 51/],
    [['--duration', '0'], /--duration must be greater than 0/],
    [['--gl', 'vulkan'], /--gl must be one of/],
    [['--stills', '0,,2'], /--stills must be/],
    [['--check', '--stills', '0'], /--check cannot be combined with --stills/],
    [['--size', 'unknown'], /--size must be one of/],
    [['--size', '0x360'], /--size dimensions must be at least 2/],
    [['--size', '320x120'], /at least 160/],
    [['--size', '321x180'], /even numbers/],
    [['--widht', '1280'], /Unknown option --widht \(did you mean --width\?\)/],
    [['--not-a-flag'], /Unknown option --not-a-flag/],
  ];
  for (const [args, pattern] of cases) {
    const r = run([smoke, ...args]);
    assert.notEqual(r.code, 0, args.join(' '));
    assert.match(r.out, pattern, args.join(' '));
  }
  const badChrome = run(['--doctor'], { env: { ...process.env, CHROME_PATH: path.join(tmp, 'missing-chrome.exe') } });
  assert.notEqual(badChrome.code, 0);
  assert.match(badChrome.out, /CHROME_PATH does not exist/);
});

test('switches before the scene path do not swallow it; a missing scene fails', () => {
  // --check / --verbose / --sheet take no value, so the next argument is still the scene
  assert.match(ok(['--check', smoke, ...SIZE]), /OK\s+Contract:/);
  assert.match(ok(['--verbose', '--check', smoke, ...SIZE]), /OK\s+Contract:/);
  const d = path.join(tmp, 'switch-first');
  ok(['--sheet', smoke, '--stills', '0,0.5', '--out', d, ...SIZE]);
  assert.ok(fs.existsSync(path.join(d, 'sheet.png')), 'sheet.png written');
  for (const args of [[], ['--check'], ['--alpha', '--out', path.join(tmp, 'x.webm')], ['--out', path.join(tmp, 'x.mp4')]]) {
    const r = run(args);
    assert.notEqual(r.code, 0, args.join(' ') || '(no arguments)');
    assert.match(r.out, /no scene file given/, args.join(' ') || '(no arguments)');
  }
  const help = run(['--help']);
  assert.equal(help.code, 0, help.out);
  assert.match(help.out, /Usage/);
  // Every flag the parser accepts is documented, so none is left accepted but unused.
  const src = fs.readFileSync(render, 'utf8');
  const known = [...src.match(/const KNOWN_FLAGS = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(known.length > 20, 'KNOWN_FLAGS parsed');
  for (const flag of known) assert.match(help.out, new RegExp(`--${flag}(?![\\w-])`), `--${flag} is in --help`);
  const cache = run([smoke, '--cache', '--check', ...SIZE]); // the cache is on by default; --cache was accepted and ignored
  assert.notEqual(cache.code, 0);
  assert.match(cache.out, /Unknown option --cache\b/);
});

test('--size presets and WxH set output dimensions and allow --width/--height overrides', () => {
  const checks = [
    [['--size', '400x200'], 400, 200],
    [['--size', '720p'], 1280, 720],
    [['--size', 'vertical', '--width', '360'], 360, 1920],
  ];
  for (const [idx, [args, ew, eh]] of checks.entries()) {
    const outDir = path.join(tmp, `size-${idx}`);
    ok([smoke, '--stills', '0', '--out', outDir, ...args]);
    const png = fs.readFileSync(path.join(outDir, 'frame_000.00s.png'));
    assert.equal(png.readUInt32BE(16), ew, args.join(' '));
    assert.equal(png.readUInt32BE(20), eh, args.join(' '));
  }
});

test('--serve validates --port and reports EADDRINUSE cleanly', async () => {
  for (const bad of ['abc', '-1', '70000']) {
    const r = run([smoke, '--serve', '--port', bad]);
    assert.notEqual(r.code, 0, bad);
    assert.match(r.out, /--port must be an integer/, bad);
  }
  const { createServer } = await import('node:http');
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  try {
    const busyPort = blocker.address().port;
    const r = run([smoke, '--serve', '--port', String(busyPort)]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /already in use/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('--serve serves media MIME types and HTTP Range requests', async () => {
  const dir = path.join(tmp, 'serve-range');
  fs.mkdirSync(dir, { recursive: true });
  const scene = path.join(dir, 'index.html');
  fs.writeFileSync(scene, '<!doctype html><h1>ok</h1>');
  fs.writeFileSync(path.join(dir, 'clip.mp4'), '0123456789');
  fs.writeFileSync(path.join(dir, 'mesh.bin'), 'abcd');
  const srv = spawn(process.execPath, [render, scene, '--serve', '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('serve did not print URL')), 10000);
      srv.stdout.on('data', (d) => {
        buf += d;
        const m = /http:\/\/localhost:(\d+)\//.exec(buf);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      srv.on('exit', (c) => { clearTimeout(timer); reject(new Error(`serve exited ${c}`)); });
    });
    const full = await fetch(`http://127.0.0.1:${port}/clip.mp4`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(await full.text(), '0123456789');

    const part = await fetch(`http://127.0.0.1:${port}/clip.mp4`, { headers: { Range: 'bytes=2-5' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await part.text(), '2345');

    const oob = await fetch(`http://127.0.0.1:${port}/clip.mp4`, { headers: { Range: 'bytes=99-' } });
    assert.equal(oob.status, 416);
    assert.equal(oob.headers.get('content-range'), 'bytes */10');

    const bin = await fetch(`http://127.0.0.1:${port}/mesh.bin`);
    assert.equal(bin.status, 200);
    assert.equal(bin.headers.get('content-type'), 'application/octet-stream');
  } finally {
    srv.kill();
    await new Promise((resolve) => srv.once('exit', resolve));
  }
});

test('--check verifies valid scenes and fails on contract or page errors', () => {
  const good = ok([smoke, '--check', ...SIZE]);
  assert.match(good, /OK\s+WebGL:/);
  assert.match(good, /OK\s+Contract:/);
  assert.match(good, /OK\s+No page errors/);

  const noSeek = writeScene('check-no-seek', '<!doctype html><script>window.__duration=1;window.__ready=true;</script>');
  const r1 = run([noSeek, '--check', ...SIZE]);
  assert.notEqual(r1.code, 0);
  assert.match(r1.out, /window\.seek/);

  const throwsInSeek = writeScene('check-throw', '<!doctype html><script>window.__duration=1;window.seek=(t)=>{if(t>0)throw new Error("boom")};window.__ready=true;</script>');
  const r2 = run([throwsInSeek, '--check', ...SIZE]);
  assert.notEqual(r2.code, 0);
  assert.match(r2.out, /boom/);

  const logsErr = writeScene('check-console-err', '<!doctype html><script>console.error("bad asset");window.__duration=1;window.seek=()=>{};window.__ready=true;</script>');
  const r3 = run([logsErr, '--check', ...SIZE]);
  assert.notEqual(r3.code, 0);
  assert.match(r3.out, /bad asset/);
});

test('page errors during a render exit non-zero unless --allow-errors', () => {
  // Errors thrown outside seek() and console.error do not stop the render, so they used to pass silently.
  const scene = writeScene('render-errors', `<!doctype html><meta charset=utf-8><body style="margin:0"><canvas id=c></canvas><script>
    const c = document.getElementById('c'); c.width = innerWidth; c.height = innerHeight; const g = c.getContext('2d');
    window.__duration = 1;
    window.seek = (t) => {
      g.fillStyle = '#08f'; g.fillRect(0, 0, c.width, c.height);
      if (t >= 0.5 && !window.__failed) { window.__failed = true; console.error('texture missing'); setTimeout(() => { throw new Error('async boom'); }); }
    };
    window.seek(0); window.__ready = true;</script>`);
  const f = path.join(tmp, 'errors.mp4');
  const r = run([scene, '--out', f, ...SIZE]);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /reported 2 error\(s\) during the render/);
  assert.match(r.out, /texture missing/);
  assert.match(r.out, /async boom/);
  assert.match(r.out, /--allow-errors/);
  assert.ok(fs.existsSync(f), 'the video is still written');
  assert.equal(probe(f).video.nb_read_frames, '30');

  const allowed = run([scene, '--out', path.join(tmp, 'errors-allowed.mp4'), '--allow-errors', ...SIZE]);
  assert.equal(allowed.code, 0, allowed.out);
  assert.match(allowed.out, /Warning: the scene reported 2 error/);

  const d = path.join(tmp, 'errors-stills');
  const s = run([scene, '--stills', '0,0.6', '--out', d, ...SIZE]);
  assert.notEqual(s.code, 0, s.out);
  assert.match(s.out, /texture missing/);
  assert.ok(fs.existsSync(path.join(d, 'frame_000.60s.png')), 'stills are still written');
  ok([scene, '--stills', '0,0.6', '--out', path.join(tmp, 'errors-stills-ok'), '--allow-errors', ...SIZE]);
  ok([scene, '--stills', '0.2', '--out', path.join(tmp, 'errors-stills-clean'), ...SIZE]); // no error before t = 0.5
});

test('--audio: the envelope follows --start, reaches every worker and the track is muxed in sync', () => {
  const wav = path.join(tmp, 'a.wav');
  // 4 s: quiet, loud, quiet, loud — one second each, so the loudness at t identifies the second.
  const g = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-f', 'lavfi', '-i', 'sine=f=440:d=1',
    '-filter_complex', '[0]atrim=0:1[q0];[0]atrim=1:2[q1];[q0][1][q1][1]concat=n=4:v=0:a=1', wav]);
  assert.equal(g.status, 0, String(g.stderr));
  // The bar height is the envelope level at t, read the way audio(t) in lib/math.js reads it.
  const scene = writeScene('audio', `<!doctype html><meta charset=utf-8><body style="margin:0"><canvas id=c></canvas><script>
    const c = document.getElementById('c'); c.width = innerWidth; c.height = innerHeight; const g = c.getContext('2d');
    window.__duration = 4;
    window.seek = (t) => { const A = window.__audio; const lvl = A ? A.rms[Math.min(A.rms.length - 1, Math.max(0, Math.floor((t - (A.start || 0)) * A.rate)))] : 0.5;
      g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height * lvl); };
    console.log('envelope start=' + (window.__audio && window.__audio.start) + ' samples=' + (window.__audio && window.__audio.rms.length));
    window.seek(0); window.__ready = true;</script>`);
  // Full range: the envelope starts at 0 and the first frame sits in the quiet first second.
  const f = path.join(tmp, 'audio.mp4');
  const full = ok([scene, '--out', f, '--audio', wav, '--verbose', ...SIZE]);
  assert.match(full, /envelope start=0 samples=240/); // the 4 s track at 60 samples/s
  assert.ok(probe(f).audio, 'audio stream present');
  assert.equal(firstFrameRGBA(f, 320, 180)(160, 5)[0], 0, 'silent start: nothing drawn');
  // --start 1: the envelope starts at 1 s and the first frame lands on the loud second.
  const g2 = path.join(tmp, 'audio_start1.mp4');
  const started = ok([scene, '--out', g2, '--audio', wav, '--start', '1', '--verbose', ...SIZE]);
  assert.match(started, /envelope start=1 samples=180/); // the 3 s of the track from 1 s on
  assert.ok(firstFrameRGBA(g2, 320, 180)(160, 5)[0] > 200, 'starting at 1 s lands on the loud part');
  // --start 2: the first frame is back in a quiet second — the envelope follows the render range.
  const g3 = path.join(tmp, 'audio_start2.mp4');
  ok([scene, '--out', g3, '--audio', wav, '--start', '2', ...SIZE]);
  assert.equal(firstFrameRGBA(g3, 320, 180)(160, 5)[0], 0, 'starting at 2 s lands on the quiet part');
  // --workers: every Chrome instance is handed the same aligned envelope.
  const w = path.join(tmp, 'audio_workers.mp4');
  const workers = ok([scene, '--out', w, '--audio', wav, '--start', '1', '--end', '2', '--workers', '3', '--verbose', ...SIZE]);
  assert.ok((workers.match(/envelope start=1 samples=120/g) || []).length >= 3, 'each worker logged the same envelope');
  assert.ok(firstFrameRGBA(w, 320, 180)(160, 5)[0] > 200, 'the worker render also starts on the loud part');
});

test('--audio: a short track, a --start past the track and an undecodable file are reported clearly', () => {
  const scene = writeScene('audio-errors', '<!doctype html><script>window.__duration=10;window.seek=()=>{};window.__ready=true;</script>');
  const wav = path.join(tmp, 'short.wav');
  const g = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=2', wav]);
  assert.equal(g.status, 0, String(g.stderr));
  // --start beyond the end of the track: a clear error, not a silently empty envelope.
  const past = run([scene, '--out', path.join(tmp, 'past-audio.mp4'), '--audio', wav, '--start', '5', ...SIZE]);
  assert.notEqual(past.code, 0, past.out);
  assert.match(past.out, /--start 5s is at or past the end of the audio file/);
  // A track shorter than the rendered range: a warning, and the video is cut to the audio.
  const short = path.join(tmp, 'short-audio.mp4');
  const out = ok([scene, '--out', short, '--audio', wav, '--duration', '4', ...SIZE]);
  assert.match(out, /the audio file ends at 2\.\d\ds, before the end of the rendered range \(4\.00s\)/);
  assert.ok(Number(probe(short).video.nb_read_frames) < 120, 'the video is cut to the audio length');
  // A file that is not audio at all: the decode failure is named.
  const garbage = path.join(tmp, 'not-audio.mp3');
  fs.writeFileSync(garbage, 'this is not an audio file');
  const bad = run([scene, '--out', path.join(tmp, 'bad-audio.mp4'), '--audio', garbage, ...SIZE]);
  assert.notEqual(bad.code, 0, bad.out);
  assert.match(bad.out, /could not decode/);
});

test('--audio: stills read the track at the still time and the smoke test takes --audio', () => {
  const wav = path.join(tmp, 'stills.wav');
  // 1 s of silence followed by 1 s of a loud tone
  const g = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-f', 'lavfi', '-i', 'sine=f=440:d=1',
    '-filter_complex', '[0]atrim=0:1[s];[s][1]concat=n=2:v=0:a=1', wav]);
  assert.equal(g.status, 0, String(g.stderr));
  const scene = writeScene('audio-stills', `<!doctype html><meta charset=utf-8><body style="margin:0"><canvas id=c></canvas><script>
    const c = document.getElementById('c'); c.width = innerWidth; c.height = innerHeight; const g = c.getContext('2d');
    window.__duration = 2;
    window.seek = (t) => { const A = window.__audio; const lvl = A ? A.rms[Math.min(A.rms.length - 1, Math.max(0, Math.floor((t - (A.start || 0)) * A.rate)))] : 0.5;
      g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height * lvl); };
    console.log('envelope start=' + (window.__audio && window.__audio.start));
    window.seek(0); window.__ready = true;</script>`);
  const d = path.join(tmp, 'audio-stills-out');
  const out = ok([scene, '--stills', '0.5,1.5', '--audio', wav, '--out', d, '--verbose', ...SIZE]);
  assert.match(out, /envelope start=0/); // still times are on the scene timeline: a still at t reads the track at t
  const topPixel = (name) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-i', path.join(d, name), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 26 }); assert.equal(r.status, 0, String(r.stderr)); return r.stdout[(5 * 320 + 160) * 4]; };
  assert.equal(topPixel('frame_000.50s.png'), 0, 'the still at 0.5 s sits in the quiet second');
  assert.ok(topPixel('frame_001.50s.png') > 200, 'the still at 1.5 s sits in the loud second');
  // --start does not combine with --stills: it is ignored with a warning, not added to the still time.
  const ignored = ok([scene, '--stills', '0.5', '--start', '1', '--audio', wav, '--out', path.join(tmp, 'audio-stills-start'), ...SIZE]);
  assert.match(ignored, /--start is ignored with --stills/);
  // The smoke-test scene tints its background with the envelope level at t and logs the envelope's origin,
  // so the alignment shows up in the page log and in the pixels of the first frame.
  const f = path.join(tmp, 'smoke-audio.mp4');
  const loud = ok([smoke, '--out', f, '--audio', wav, '--start', '1', '--duration', '1', '--verbose', ...SIZE]);
  assert.match(loud, /audio envelope: start=1 /);
  assert.ok(probe(f).audio, 'audio stream present');
  assert.ok(firstFrameRGBA(f, 320, 180)(2, 2)[0] > 100, 'first frame at 1 s shows the loud second');
  const quiet = path.join(tmp, 'smoke-audio-quiet.mp4');
  ok([smoke, '--out', quiet, '--audio', wav, '--duration', '1', ...SIZE]);
  assert.ok(firstFrameRGBA(quiet, 320, 180)(2, 2)[0] < 40, 'first frame at 0 s sits in the quiet second');
});

test('remote files are cached, so a second render works offline', async () => {
  // The "CDN" runs in its own process: spawnSync below blocks this one's event loop, so it could not answer requests.
  const remote = spawn(process.execPath, ['-e', `require('http').createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }); r.end("export const color = '#ff8800';"); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = Number(await new Promise((res) => remote.stdout.once('data', res)));
  const scene = writeScene('cdn', `<!doctype html><meta charset=utf-8><body style="margin:0"><canvas id=c></canvas><script type=module>
    import { color } from 'http://127.0.0.1:${port}/lib.js';
    const c = document.getElementById('c'); c.width = innerWidth; c.height = innerHeight; const g = c.getContext('2d');
    window.__duration = 1; window.seek = () => { g.fillStyle = color; g.fillRect(0, 0, c.width, c.height); };
    window.seek(0); window.__ready = true;</script>`);
  const cacheDir = path.join(tmp, 'cache');
  const args = (name) => [scene, '--out', path.join(tmp, name), '--duration', '0.2', '--cache-dir', cacheDir, ...SIZE];
  ok(args('cdn1.mp4'));
  assert.ok(fs.readdirSync(cacheDir).length >= 2, 'cache populated');
  remote.kill();
  await new Promise((res) => remote.once('exit', res));
  ok(args('cdn2.mp4')); // remote is gone now
  const r = run([scene, '--out', path.join(tmp, 'cdn3.mp4'), '--duration', '0.2', '--no-cache', '--timeout', '3', ...SIZE]);
  assert.notEqual(r.code, 0, 'without the cache the render fails');
  assert.match(r.out, /load failed/);
  const px = firstFrameRGBA(path.join(tmp, 'cdn2.mp4'), 320, 180);
  assert.ok(px(160, 90)[0] > 200 && px(160, 90)[2] < 60, 'orange from the cached module');
});

test('concurrent remote cache writes leave no temp files and work offline', async () => {
  const remote = spawn(process.execPath, ['-e', `require('http').createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }); r.end("export const label = 'cached-ok';"); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = Number(await new Promise((res) => remote.stdout.once('data', res)));
  try {
    const scene = writeScene('cdn-race', `<!doctype html><meta charset=utf-8><body style="margin:0"><canvas id=c></canvas><script type=module>
      import { label } from 'http://127.0.0.1:${port}/mod.js';
      const c = document.getElementById('c'); c.width = innerWidth; c.height = innerHeight; const g = c.getContext('2d');
      window.__duration = 0.2; window.seek = () => { g.fillStyle = label === 'cached-ok' ? '#00cc66' : '#ff0000'; g.fillRect(0, 0, c.width, c.height); };
      window.seek(0); window.__ready = true;</script>`);
    const cacheDir = path.join(tmp, 'cache-race');
    const runAsync = (args) => new Promise((resolve) => {
      const p = spawn(process.execPath, [render, ...args], { encoding: 'utf8' });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { out += d; });
      p.on('close', (code) => resolve({ code, out }));
    });
    const results = await Promise.all([
      runAsync([scene, '--stills', '0', '--out', path.join(tmp, 'race1'), '--cache-dir', cacheDir, ...SIZE]),
      runAsync([scene, '--stills', '0', '--out', path.join(tmp, 'race2'), '--cache-dir', cacheDir, ...SIZE]),
    ]);
    for (const r of results) assert.equal(r.code, 0, r.out);
    const files = fs.readdirSync(cacheDir);
    assert.equal(files.filter((f) => f.endsWith('.tmp')).length, 0, 'no leftover temp files');
    assert.ok(files.some((f) => f.endsWith('.bin')) && files.some((f) => f.endsWith('.json')), 'cache populated');
  } finally {
    remote.kill();
    await new Promise((res) => remote.once('exit', res));
  }
  const offline = run([path.join(tmp, 'cdn-race', 'index.html'), '--stills', '0', '--out', path.join(tmp, 'race-offline'), '--cache-dir', path.join(tmp, 'cache-race'), ...SIZE]);
  assert.equal(offline.code, 0, offline.out);
});

test('the starter and the examples render without any network request (vendored Three.js)', () => {
  // Every remote response would be written to the cache folder, and every failed one printed as "load failed",
  // so an empty cache folder and a clean log mean the page never left 127.0.0.1.
  const starter = path.join(tmp, 'starter');
  fs.cpSync(path.join(root, 'templates', 'starter'), starter, { recursive: true }); // the way users copy it
  const scenes = [[path.join(starter, 'index.html')],
    ...['title-reveal', 'product-turntable', 'fly-through', 'audio-reactive'].map((n) => [path.join(root, 'examples', n, 'index.html'), '--root', root])];
  for (const [scene, ...extra] of scenes) {
    const cacheDir = fs.mkdtempSync(path.join(tmp, 'nocache-'));
    const f = path.join(fs.mkdtempSync(path.join(tmp, 'offline-')), 'v.mp4');
    const out = ok([scene, ...extra, '--out', f, '--start', '3', '--end', '3.1', '--cache-dir', cacheDir, ...SIZE]);
    assert.doesNotMatch(out, /load failed|page error/, scene);
    assert.deepEqual(fs.readdirSync(cacheDir), [], `${scene} fetched something from the network`);
    const px = firstFrameRGBA(f, 320, 180);
    let lit = 0;
    for (let y = 0; y < 180; y += 6) for (let x = 0; x < 320; x += 6) lit += px(x, y).slice(0, 3).some((v) => v > 60);
    assert.ok(lit > 20, `${scene} rendered an (almost) black frame`);
  }
});

test('an example copied into a copy of the starter renders without --root', () => {
  // The recipe in SKILL.md and README.md: copy templates/starter/, drop the example in as index.html, fix the paths.
  for (const n of ['title-reveal', 'product-turntable', 'fly-through', 'audio-reactive']) {
    const dir = path.join(tmp, `copied-${n}`);
    fs.cpSync(path.join(root, 'templates', 'starter'), dir, { recursive: true });
    const html = fs.readFileSync(path.join(root, 'examples', n, 'index.html'), 'utf8');
    fs.writeFileSync(path.join(dir, 'index.html'), html.replaceAll('../../templates/starter/', './'));
    const d = path.join(tmp, `copied-${n}-stills`);
    const out = ok([path.join(dir, 'index.html'), '--stills', '3', '--out', d, '--cache-dir', fs.mkdtempSync(path.join(tmp, 'nocache-')), ...SIZE]);
    assert.doesNotMatch(out, /load failed|page error/, n);
    const px = firstFrameRGBA(path.join(d, 'frame_003.00s.png'), 320, 180);
    let lit = 0;
    for (let y = 0; y < 180; y += 6) for (let x = 0; x < 320; x += 6) lit += px(x, y).slice(0, 3).some((v) => v > 60);
    assert.ok(lit > 20, `${n} rendered an (almost) black frame`);
  }
});

test('the examples are transparent with --alpha --query alpha (no fog or floor)', () => {
  for (const n of ['title-reveal', 'product-turntable', 'fly-through', 'audio-reactive']) {
    const d = path.join(tmp, `alpha-${n}`);
    ok([path.join(root, 'examples', n, 'index.html'), '--root', root, '--stills', '3', '--alpha', '--query', 'alpha', '--out', d, ...SIZE]);
    const px = firstFrameRGBA(path.join(d, 'frame_003.00s.png'), 320, 180);
    let clear = 0, total = 0;
    for (let y = 0; y < 180; y += 4) for (let x = 0; x < 320; x += 4) { total++; clear += px(x, y)[3] === 0; }
    assert.ok(clear / total > 0.4, `${n}: only ${Math.round(100 * clear / total)}% of the frame is transparent`);
    assert.ok(clear / total < 0.98, `${n}: the subject is missing`);
  }
});

test('the starter eases its camera position and look target the same way', () => {
  const html = fs.readFileSync(path.join(root, 'templates', 'starter', 'index.html'), 'utf8');
  const pos = /keys\(camPath, t, (ease\.\w+)\)/.exec(html), look = /keys\(lookPath, t(?:, (ease\.\w+))?\)/.exec(html);
  assert.ok(pos && look, 'camera keyframe calls found');
  assert.equal(look[1], pos[1], 'lookPath uses a different easing (none means the inOutCubic default)');
});

test('the GIF recipe in references/formats.md runs and writes a looping GIF', () => {
  const md = fs.readFileSync(path.join(root, 'references', 'formats.md'), 'utf8');
  const line = md.split('\n').map((l) => l.trim()).find((l) => l.startsWith('ffmpeg -i video.mp4') && l.includes('palettegen'));
  assert.ok(line, 'GIF recipe found');
  const dir = fs.mkdtempSync(path.join(tmp, 'gif-'));
  ok([smoke, '--out', path.join(dir, 'video.mp4'), '--duration', '0.5', ...SIZE]);
  const args = line.match(/"[^"]*"|\S+/g).slice(1).map((a) => a.replace(/^"|"$/g, ''));
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { video } = probe(path.join(dir, 'clip.gif'));
  assert.equal(video.codec_name, 'gif');
  assert.equal(video.width, 640);
  assert.ok(Number(video.nb_read_frames) >= 7, `${video.nb_read_frames} frames`);
});

test.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
