// The desktop app: one window showing the same page the site serves, built into `dist`.
// What the app adds is the computer's own sound. Where a browser makes the visitor pick a
// tab or a screen to share, the page's request is answered here, with whatever the
// computer is playing and no picker. It also listens on the network, when the page asks it
// to, for the OSC messages that control surfaces and VJ software send, and hands them on,
// and keeps the takes the page records.

import { app, BrowserWindow, ipcMain, Menu, net, protocol, session, shell } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listenOsc } from './osc.js';
import { keepTake } from './takes.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILT = path.join(HERE, '..', 'dist');
// The built page is served from an address of the app's own, so that it runs as a site
// does: its paths start at `/` and the browser counts it as secure, which sound capture
// and the analyser's worklet both need.
const SCHEME = 'app';
const HOME = `${SCHEME}://pulsr/`;
// `--dev` shows the page from Vite's dev server instead, for working on it. A packaged app
// ignores it, so that nothing else answering on that port is taken for the app's page.
const DEV = !app.isPackaged && process.argv.includes('--dev');
const START = DEV ? 'http://localhost:8137/' : HOME;
// `--osc-local` hears OSC from this computer alone, which no firewall has to allow.
const OSC_HOST = process.argv.includes('--osc-local') ? '127.0.0.1' : undefined;
// What the page may ask for: sound inputs and capture, the full screen, the clipboard for
// copying a link, MIDI controllers, and a screen kept awake while performing. A request
// for controllers arrives under the name of the wider one, for system exclusive messages,
// though the page asks for none of those.
const ALLOWED = new Set(['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'midi', 'midiSysex', 'screen-wake-lock']);

const ours = (url) => typeof url === 'string' && url.startsWith(START);

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Chromium on Linux hears the computer's sound through PulseAudio or PipeWire only with
// this switched on.
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'PulseaudioLoopbackForScreenShare');

// A file of the built page, or nothing for an address that leads outside it.
function serve(request) {
  const { host, pathname } = new URL(request.url);
  const file = path.join(BUILT, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
  const inside = path.relative(BUILT, file);
  if (host !== 'pulsr' || inside.startsWith('..') || path.isAbsolute(inside)) return new Response(null, { status: 404 });
  return net.fetch(pathToFileURL(file).toString());
}

function wire() {
  if (!DEV) protocol.handle(SCHEME, serve);

  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    // Sound inputs only: a request that would open a camera as well is refused.
    const camera = permission === 'media' && (details.mediaTypes ?? []).includes('video');
    callback(ours(details.requestingUrl) && ALLOWED.has(permission) && !camera);
  });

  // The page's request to share a screen. A share has to carry a picture, so it gets the
  // window's own, which the page drops at once; the sound is the computer's.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (!request.frame || !ours(request.frame.url)) callback(null);
    else callback({ video: request.frame, audio: 'loopback' });
  });
}

// What is listening for OSC, while the page has asked for it, and a count of the requests
// to listen or to stop, by which a port that opens after a later request is closed again.
let listening = null;
let requests = 0;

function closeOsc() {
  requests += 1;
  listening?.close();
  listening = null;
}

// Listens on `port` and sends the messages meant for pulsr on to `page`. Resolves to
// { ok, port }, or { ok: false, why } where the port cannot be had or a later request
// came in while it was opening.
async function hearOsc(port, page) {
  closeOsc();
  const request = requests;
  const result = await listenOsc(port, (message) => {
    if (!page.isDestroyed() && message.address.startsWith('/pulsr/')) page.send('osc', message);
  }, OSC_HOST);
  if (request !== requests) {
    if (result.ok) result.close();
    return { ok: false, why: 'replaced by a later request' };
  }
  if (!result.ok) return result;
  listening = result;
  return { ok: true, port };
}

function menu() {
  const mac = process.platform === 'darwin';
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    // Copy, paste and select all in the options' text box: on a Mac those keys work only
    // through this menu.
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'reload' }, { role: 'toggleDevTools' }] },
    { role: 'windowMenu' },
  ]);
}

function open() {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 420,
    minHeight: 320,
    title: 'pulsr',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    show: false,
    // The page's way of asking for what only the app can do. The page itself stays sandboxed.
    webPreferences: { preload: path.join(HERE, 'preload.cjs') },
  });
  window.on('closed', closeOsc);
  window.once('ready-to-show', () => window.show());
  // Links leave for the visitor's browser, and the window stays on the page.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!ours(url)) event.preventDefault();
  });
  window.loadURL(START);
}

// One app at a time: starting it again brings the window that is open to the front.
const first = app.requestSingleInstanceLock();
if (!first) app.quit();

app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows();
  if (!window) {
    open();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.focus();
});

if (first) app.whenReady().then(() => {
  wire();
  // The addresses other devices reach this computer at, for the page to show a sender.
  ipcMain.handle('osc:addresses', (event) => (ours(event.senderFrame?.url)
    ? Object.values(os.networkInterfaces()).flat().filter((at) => at && at.family === 'IPv4' && !at.internal).map((at) => at.address)
    : []));
  ipcMain.handle('osc:listen', (event, port) => (ours(event.senderFrame?.url) ? hearOsc(port, event.sender) : { ok: false, why: 'not allowed' }));
  ipcMain.handle('osc:close', (event) => {
    if (!ours(event.senderFrame?.url)) return { ok: false, why: 'not allowed' };
    closeOsc();
    return { ok: true };
  });
  // A take the page recorded, kept in the computer's videos folder.
  ipcMain.handle('take:save', async (event, take) => {
    if (!ours(event.senderFrame?.url)) return { ok: false, why: 'not allowed' };
    try {
      return await keepTake(path.join(app.getPath('videos'), 'pulsr'), take);
    } catch (error) {
      return { ok: false, why: error.message };
    }
  });
  Menu.setApplicationMenu(menu());
  open();
  // A Mac's apps stay open without a window, and get one back from the dock.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) open();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
