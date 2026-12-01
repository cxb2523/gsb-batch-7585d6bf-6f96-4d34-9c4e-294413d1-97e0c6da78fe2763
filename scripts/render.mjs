#!/usr/bin/env node
/**
 * render.mjs - deterministic frame-by-frame renderer for web-based 3D scenes.
 *
 * Opens an HTML scene in headless Chrome/Edge, steps a virtual clock one frame at a time
 * (calling window.seek(t)), screenshots each frame over the DevTools protocol and pipes it
 * into ffmpeg. Output does not depend on how fast the machine is, so a heavy scene still
 * comes out smooth.
 *
 * Zero npm dependencies: needs Node 22+ (global WebSocket), ffmpeg on PATH, and Chrome or Edge.
 *
 * Usage
 *   node render.mjs --doctor                              check the local toolchain
 *   node render.mjs --help                                this text
 *   node render.mjs --version                             print the version
 *   node render.mjs scene.html --check                    verify scene contract and WebGL without rendering
 *   node render.mjs scene.html --out video.mp4 [options]      render a video
 *   node render.mjs scene.html --stills 0,2.5,5 --out stills  render PNG stills for a quick look
 *   node render.mjs scene.html --serve [--port 5173]           just serve the folder for live preview
 *   node render.mjs scene.html --stills 0,2,4 --sheet --out stills   also write a contact sheet (stills/sheet.png)
 *
 * Options
 *   --width 1920 --height 1080   output size in pixels (both must be even)
 *   --size 1080p                 preset (720p, 1080p, 4k, vertical, reels, shorts, square) or WxH
 *   --fps 30                     frames per second
 *   --duration 8                 seconds; default is window.__duration set by the scene
 *   --start 0 --end 4            render only a time range (seconds)
 *   --scale 1                    render at N x size and downscale (2 = 4x supersampling, smoother edges)
 *   --crf 18 --preset veryfast   x264 quality (lower = better) and speed
 *   --audio track.mp3            mux an audio file (cut to the video length)
 *   --png                        capture PNG instead of JPEG q92 (slower, lossless capture)
 *   --gl auto|gpu|software       WebGL backend. auto = GPU, falls back to software if there is no WebGL
 *   --timeout 60                 seconds to wait for the scene to set window.__ready
 *   --root dir                   folder served to the page (default: the scene's folder)
 *   --query "a=1&b"              append a query string to the scene URL (the page can read it from location.search)
 *   --port 5173                  port for --serve (default 5173; 0 for a random free port)
 *   --verbose                    print the page's console.log output as well
 *   --allow-errors               exit 0 even if the page threw, logged console.error or failed a load during the render
 *   --blur 8 --shutter 0.5       motion blur: average N sub-frames spread over a shutter of 0.5 frame
 *   --alpha                      transparent background; out must end in .webm (VP9) or .mov (ProRes 4444)
 *   --workers 4                  render with N parallel Chrome instances (big win on software WebGL / many cores)
 *   --sheet                      with --stills: also write sheet.png, all stills in one image with time labels
 *   --no-cache                   do not cache remote files (CDN) on disk; default caches them so renders work offline
 *   --cache-dir dir              cache location (default ~/.cache/cinematic-3d-video)
 *
 * Audio: with --audio the loudness envelope (rms/low/mid/high, 60 per second, 0..1) of the rendered range is
 * injected as window.__audio before the page loads; see audio() in templates/starter/lib/math.js. The envelope
 * starts at --start, so audio(t) is the loudness of the track at that moment, and the muxed track stays in sync.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';

// Keep in step with the newest release in CHANGELOG.md (the self-test checks it).
const VERSION = '0.4.0';

const KNOWN_FLAGS = new Set([
  'doctor', 'help', 'version', 'root', 'serve', 'port', 'size', 'width', 'height', 'fps', 'scale',
  'stills', 'sheet', 'check', 'alpha', 'out', 'png', 'blur', 'shutter', 'workers',
  'timeout', 'crf', 'preset', 'start', 'end', 'duration', 'gl', 'audio', 'query',
  'no-cache', 'cache-dir', 'verbose', 'allow-errors',
]);
// Switches that never take a value: `--check scene.html` must not read the scene path as the value of --check.
const BOOLEAN_FLAGS = new Set(['doctor', 'help', 'version', 'serve', 'sheet', 'check', 'alpha', 'png', 'verbose', 'no-cache', 'allow-errors']);

function closestFlag(name) {
  let best = null, bestDist = 4;
  for (const flag of KNOWN_FLAGS) {
    const dp = Array.from({ length: name.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= flag.length; j++) dp[0][j] = j;
    for (let i = 1; i <= name.length; i++) {
      for (let j = 1; j <= flag.length; j++) {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + (name[i - 1] === flag[j - 1] ? 0 : 1)
        );
      }
    }
    if (dp[name.length][flag.length] < bestDist) {
      bestDist = dp[name.length][flag.length];
      best = flag;
    }
  }
  return best;
}

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        o[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (BOOLEAN_FLAGS.has(a.slice(2)) || next === undefined || next.startsWith('--')) o[a.slice(2)] = true;
        else { o[a.slice(2)] = next; i++; }
      }
    } else o._.push(a);
  }
  for (const key of Object.keys(o)) {
    if (key === '_') continue;
    if (!KNOWN_FLAGS.has(key)) {
      const hint = closestFlag(key);
      die(`Unknown option --${key}${hint ? ` (did you mean --${hint}?)` : ''}. Run --help for options.`);
    }
  }
  return o;
}
// Throw instead of exiting immediately so `finally` blocks can close Chrome,
// the DevTools socket, the local server, and any temporary render files.
const die = (msg) => { throw new Error(msg); };
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms).unref())]);

function parseNumberOpt(val, fallback, flag, { min = -Infinity, max = Infinity, integer = false, exclusiveMin = false } = {}) {
  if (val === undefined) return fallback;
  if (val === true || String(val).trim() === '') die(`${flag} requires a numeric value`);
  const n = Number(val);
  if (!Number.isFinite(n)) die(`${flag} must be a finite number (got "${val}")`);
  if (integer && !Number.isInteger(n)) die(`${flag} must be an integer (got "${val}")`);
  if (exclusiveMin ? n <= min : n < min) die(`${flag} must be ${exclusiveMin ? 'greater than' : 'at least'} ${min} (got ${n})`);
  if (n > max) die(`${flag} must be at most ${max} (got ${n})`);
  return n;
}

const SIZE_PRESETS = {
  '720p': [1280, 720],
  '1080p': [1920, 1080],
  '4k': [3840, 2160],
  vertical: [1080, 1920],
  reels: [1080, 1920],
  shorts: [1080, 1920],
  square: [1080, 1080],
};

function parseSizeOpt(val) {
  if (val === undefined) return [1920, 1080];
  if (val === true || String(val).trim() === '') {
    die(`--size requires a preset (${Object.keys(SIZE_PRESETS).join(', ')}) or WxH (e.g. 1280x720)`);
  }
  const key = String(val).trim().toLowerCase();
  if (Object.hasOwn(SIZE_PRESETS, key)) return SIZE_PRESETS[key];
  const m = /^(\d+)x(\d+)$/.exec(key);
  if (m) {
    const w = Number(m[1]), h = Number(m[2]);
    if (w < 2 || h < 2) die(`--size dimensions must be at least 2 (got "${val}")`);
    return [w, h];
  }
  die(`--size must be one of ${Object.keys(SIZE_PRESETS).join(', ')} or WxH (got "${val}")`);
}

// File name part for a still at t seconds: 000.50 as before, with more decimals only when two decimals would round
// (0.125 -> 000.125), so different times never share a file.
function stillName(t) {
  let d = 2;
  while (d < 6 && Number(t.toFixed(d)) !== t) d++;
  return t.toFixed(d).padStart(d + 4, '0');
}

// ---------------------------------------------------------------- static server
function startServer(root, port = 0) {
  const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4', '.webm': 'video/webm',
    '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream', '.ktx2': 'application/octet-stream',
  };
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.resolve(path.join(base, pathname));
      if (file !== base && !file.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
      let target = file;
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) { res.writeHead(404); return res.end('not found'); }
      const size = fs.statSync(target).size;
      const contentType = types[path.extname(target).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!m || (!m[1] && !m[2]) || size === 0) {
          res.writeHead(416, { 'Content-Range': `bytes */${size}` });
          return res.end();
        }
        let start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
        const end = m[1] === '' ? size - 1 : (m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2])));
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
          res.writeHead(416, { 'Content-Range': `bytes */${size}` });
          return res.end();
        }
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        });
        return fs.createReadStream(target, { start, end }).pipe(res);
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(target).pipe(res);
    } catch { res.writeHead(500); res.end(); }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// ---------------------------------------------------------------- chrome
function which(name) {
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')
    : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidates = path.extname(name) ? [name] : extensions.map((ext) => name + ext);
    for (const candidate of candidates) {
      const p = path.join(dir, candidate);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function findChrome() {
  if (process.env.CHROME_PATH) {
    if (!fs.existsSync(process.env.CHROME_PATH)) {
      die(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`);
    }
    return process.env.CHROME_PATH;
  }
  const c = [];
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    for (const r of roots) {
      c.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      c.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    c.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    for (const n of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'microsoft-edge']) {
      const p = which(n); if (p) c.push(p);
    }
  }
  return c.find((p) => fs.existsSync(p)) || null;
}

function runDoctor() {
  let failed = false, limited = false;
  // Optional parts only switch one feature off (named in the detail), so they warn instead of failing the check.
  const report = (label, ok, detail, { optional = false } = {}) => {
    console.log(`${ok ? 'OK' : optional ? 'MISSING (optional)' : 'MISSING'}  ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok && optional) limited = true;
    else if (!ok) failed = true;
  };

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  report('Node.js 22+', Number.isFinite(nodeMajor) && nodeMajor >= 22, `v${process.versions.node}`);
  report('Built-in WebSocket', typeof globalThis.WebSocket === 'function',
    typeof globalThis.WebSocket === 'function' ? 'available' : 'upgrade Node.js to 22 or newer');

  const ffmpegPath = which('ffmpeg');
  report('FFmpeg', Boolean(ffmpegPath), ffmpegPath || 'install FFmpeg and add it to PATH');
  const ffprobePath = which('ffprobe');
  report('ffprobe', Boolean(ffprobePath), ffprobePath || 'ships with FFmpeg; used to verify finished videos. Reinstall a full FFmpeg build');
  if (ffmpegPath) {
    // Builds differ: distro and "essentials" builds can lack an encoder, and drawtext needs libfreetype.
    const list = (what) => {
      const r = spawnSync(ffmpegPath, ['-hide_banner', what], { encoding: 'utf8' });
      return r.status === 0 ? r.stdout || '' : '';
    };
    const encoders = list('-encoders'), filters = list('-filters');
    const has = (text, name) => new RegExp(`^\\s*\\S+\\s+${name.replace(/[-]/g, '\\$&')}\\s`, 'm').test(text);
    const install = 'install a full FFmpeg build (e.g. gyan.dev "full" on Windows)';
    report('ffmpeg encoder libx264', has(encoders, 'libx264'), has(encoders, 'libx264') ? 'MP4 (H.264)' : `needed for every MP4 render; ${install}`);
    report('ffmpeg encoder libvpx-vp9', has(encoders, 'libvpx-vp9'), has(encoders, 'libvpx-vp9') ? 'transparent WebM (--alpha)' : `needed for --alpha .webm; ${install}`, { optional: true });
    report('ffmpeg encoder prores_ks', has(encoders, 'prores_ks'), has(encoders, 'prores_ks') ? 'transparent MOV (--alpha)' : `needed for --alpha .mov; ${install}`, { optional: true });
    report('ffmpeg filter drawtext', has(filters, 'drawtext'), has(filters, 'drawtext') ? 'time labels on --sheet' : `--sheet works without it but has no time labels; ${install}`, { optional: true });
  }

  let chromePath = null;
  let chromeDetail = null;
  try {
    chromePath = findChrome();
    chromeDetail = chromePath || 'install Chrome/Edge or set CHROME_PATH';
  } catch (err) {
    chromeDetail = err.message;
  }
  report('Chrome or Edge', Boolean(chromePath), chromeDetail);

  console.log(failed
    ? '\nToolchain is incomplete. Follow the install steps in README.md, then run --doctor again.'
    : `\nToolchain checks passed${limited ? ' (the optional features marked above are unavailable)' : ''}. Run the smoke-test render to verify WebGL and video encoding.`);
  return !failed;
}

// A font file for drawtext on Windows (forward slashes, drive colon escaped for the filter graph); null elsewhere,
// where fontconfig finds a default font.
function sheetFont() {
  if (process.platform !== 'win32') return null;
  const dir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const file = ['segoeui.ttf', 'arial.ttf', 'tahoma.ttf', 'verdana.ttf'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  return file ? file.split(path.sep).join('/').replace(/:/g, '\\:') : null;
}

async function launchChrome(chromePath, { software, width, height }) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c3v-'));
  const args = [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--ignore-gpu-blocklist',
    `--window-size=${width},${height}`, 'about:blank',
  ];
  if (software) args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');

  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not expose a DevTools endpoint within 20 s')), 20000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (code ${code})`)); });
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
  return { proc, wsUrl, userDir };
}

// ---------------------------------------------------------------- minimal DevTools client
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) {
        const p = this.pending.get(m.id);
        if (p) { this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
      } else this.listeners.forEach((l) => l(m));
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('DevTools connection closed'));
      this.pending.clear();
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('Cannot connect to DevTools')), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify(msg)); });
  }
  on(fn) { this.listeners.push(fn); }
  close() { try { this.ws.close(); } catch { /* already closed */ } }
}


// ---------------------------------------------------------------- remote file cache
// Everything the page loads from another origin (Three.js on a CDN, fonts, models) is stored on disk the
// first time and served from there afterwards, so a scene keeps rendering offline and loads faster.
function readCacheEntry(key) {
  if (!fs.existsSync(key + '.json') || !fs.existsSync(key + '.bin')) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(key + '.json', 'utf8'));
    const body = fs.readFileSync(key + '.bin').toString('base64');
    return { meta, body };
  } catch {
    try { fs.rmSync(key + '.json', { force: true }); } catch { /* ignore */ }
    return null;
  }
}

function writeCacheEntry(key, body, meta) {
  const stamp = `${process.pid}.${crypto.randomUUID()}`;
  const tmpBin = `${key}.${stamp}.bin.tmp`;
  const tmpJson = `${key}.${stamp}.json.tmp`;
  try {
    fs.writeFileSync(tmpBin, body);
    fs.writeFileSync(tmpJson, JSON.stringify(meta));
    // Commit .bin before .json so readers never see metadata pointing at a missing or partial body.
    fs.renameSync(tmpBin, key + '.bin');
    fs.renameSync(tmpJson, key + '.json');
  } catch (err) {
    if (!(fs.existsSync(key + '.json') && fs.existsSync(key + '.bin'))) throw err;
  } finally {
    fs.rmSync(tmpBin, { force: true });
    fs.rmSync(tmpJson, { force: true });
  }
}

async function enableCache(cdp, S, sessionId, { dir, origin }) {
  fs.mkdirSync(dir, { recursive: true });
  const drop = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);
  await S('Fetch.enable', { patterns: [{ urlPattern: 'http*', requestStage: 'Request' }, { urlPattern: 'http*', requestStage: 'Response' }] });
  cdp.on(async (m) => {
    if (m.sessionId !== sessionId || m.method !== 'Fetch.requestPaused') return;
    const { requestId, request, responseStatusCode, responseHeaders } = m.params;
    const proceed = () => (responseStatusCode === undefined
      ? S('Fetch.continueRequest', { requestId })
      : S('Fetch.continueResponse', { requestId }).catch(() => S('Fetch.continueRequest', { requestId })));
    try {
      const remote = request.method === 'GET' && /^https?:/.test(request.url) && !request.url.startsWith(origin);
      if (!remote) return await proceed();
      const key = path.join(dir, crypto.createHash('sha1').update(request.url).digest('hex'));
      if (responseStatusCode === undefined) {
        const entry = readCacheEntry(key);
        if (entry) {
          return await S('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: entry.meta.headers, body: entry.body });
        }
        return await proceed();
      }
      if (responseStatusCode === 200 && (!fs.existsSync(key + '.json') || !fs.existsSync(key + '.bin'))) {
        const r = await S('Fetch.getResponseBody', { requestId });
        const body = Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8');
        const headers = (responseHeaders || []).filter((h) => !drop.has(h.name.toLowerCase()));
        if (!headers.some((h) => h.name.toLowerCase() === 'access-control-allow-origin')) headers.push({ name: 'Access-Control-Allow-Origin', value: '*' });
        writeCacheEntry(key, body, { url: request.url, headers });
      }
      await proceed();
    } catch { try { await proceed(); } catch { /* request already finished */ } }
  });
}

// ---------------------------------------------------------------- audio analysis
// Loudness envelope of the soundtrack so a scene can react to the music: rms plus three bands
// (low < 200 Hz, mid, high > 2 kHz), 60 samples per second, each scaled to 0..1. Only the rendered
// range is analysed: sample 0 sits at `start` seconds on the scene timeline (--start for a video,
// 0 for stills), and the injected `start` lets audio(t) map a scene time to the loudness of the
// track at that moment — rendering from --start 3 reads the file at 3 s, not at 0 s.
function analyseAudio(file, start, seconds, { needed = seconds, whenShort = '' } = {}) {
  const sr = 8000, rate = 60, win = Math.round(sr / rate);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(start), '-i', file, '-t', String(seconds), '-ac', '1', '-ar', String(sr), '-f', 's16le', '-'], { maxBuffer: 1 << 30 });
  if (r.error || r.status !== 0) die(`could not decode the audio file: ${file}${r.stderr?.length ? '\n' + r.stderr : ''}`);
  const buf = r.stdout, want = Math.max(1, Math.round(seconds * rate));
  const frames = Math.floor(buf.length / 2 / win);
  if (frames === 0) {
    die(start > 0
      ? `--start ${start}s is at or past the end of the audio file: ${file} has no samples there. Pick an earlier --start or a longer track.`
      : `could not decode any audio samples from ${file} (empty or unsupported audio file?)`);
  }
  const aLow = 1 - Math.exp(-2 * Math.PI * 200 / sr), aMid = 1 - Math.exp(-2 * Math.PI * 2000 / sr);
  const out = { start, rate, rms: [], low: [], mid: [], high: [] };
  let y1 = 0, y2 = 0;
  for (let f = 0; f < frames; f++) {
    let s = 0, l = 0, m = 0, h = 0;
    for (let i = 0; i < win; i++) {
      const x = buf.readInt16LE((f * win + i) * 2) / 32768;
      y1 += aLow * (x - y1); y2 += aMid * (x - y2);
      const mi = y2 - y1, hi = x - y2;
      s += x * x; l += y1 * y1; m += mi * mi; h += hi * hi;
    }
    out.rms.push(Math.sqrt(s / win)); out.low.push(Math.sqrt(l / win)); out.mid.push(Math.sqrt(m / win)); out.high.push(Math.sqrt(h / win));
  }
  // The file ends inside the rendered range: say so and pad the envelope with silence, so audio(t)
  // reads 0 past the end of the track instead of holding the last loudness for the rest of the video.
  if (frames < Math.round(needed * rate) - 2) {
    const endsAt = start + frames / rate;
    console.error(`Warning: the audio file ends at ${endsAt.toFixed(2)}s, before the end of the rendered range (${(start + needed).toFixed(2)}s); the envelope is silence past ${endsAt.toFixed(2)}s${whenShort ? ` and ${whenShort}` : ''}.`);
    for (const k of ['rms', 'low', 'mid', 'high']) while (out[k].length < want) out[k].push(0);
  }
  for (const k of ['rms', 'low', 'mid', 'high']) {
    const sorted = [...out[k]].sort((a, b) => a - b);
    const ref = sorted[Math.floor(sorted.length * 0.99)] || 1e-9; // 99th percentile: one click does not flatten the rest
    out[k] = out[k].map((v) => Math.round(Math.min(1, v / ref) * 1000) / 1000);
  }
  return out;
}

async function openSession(chromePath, { software, width, height, scale, verbose, alpha, cache, audio }) {
  const chrome = await launchChrome(chromePath, { software, width, height });
  const cdp = await CDP.connect(chrome.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (method, params) => cdp.send(method, params, sessionId);
  await S('Page.enable');
  await S('Runtime.enable');
  await S('Log.enable');
  await S('Network.enable');
  await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  if (alpha) await S('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  if (audio) await S('Page.addScriptToEvaluateOnNewDocument', { source: `window.__audio = ${JSON.stringify(audio)};` });
  if (cache) await enableCache(cdp, S, sessionId, cache);
  const urls = new Map();
  const errors = [];
  const logErr = (tag, detail) => {
    console.error(`\n[${tag}] ${detail}`);
    errors.push(`${tag}: ${detail}`);
  };
  cdp.on((m) => {
    if (m.sessionId !== sessionId) return;
    // Failed script/module/asset loads (e.g. the CDN is unreachable) are the most common reason a scene never becomes ready.
    if (m.method === 'Network.requestWillBeSent') urls.set(m.params.requestId, m.params.request.url);
    else if (m.method === 'Network.loadingFailed' && !m.params.canceled) logErr('load failed', `${urls.get(m.params.requestId) || ''} (${m.params.errorText})`);
    else if (m.method === 'Network.responseReceived' && m.params.response.status >= 400 && !m.params.response.url.endsWith('/favicon.ico')) logErr('load failed', `${m.params.response.url} (HTTP ${m.params.response.status})`);
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !(m.params.entry.url || '').endsWith('/favicon.ico')) logErr('page log', `${m.params.entry.text} ${m.params.entry.url || ''}`.trim());
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logErr('page error', d.exception?.description || d.text);
    } else if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (m.params.type === 'error') logErr('page console.error', text);
      else if (m.params.type === 'warning' && verbose) console.error('[page warn]', text);
      else if (verbose) console.error('[page]', text);
    }
  });
  const close = async () => {
    cdp.close();
    chrome.proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(chrome.userDir, { recursive: true, force: true }); } catch { /* chrome may still hold files */ }
  };
  return { S, close, errors };
}

async function evaluate(S, expression) {
  const r = await S('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('Page error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

const GL_PROBE = `(() => {
  const c = document.createElement('canvas');
  const g = c.getContext('webgl2') || c.getContext('webgl');
  if (!g) return null;
  const e = g.getExtension('WEBGL_debug_renderer_info');
  return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
})()`;

// ---------------------------------------------------------------- main
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const scene = o._[0];
  if (o.version) { console.log(VERSION); return; }
  if (o.doctor) {
    if (!runDoctor()) process.exitCode = 1;
    return;
  }
  if (!o.help && !scene) die('no scene file given. Usage: node render.mjs <scene.html> [options] (--help lists all options)');
  if (o.help) { console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, '')); return; }
  if (!fs.existsSync(scene)) die(`scene file not found: ${scene}`);

  const root = path.resolve(o.root && o.root !== true ? o.root : path.dirname(scene));
  const rel = path.relative(root, path.resolve(scene)).split(path.sep).join('/');
  if (rel.startsWith('..')) die('the scene must live inside --root');

  if (o.serve) {
    const rawPort = o.port;
    if (rawPort === true || (rawPort !== undefined && String(rawPort).trim() === '')) {
      die('--port requires a port number between 0 and 65535');
    }
    const reqPort = rawPort === undefined ? 5173 : Number(rawPort);
    if (!Number.isInteger(reqPort) || reqPort < 0 || reqPort > 65535) {
      die(`--port must be an integer between 0 and 65535 (got "${rawPort}")`);
    }
    const { port } = await startServer(root, reqPort).catch((err) => {
      if (err && err.code === 'EADDRINUSE') {
        die(`Port ${reqPort} is already in use. Pass --port <n> (or --port 0 for a random port).`);
      }
      throw err;
    });
    console.log(`Serving ${root}\nLive preview (real-time loop): http://localhost:${port}/${rel}?live\nCtrl+C to stop.`);
    return;
  }

  const [presetW, presetH] = parseSizeOpt(o.size);
  const width = parseNumberOpt(o.width, presetW, '--width', { min: 2, integer: true });
  const height = parseNumberOpt(o.height, presetH, '--height', { min: 2, integer: true });
  const fps = parseNumberOpt(o.fps, 30, '--fps', { min: 0, exclusiveMin: true });
  const scale = parseNumberOpt(o.scale, 1, '--scale', { min: 0, exclusiveMin: true });
  if (width % 2 || height % 2) die('--width and --height must be even numbers (required by yuv420p/H.264)');
  // Headless Chrome stops answering screenshot requests when the viewport is shorter than about 160 px.
  if (height < 160) die('--height must be at least 160 (shorter viewports make headless Chrome hang). Render larger and downscale the file with ffmpeg if you need a tiny video.');
  let stills = null;
  if (o.stills !== undefined) {
    if (o.stills === true || String(o.stills).trim() === '') die('--stills must be a comma-separated list of seconds, e.g. 0,2.5,5');
    const parts = String(o.stills).split(',');
    if (parts.some((p) => p.trim() === '')) die('--stills must be a comma-separated list of seconds, e.g. 0,2.5,5');
    stills = parts.map(Number);
    if (stills.some((n) => !Number.isFinite(n) || n < 0)) die('--stills must be a comma-separated list of non-negative seconds, e.g. 0,2.5,5');
  }
  const check = !!o.check;
  if (check && stills) die('--check cannot be combined with --stills');
  const alpha = !!o.alpha;
  const out = o.out && o.out !== true ? o.out : (stills ? 'stills' : alpha ? 'out.webm' : 'out.mp4');
  const ext = path.extname(out).toLowerCase();
  if (!stills && !check && alpha && !['.webm', '.mov'].includes(ext)) die('--alpha needs an output ending in .webm (VP9) or .mov (ProRes 4444), e.g. --out logo.webm');
  const usePng = !!o.png || alpha;
  const blur = parseNumberOpt(o.blur, 1, '--blur', { min: 1, integer: true });
  const shutter = parseNumberOpt(o.shutter, 0.5, '--shutter', { min: 0, exclusiveMin: true });
  const workers = parseNumberOpt(o.workers, 1, '--workers', { min: 1, integer: true });
  const timeout = parseNumberOpt(o.timeout, 60, '--timeout', { min: 0, exclusiveMin: true });
  const crf = parseNumberOpt(o.crf, 18, '--crf', { min: 0, max: 51, integer: true });
  const t0 = parseNumberOpt(o.start, 0, '--start', { min: 0 });
  const endOpt = o.end !== undefined ? parseNumberOpt(o.end, 0, '--end', { min: 0 }) : undefined;
  const durationOpt = o.duration !== undefined ? parseNumberOpt(o.duration, 0, '--duration', { min: 0, exclusiveMin: true }) : undefined;
  if (!stills && endOpt !== undefined && !(endOpt > t0)) die(`--end (${endOpt}s) must be after --start (${t0}s)`);
  if (stills && o.start !== undefined) console.error('Warning: --start is ignored with --stills; still times are on the scene timeline.');
  if (!stills && endOpt !== undefined && durationOpt !== undefined) {
    console.error(`Warning: --end and --duration were both given; using --end ${endOpt}s and ignoring --duration ${durationOpt}s.`);
  }
  const mode = o.gl === undefined ? 'auto' : String(o.gl);
  if (o.gl === true || !['auto', 'gpu', 'software'].includes(mode)) {
    die(`--gl must be one of: auto, gpu, software (got "${o.gl === true ? '' : o.gl}")`);
  }
  const audioFile = o.audio && o.audio !== true ? o.audio : null;
  if (audioFile && !fs.existsSync(audioFile)) die(`audio file not found: ${audioFile}`);

  const chromePath = findChrome();
  if (!chromePath) die('Chrome/Edge not found. Install Google Chrome or set CHROME_PATH to its executable.');
  // Without this check a missing ffmpeg shows up as a render that never finishes (nothing drains the pipe).
  if (((!stills && !check) || o.sheet || audioFile) && !which('ffmpeg')) die('ffmpeg not found on PATH. Install it (see README.md) and open a new terminal; `--doctor` checks the toolchain.');

  const { server, port } = await startServer(root);
  const origin = `http://127.0.0.1:${port}`;
  const url = `${origin}/${rel}${o.query && o.query !== true ? '?' + String(o.query).replace(/^\?/, '') : ''}`;
  const cache = o['no-cache'] ? null
    : { dir: o['cache-dir'] && o['cache-dir'] !== true ? path.resolve(o['cache-dir']) : path.join(os.homedir(), '.cache', 'cinematic-3d-video'), origin };

  const sessions = [];
  const children = new Set();
  const workDir = stills || check ? null : `${path.resolve(out)}.work`;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    for (const c of children) { try { c.kill(); } catch { /* already exited */ } }
    // Close every browser at once; each close() waits 300 ms for Chrome to release its profile folder.
    await Promise.all(sessions.splice(0).map((s) => s.close().catch(() => { /* ignore */ })));
    try { server.close(); } catch { /* ignore */ }
    if (workDir) { try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  };
  const onSignal = (sig) => {
    console.error(`\nInterrupted (${sig}), cleaning up...`);
    cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    let software = mode === 'software';
    const open = async (sw, audio) => {
      const s = await openSession(chromePath, { width, height, scale, verbose: !!o.verbose, alpha, cache, audio, software: sw });
      sessions.push(s);
      return s;
    };
    const closeAll = async () => { while (sessions.length) await sessions.pop().close(); };

    // The audio envelope needs the video length, which comes from the scene, so the first page load is a probe
    // of the WebGL backend only; real sessions are opened after the duration is known.
    let probe = await open(software);
    let glName = await evaluate(probe.S, GL_PROBE);
    if (!glName && mode === 'auto') {
      await closeAll();
      console.error('No hardware WebGL in headless Chrome, switching to software rendering (slower).');
      software = true;
      probe = await open(true);
      glName = await evaluate(probe.S, GL_PROBE);
    }
    if (!glName) die('WebGL is not available in headless Chrome on this machine. Try --gl software.');
    console.error(`WebGL renderer: ${glName}`);

    const prepare = async (S) => {
      await S('Page.navigate', { url });
      const deadline = Date.now() + timeout * 1000;
      while (!(await evaluate(S, 'window.__ready === true'))) {
        if (Date.now() > deadline) die('The scene never set window.__ready = true. See references/contract.md (check the page console output above for errors).');
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!(await evaluate(S, 'typeof window.seek === "function"'))) die('The scene did not define window.seek(t). See references/contract.md.');
    };

    await prepare(probe.S);
    const sceneDuration = await evaluate(probe.S, 'window.__duration');
    const t1 = endOpt !== undefined ? endOpt : durationOpt !== undefined ? t0 + durationOpt : sceneDuration;
    if (!stills && endOpt === undefined && durationOpt === undefined && Number.isFinite(sceneDuration) && sceneDuration > 0 && t0 >= sceneDuration) {
      die(`--start ${t0}s is at or past the end of the scene (window.__duration = ${sceneDuration}s). Pick an earlier --start, or pass --end or --duration.`);
    }
    if (!stills && !(t1 > t0)) die('Unknown duration: pass --duration, or have the scene set window.__duration.');

    let audio = null;
    if (audioFile && !stills) {
      // The envelope covers exactly the rendered range [t0, t1] (plus a 1 s tail), so audio(t) in the
      // scene is the loudness of the track at that moment and every worker gets the same aligned envelope.
      audio = analyseAudio(audioFile, t0, t1 - t0 + 1, { needed: t1 - t0, whenShort: 'the video is cut to the audio length' });
      console.error(`Audio envelope: ${audio.rms.length} samples (${audio.rate}/s) from ${t0}s injected as window.__audio`);
      await closeAll();
      probe = await open(software, audio);
      await prepare(probe.S);
    } else if (audioFile && stills) {
      // Still times are on the scene timeline: a still at t reads the track at t (--start does not apply).
      const a = analyseAudio(audioFile, 0, Math.max(...stills) + 1, { needed: Math.max(...stills), whenShort: 'stills past that time read silence' });
      await closeAll();
      probe = await open(software, a);
      await prepare(probe.S);
    }

    if (check) {
      const mid = (t0 + t1) / 2;
      await evaluate(probe.S, `window.seek(${t0});`);
      await evaluate(probe.S, `window.seek(${mid});`);
      if (probe.errors.length) {
        die(`scene reported ${probe.errors.length} error(s):\n  - ${probe.errors.join('\n  - ')}`);
      }
      console.log(`OK  WebGL: ${glName}`);
      console.log(`OK  Contract: window.__ready = true, window.seek(t) verified at ${t0}s and ${mid.toFixed(2)}s`);
      console.log(`OK  Duration: ${(t1 - t0).toFixed(2)}s (${t0}s..${t1}s)`);
      console.log('OK  No page errors or failed loads');
      return;
    }

    // Exceptions thrown outside seek() (timers, promises, rAF callbacks), console.error and failed loads do not stop
    // the render, so they are counted here and turn the exit code non-zero once the output has been written.
    const failOnPageErrors = (used) => {
      const errs = used.flatMap((s) => s.errors);
      if (!errs.length) return;
      const shown = errs.slice(0, 10).join('\n  - ') + (errs.length > 10 ? `\n  - ... and ${errs.length - 10} more` : '');
      const list = `the scene reported ${errs.length} error(s) during the render:\n  - ${shown}`;
      if (o['allow-errors']) { console.error(`Warning: ${list}\n(--allow-errors: exiting with code 0)`); return; }
      die(`${list}\nThe output was written but may be wrong. Fix the scene, or pass --allow-errors to accept it.`);
    };

    const grab = async (S, t) => {
      await evaluate(S, `(async () => { window.seek(${t}); await Promise.race([new Promise(r => requestAnimationFrame(() => r())), new Promise(r => setTimeout(r, 500))]); })()`);
      const shot = await withTimeout(S('Page.captureScreenshot', usePng || stills ? { format: 'png', optimizeForSpeed: true } : { format: 'jpeg', quality: 92 }),
        60000, `Chrome did not return a screenshot for t=${t}s within 60 s (is the scene stuck, or the viewport too small?)`);
      return Buffer.from(shot.data, 'base64');
    };

    // ---- stills (+ optional contact sheet)
    if (stills) {
      fs.mkdirSync(out, { recursive: true });
      const files = [];
      for (const t of stills) {
        const file = path.join(out, `frame_${stillName(t)}s.png`);
        fs.writeFileSync(file, await grab(probe.S, t));
        files.push(file);
        console.error('wrote ' + file);
      }
      if (o.sheet && files.length) {
        const n = files.length;
        const cols = n === 1 ? 1 : Math.min(n, n > 4 ? 3 : 2);
        const rows = Math.ceil(n / cols);
        const cellW = Math.min(width, Math.floor(1920 / cols / 2) * 2), cellH = Math.round(cellW * height / width / 2) * 2;
        const args = ['-y', '-hide_banner', '-loglevel', 'error'];
        files.forEach((f) => args.push('-i', f));
        // ffmpeg's drawtext finds fonts through fontconfig, which has no config on Windows (it crashes there), so give it
        // a font file. If drawtext still fails (an ffmpeg build without it), the sheet is written without labels.
        const font = sheetFont();
        const label = (i) => `,drawtext=${font ? `fontfile='${font}':` : ''}text='${stills[i]}s':x=8:y=8:fontsize=${Math.round(cellH / 14)}:fontcolor=white:box=1:boxcolor=black@0.5`;
        const layout = files.map((_, i) => `${(i % cols) * cellW}_${Math.floor(i / cols) * cellH}`).join('|');
        const build = (labels) => [...args, '-filter_complex',
          files.map((_, i) => `[${i}:v]scale=${cellW}:${cellH}${labels ? label(i) : ''}[v${i}]`).join(';') + ';' +
          (n === 1 ? '[v0]null[o]' : files.map((_, i) => `[v${i}]`).join('') + `xstack=inputs=${n}:layout=${layout}:fill=black[o]`),
          '-map', '[o]', '-frames:v', '1', path.join(out, 'sheet.png')];
        let r = spawnSync('ffmpeg', build(true));
        if (r.status !== 0) {
          console.error('contact sheet: drawtext failed, writing it without time labels');
          r = spawnSync('ffmpeg', build(false));
        }
        if (r.status !== 0) console.error('could not build the contact sheet: ' + r.stderr);
        else console.error(`wrote ${path.join(out, 'sheet.png')} (${cols}x${rows})`);
      }
      failOnPageErrors([probe]);
      return;
    }

    // ---- video
    const total = Math.max(1, Math.round((t1 - t0) * fps));
    const nWorkers = Math.min(workers, total);
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    const preset = o.preset && o.preset !== true ? String(o.preset) : 'veryfast';

    // Every output converts RGB to YUV with the BT.709 matrix and is tagged BT.709, limited range: untagged HD video is
    // assumed to be BT.709 by players, while ffmpeg's default RGB to YUV matrix is BT.601, which shifts saturated colours.
    // setparams as well as the encoder flags: newer ffmpeg takes the tags from the frames, which would say "unknown".
    const bt709 = (pixFmt) => ({
      vf: `scale=out_color_matrix=bt709:out_range=tv,format=${pixFmt},setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv`,
      args: ['-pix_fmt', pixFmt, '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'],
    });
    const encoder = () => {
      if (alpha && ext === '.webm') {
        const c = bt709('yuva420p');
        return { vf: c.vf, args: ['-c:v', 'libvpx-vp9', ...c.args, '-crf', String(Math.max(crf + 6, 24)), '-b:v', '0', '-auto-alt-ref', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4'] };
      }
      if (alpha) {
        const c = bt709('yuva444p10le');
        return { vf: c.vf, args: ['-c:v', 'prores_ks', '-profile:v', '4444', ...c.args, '-vendor', 'apl0'] };
      }
      const c = bt709('yuv420p');
      return { vf: c.vf, args: ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf), ...c.args, '-movflags', '+faststart'] };
    };

    let done = 0;
    const started = Date.now();
    // A terminal gets one line rewritten in place; a log file or CI gets a new line about every 10% instead of
    // thousands of carriage returns.
    const tty = Boolean(process.stderr.isTTY);
    const step = Math.max(1, Math.ceil(total / 10));
    let lastLogged = 0;
    const progress = () => {
      if (done !== total && (tty ? done % 10 !== 0 : done - lastLogged < step)) return;
      lastLogged = done;
      const rate = done / ((Date.now() - started) / 1000);
      const line = `  frame ${done}/${total}  ${rate.toFixed(1)} fps  eta ${Math.max(0, Math.round((total - done) / rate))}s`;
      process.stderr.write(tty ? `\r${line}   ` : `${line}\n`);
    };

    // Motion blur: capture `blur` sub-frames around each frame time and let ffmpeg average them (tmix),
    // keeping every blur-th result. The shutter is centred on the frame time.
    const renderChunk = async (S, i0, i1, file) => {
      const enc = encoder();
      const vf = [];
      if (blur > 1) vf.push(`tmix=frames=${blur}`, `select='eq(mod(n,${blur}),${blur - 1})'`, 'setpts=PTS-STARTPTS');
      if (scale !== 1) vf.push(`scale=${width}:${height}:flags=lanczos`);
      vf.push(enc.vf);
      const ffArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps * blur), '-c:v', usePng ? 'png' : 'mjpeg', '-i', '-',
        '-vf', vf.join(','), '-r', String(fps), ...enc.args, file];
      const ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
      children.add(ff);
      let ffFailed = null;
      ff.on('error', (e) => { ffFailed = e.code === 'ENOENT' ? 'ffmpeg not found on PATH' : String(e); });
      ff.stdin.on('error', () => { /* surfaced through the exit code */ });
      let ffClosed = false;
      const ffExit = new Promise((resolve) => ff.on('close', (c) => { children.delete(ff); ffClosed = true; resolve(c); }));
      for (let i = i0; i < i1 && !ffFailed && !ffClosed; i++) {
        for (let j = 0; j < blur && !ffFailed && !ffClosed; j++) {
          const t = t0 + i / fps + (blur > 1 ? ((j + 0.5) / blur - 0.5) * shutter / fps : 0);
          const buf = await grab(S, t);
          if (ffFailed || ffClosed) break;
          if (!ff.stdin.write(buf)) await Promise.race([once(ff.stdin, 'drain'), ffExit]); // ffmpeg may die mid-render
        }
        if (ffFailed || ffClosed) break;
        done++;
        progress();
      }
      ff.stdin.end();
      const code = await ffExit;
      if (ffFailed) die(ffFailed);
      if (code !== 0) die(`ffmpeg exited with code ${code}`);
    };

    // Extra Chrome instances for --workers, started together; each renders one contiguous block of frames.
    // allSettled, so a failed start never leaves another instance launching after cleanup has run.
    const launches = await Promise.allSettled(Array.from({ length: nWorkers - 1 }, async () => {
      const s = await open(software, audio);
      await prepare(s.S);
      return s;
    }));
    const failed = launches.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    const pool = [probe, ...launches.map((r) => r.value)];
    console.error(`Rendering ${total} frames (${t0}s to ${(t0 + total / fps).toFixed(2)}s) at ${width}x${height}${scale !== 1 ? ` (captured at ${scale}x)` : ''}, ${fps} fps`
      + `${blur > 1 ? `, motion blur x${blur}` : ''}${nWorkers > 1 ? `, ${nWorkers} workers` : ''}${alpha ? ', alpha' : ''}`);

    const per = Math.ceil(total / nWorkers);
    const parts = pool.map((_, k) => path.join(workDir, `part${k}${alpha ? ext : '.mp4'}`));
    await Promise.all(pool.map((s, k) => renderChunk(s.S, k * per, Math.min(total, (k + 1) * per), parts[k])));
    if (tty) process.stderr.write('\n');

    let video = parts[0];
    if (parts.length > 1) {
      const list = path.join(workDir, 'list.txt');
      fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
      video = path.join(workDir, `merged${alpha ? ext : '.mp4'}`);
      const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', ...(alpha ? [] : ['-movflags', '+faststart']), video]);
      if (r.status !== 0) die('could not join the rendered parts: ' + r.stderr);
    }
    if (audioFile) {
      const final = path.join(workDir, `final${alpha ? ext : '.mp4'}`);
      // Always stereo: ffmpeg 9.1's built-in AAC encoder never finishes on some mono tracks at this bitrate.
      const ac = [...(ext === '.webm' ? ['-c:a', 'libopus', '-b:a', '160k'] : ['-c:a', 'aac', '-b:a', '192k']), '-ac', '2'];
      const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', video, '-ss', String(t0), '-i', audioFile, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', ...ac, '-shortest', ...(ext === '.mp4' ? ['-movflags', '+faststart'] : []), final]);
      if (r.status !== 0) die('could not add the audio track: ' + r.stderr);
      video = final;
    }
    fs.renameSync(video, out);
    console.error(`Done: ${out}  (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    failOnPageErrors(pool);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

// Do not force process.exit(0): an active --serve HTTP server must keep the
// event loop alive until the user presses Ctrl+C. Setting exitCode on errors
// still lets Node drain/close resources created by the renderer.
main().catch((e) => {
  console.error('\nError: ' + (e && e.message ? e.message : e));
  process.exitCode = 1;
});
