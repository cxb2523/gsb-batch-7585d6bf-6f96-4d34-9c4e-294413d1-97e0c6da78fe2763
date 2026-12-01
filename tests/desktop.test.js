import dgram from 'node:dgram';
import { afterEach, expect, test, vi } from 'vitest';
import { listenOsc } from '../desktop/osc.js';

// Electron's main-process modules, stood in for: enough for the app's main script to run
// and for a test to see what it set up, with no window and no browser.
function electron({ packaged = true, alone = true } = {}) {
  const seen = { quits: 0, served: [], loaded: [], windows: [], app: {}, ipc: {}, permissions: null, displayMedia: null };
  class BrowserWindow {
    static getAllWindows() {
      return seen.windows;
    }
    constructor() {
      this.minimized = false;
      this.restored = 0;
      this.focused = 0;
      this.webContents = { setWindowOpenHandler() {}, on() {} };
      seen.windows.push(this);
    }
    on() {}
    once() {}
    show() {}
    loadURL(url) {
      seen.loaded.push(url);
    }
    isMinimized() {
      return this.minimized;
    }
    restore() {
      this.restored += 1;
    }
    focus() {
      this.focused += 1;
    }
  }
  const module = {
    app: {
      isPackaged: packaged,
      commandLine: { appendSwitch() {} },
      requestSingleInstanceLock: () => alone,
      quit: () => {
        seen.quits += 1;
      },
      on: (name, handler) => {
        seen.app[name] = handler;
      },
      whenReady: () => Promise.resolve(),
    },
    BrowserWindow,
    ipcMain: {
      handle: (name, handler) => {
        seen.ipc[name] = handler;
      },
    },
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    net: { fetch() {} },
    protocol: { registerSchemesAsPrivileged() {}, handle: (scheme) => seen.served.push(scheme) },
    session: {
      defaultSession: {
        setPermissionRequestHandler: (handler) => {
          seen.permissions = handler;
        },
        setDisplayMediaRequestHandler: (handler) => {
          seen.displayMedia = handler;
        },
      },
    },
    shell: { openExternal() {} },
  };
  return { module, seen };
}

// Runs the app's main script against the stand-ins, with `argv` on its command line.
async function start(options = {}, argv = []) {
  const { module, seen } = electron(options);
  vi.resetModules();
  vi.doMock('electron', () => module);
  const before = process.argv;
  process.argv = [...before, ...argv];
  try {
    await import('../desktop/main.js');
  } finally {
    process.argv = before;
  }
  // What the app does once Electron is ready.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return seen;
}

afterEach(() => {
  vi.doUnmock('electron');
});

const PAGE = 'app://pulsr/';

test('a packaged app shows its own page whatever --dev says, and the dev server only outside one', async () => {
  const packaged = await start({ packaged: true }, ['--dev']);
  expect(packaged.loaded).toEqual([PAGE]);
  expect(packaged.served).toEqual(['app']);
  const working = await start({ packaged: false }, ['--dev']);
  expect(working.loaded).toEqual(['http://localhost:8137/']);
  expect(working.served).toEqual([]);
  expect((await start({ packaged: false })).loaded).toEqual([PAGE]);
});

test('a second start of the app gives way to the first, which comes to the front', async () => {
  const second = await start({ alone: false });
  expect(second.quits).toBe(1);
  expect(second.windows).toEqual([]);
  expect(second.ipc).toEqual({});

  const first = await start({ alone: true });
  expect(first.quits).toBe(0);
  const [window] = first.windows;
  window.minimized = true;
  first.app['second-instance']();
  expect(window.restored).toBe(1);
  expect(window.focused).toBe(1);
  // With its window closed, as a Mac keeps an app open without one, it opens another.
  first.windows.length = 0;
  first.app['second-instance']();
  expect(first.windows.length).toBe(1);
});

test('the page may open sound inputs, the computer\'s sound and MIDI and keep the screen awake, but not a camera', async () => {
  const seen = await start();
  const allowed = (permission, details) => new Promise((resolve) => seen.permissions(null, permission, resolve, details));
  expect(await allowed('media', { requestingUrl: PAGE, mediaTypes: ['audio'] })).toBe(true);
  expect(await allowed('media', { requestingUrl: PAGE, mediaTypes: ['audio', 'video'] })).toBe(false);
  expect(await allowed('media', { requestingUrl: PAGE, mediaTypes: ['video'] })).toBe(false);
  expect(await allowed('display-capture', { requestingUrl: PAGE, mediaTypes: ['video', 'audio'] })).toBe(true);
  for (const permission of ['midi', 'midiSysex', 'screen-wake-lock', 'fullscreen', 'clipboard-sanitized-write']) {
    expect(await allowed(permission, { requestingUrl: PAGE }), permission).toBe(true);
  }
  expect(await allowed('geolocation', { requestingUrl: PAGE })).toBe(false);
  expect(await allowed('media', { requestingUrl: 'https://example.com/', mediaTypes: ['audio'] })).toBe(false);

  // A share asked for by the page gets the computer's sound; one from anywhere else, nothing.
  const shared = (request) => new Promise((resolve) => seen.displayMedia(request, resolve));
  const frame = { url: PAGE };
  expect(await shared({ frame })).toEqual({ video: frame, audio: 'loopback' });
  expect(await shared({ frame: { url: 'https://example.com/' } })).toBe(null);
  expect(await shared({ frame: null })).toBe(null);
});

// An OSC message with no arguments: its address and an empty list of type tags, each
// padded with zeros to a multiple of four bytes.
const padded = (text) => {
  const bytes = [...new TextEncoder().encode(text), 0];
  while (bytes.length % 4) bytes.push(0);
  return bytes;
};
const send = (port, address) => new Promise((resolve) => {
  const socket = dgram.createSocket('udp4');
  socket.send(new Uint8Array([...padded(address), ...padded(',')]), port, '127.0.0.1', () => {
    socket.close();
    resolve();
  });
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A port the system picks: one that nothing holds and a program may open. A port picked
// by number can be one the system keeps back, as Windows does with whole ranges of them.
const freePort = () => new Promise((resolve) => {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1', () => {
    const { port } = socket.address();
    socket.close(() => resolve(port));
  });
});
async function until(done) {
  for (let waited = 0; !done() && waited < 2000; waited += 10) await pause(10);
}

test('osc: a stop while the port opens leaves nothing listening, the newest request wins, and only the page may ask', async () => {
  const { ipc } = await start({}, ['--osc-local']);
  const got = [];
  const window = { isDestroyed: () => false, send: (channel, message) => got.push(message) };
  const page = { senderFrame: { url: PAGE }, sender: window };
  const stranger = { senderFrame: { url: 'https://example.com/' }, sender: window };
  const port = await freePort();
  let other = await freePort();
  while (other === port) other = await freePort();
  expect(await ipc['osc:listen'](stranger, port)).toEqual({ ok: false, why: 'not allowed' });

  // Switched on, then off again before the port has opened.
  const opening = ipc['osc:listen'](page, port);
  expect(await ipc['osc:close'](page)).toEqual({ ok: true });
  expect((await opening).ok).toBe(false);
  await send(port, '/pulsr/roll');
  await pause(100);
  expect(got).toEqual([]);
  // Nothing holds the port.
  const free = await listenOsc(port, () => {}, '127.0.0.1');
  // Compared whole, so that a port that cannot be had says why.
  expect({ ok: free.ok, why: free.why }).toEqual({ ok: true, why: undefined });
  free.close();

  // Of two requests in flight, the later one is the one that stays open.
  const one = ipc['osc:listen'](page, port);
  const two = ipc['osc:listen'](page, other);
  expect((await one).ok).toBe(false);
  expect(await two).toEqual({ ok: true, port: other });
  await send(port, '/pulsr/back');
  await send(other, '/pulsr/roll');
  await until(() => got.length > 0);
  await pause(50);
  expect(got).toEqual([{ address: '/pulsr/roll', args: [] }]);

  // Only the page may stop it.
  expect(await ipc['osc:close'](stranger)).toEqual({ ok: false, why: 'not allowed' });
  await send(other, '/pulsr/roll');
  await until(() => got.length > 1);
  expect(got.length).toBe(2);
  expect(await ipc['osc:close'](page)).toEqual({ ok: true });
});

test('osc: a port another program holds is reported, not shared', async () => {
  const port = await freePort();
  // Another program on the port, one that would let others share it.
  const other = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise((resolve) => other.bind(port, '127.0.0.1', resolve));
  try {
    expect(await listenOsc(port, () => {}, '127.0.0.1')).toEqual({ ok: false, why: 'the port is in use' });
  } finally {
    other.close();
  }
  // Once it has gone the port can be had, and had again straight after letting it go.
  for (let i = 0; i < 3; i++) {
    const heard = await listenOsc(port, () => {}, '127.0.0.1');
    expect(heard.ok).toBe(true);
    heard.close();
  }
});
