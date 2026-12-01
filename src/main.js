import { Ridge } from './ridge/ridge.js';
import { PARAMS } from './ridge/params.js';
import { FrameRing, MOST_HOLD_SEC } from './audio/frame-ring.js';
import { createCapture } from './audio/capture.js';
import { dropped, picked, title } from './audio/files.js';
import { better, currentOf, isLoopback, plain } from './audio/inputs.js';
import { createDemo } from './audio/demo-source.js';
import { createIntro } from './ui/intro.js';
import { appFor, detect, named, offerFor } from './ways.js';
import { createPoster } from './ui/poster.js';
import { createStatus } from './ui/status.js';
import { createInputs } from './ui/inputs.js';
import { createTransport } from './ui/transport.js';
import { createDiagnostics } from './ui/diagnostics.js';
import { createStage } from './scene/stage.js';
import { createPace } from './scene/pace.js';
import { HistoryRows } from './scene/history-rows.js';
import { posterWidth } from './scene/view-math.js';
import { createRidgeMesh, WIDTH as ROW_WIDTH } from './scene/ridge-mesh.js';
import { createPanel } from './ui/panel.js';
import { createControlList } from './ui/list.js';
import { FLOWS, LAYOUTS, PRESET_COLOURS, SETTINGS, decode, defaults, encode, readLook, writeLook } from './settings.js';
import { findPalette, findGradient } from './palettes.js';
import { LOCKS, ROLLED, ROLLED_WILD, lockedNames, roll, rollView } from './roll.js';
import { createBank, readBank, writeBank } from './bank.js';
import { createPrefs } from './prefs.js';
import { createAuto, readAuto } from './auto.js';
import { createTaps } from './tempo.js';
import { createRecorder } from './record.js';
import { readTarget, targets, valueAt } from './control/targets.js';
import { createMapping, createMidi, createPresses, keyOf } from './control/midi.js';
import { routeOsc } from './control/osc-route.js';
import { createWaiting } from './control/waiting.js';
import { findEntry } from './looks/index.js';
import { createShared } from './looks/shared.js';
import { createBackdrop } from './scene/backdrop.js';

const BANDS = 64;
const WIDTH = BANDS * 2;
// A share that has been silent this long gets a hint, in ms.
const SILENT_HINT_MS = 4000;
// How long a passing notice stays in the status line, in ms.
const NOTICE_MS = 2000;
// How long after the music starts the camera begins to drift, in ms.
const DRIFT_AFTER_MS = 600;
// How long the camera takes to return to the cover, in seconds.
const TO_COVER_SECONDS = 1.4;
// With `pause` on, the ridge holds still once nothing louder than this peak (about -60 dB)
// has arrived for this long, in ms.
const SILENT_PEAK = 0.001;
const PAUSE_AFTER_MS = 1000;
// How far an arrow key moves through a file.
const SEEK_STEP_SEC = 10;
// World height the cover allows for peaks above its back row, for the poster's shape.
const PEAK_ROOM = 1.5;

const $ = (id) => document.getElementById(id);
const canvas = $('ridge');
const query = new URLSearchParams(location.search);

// Where the page is and what works there. `?as=firefox-linux` and the like show the page
// as another setup sees it.
const seenAs = named(query.get('as'));
const where = seenAs ?? detect(navigator);
const offer = offerFor(where, { displayMedia: !!seenAs || !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) });
const canShare = offer.ways.includes('tab');

const ring = new FrameRing(WIDTH);
const params = { ...PARAMS };
const ridge = new Ridge(params, BANDS);
// The uniforms every part of a look reads: time, the sound's signals, the palette's colours.
const shared = createShared(BANDS);
let stage = null;
let mesh = null;
let backdrop = null;
let panel = null;
// The control list, a sheet that opens beside the options.
let list = null;
// Set when the look's slots changed, so the ridge or the filters are rebuilt once, on the
// next frame, however many settings a preset changed together.
let staleLook = false;
let staleFilters = false;
// The entries of the look in use, for those that do something of their own each frame.
let looking = [];
// What is behind the ridge at a screen point, as a colour node: the backdrop's picture, or
// the background colour.
let groundAt = () => shared.background;
let filtering = [];
// Every setting's value by name; changed only through set().
const values = defaults();
// What is remembered on this device from one visit to the next.
const prefs = createPrefs((() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})());
// What the ridge draws while nothing is shared.
const demo = createDemo(values, BANDS);
// Set when a change should show on the cover at once instead of row by row.
let refill = false;
// The look and view carried in the address after `#`.
const link = decode(location.hash.slice(1));
// A view from the link, waiting for the music to start: the cover has its own.
let linkView = link.view;
let optionsOpen = false;
// The status line's buttons for `pause` and for looks that change by themselves, which
// show whether each is on.
let pauseKey = null;
let autoKey = null;
// The cover and the introduction are the way in. Once something has played, stopping
// leaves the ridge up with its controls instead of going back to them.
let onboarded = false;
// What the start button starts: the last kind of source that worked.
let startRoute = canShare ? 'tab' : 'mic';
// Set while a start is waiting on the browser, so a second one cannot begin.
let starting = false;
// When sound was last heard, on the frame clock (ms).
let heardAt = -Infinity;

const stats = { frames: 0, paints: 0, peak: 0, quietSince: null };

// The file that is playing, as the player last told it: { name, index, count }.
let track = null;
// Set once this visit has moved to the computer's own sound unasked, so it happens once.
let moved = false;

// What each source is called in the status line.
const LISTENING = {
  tab: 'Listening to a shared tab',
  screen: 'Listening to this computer’s sound',
  system: 'Listening to this computer’s sound',
  mic: where.desktop ? 'Listening to the mic / line in' : 'Listening through the microphone',
  test: 'Playing the test signal',
};
function listening(route) {
  if (route === 'files' && track) {
    const place = track.count > 1 ? ` (${track.index + 1} of ${track.count})` : '';
    return `Playing ${title(track)}${place}`;
  }
  if (route === 'mic' && capture.label) {
    const name = plain(capture.label);
    return isLoopback(name) ? `Listening to this computer through “${name}”` : `Listening through “${name}”`;
  }
  return LISTENING[route] ?? 'Listening';
}
// What the start button says for each source, and the stop button while it plays.
const START = { tab: 'share a tab', screen: 'share system audio', system: 'listen', mic: 'listen', files: 'play' };
const STOP = { tab: 'stop sharing', screen: 'stop sharing', system: 'stop listening', files: 'pause' };
// What the ridge draws once stopped: silence, so it is plain that nothing is heard.
const quiet = {
  read(t, out) {
    out.fill(0);
    return true;
  },
};

// ---- modules -------------------------------------------------------------------------

// The capture needs a log before the panel that shows it exists.
const log = (text) => diagnostics.log(text);

const capture = createCapture({
  log,
  onEnded: (notice) => end(notice),
  // A take follows a file from its start to its end, and the sound stops with the take.
  onPlayback(event) {
    if (recorder.heard(event) && event.event === 'end') end();
  },
  onTrack(next) {
    track = next;
    if (document.body.dataset.view === 'live' && capture.kind === 'files') status.say(listening('files'));
    showSourceKeys();
  },
  onFrames({ positions, levels, peak }) {
    const at = performance.now() / 1000;
    for (let f = 0; f < positions.length; f++) ring.push(positions[f], levels, f * WIDTH, at);
    stats.frames += positions.length;
    if (peak > stats.peak) stats.peak = peak;
    if (peak > SILENT_PEAK) heardAt = performance.now();
  },
});
const intro = createIntro({
  where,
  offer,
  app: appFor(where),
  // Files are picked first; the pick is what starts them.
  onStart: (route) => (route === 'files' ? openPicker() : begin(route)),
  onClose: () => toCover(),
});
const status = createStatus({ onToggle: () => startOrStop() });
const inputs = createInputs({ onPick: (input) => switchTo(input) });
const transport = createTransport({ onSeek: (seconds) => capture.seek(seconds) });
// The keys that belong to one kind of source, shown only while it plays.
let nextKey = null;
let backKey = null;
let inputKey = null;
createPoster({ onPrompt: () => openIntro() });
const diagnostics = createDiagnostics({
  capture,
  onTestSignal: () => begin('test'),
  onStart: (route) => begin(route),
  onStop: () => end(),
});

// ---- the page ------------------------------------------------------------------------

// cover: the ridge between its two lines of type, moving to a made-up signal.
// intro: the introduction over it. asking: the same, while the browser's picker is open.
// live: the ridge alone, moving to what is shared, with a line of tips under it.
// stopped: the ridge alone and silent, with the status line and its start button.
function setView(view) {
  const was = document.body.dataset.view;
  document.body.dataset.view = view;
  const staged = view === 'live' || view === 'stopped';
  // Dragging is for the ridge on its own.
  if (stage) stage.controls.enabled = staged;
  if (!staged) {
    status.hide();
    setOptions(false);
    switchPerformance(false);
  }
  // A picture blacked out or held belongs to the music it was held over.
  if (!staged || (was === 'live' && view !== 'live')) {
    switchBlackout(false);
    switchFreeze(false);
  }
  if (view !== 'live') inputs.close();
  if (view !== 'intro' && view !== 'asking') intro.hide();
}

// Whether the ridge is up on its own, playing or stopped.
const onStage = () => document.body.dataset.view === 'live' || document.body.dataset.view === 'stopped';

function toCover() {
  setView('cover');
  if (stage) stage.showCover(TO_COVER_SECONDS);
}

// The line that says nothing can be drawn, once that is so. From then on the page starts
// nothing, and the introduction says only this.
let undrawable = '';

function openIntro(options = {}) {
  setView('intro');
  if (undrawable) intro.fail(undrawable);
  else intro.open(options);
}

// Stops for good with `notice`: there is no picture to play to.
function giveUp(notice) {
  undrawable = notice;
  openIntro();
}

function toLive(route) {
  // With the ridge already up, playing or stopped, the camera stays where it was left.
  const resumed = onStage();
  setView('live');
  status.show(listening(route), STOP[route] ?? 'stop');
  showSourceKeys();
  onboarded = true;
  if (route in START) startRoute = route;
  if (resumed) return;
  if (stage) stage.goLive({ view: linkView, drift: values.drift, delayMs: DRIFT_AFTER_MS });
  linkView = null;
}

// The ridge stays up, silent, with the status line offering a start. `notice` is a line
// about a start that just went wrong.
function toStopped(notice = '') {
  setView('stopped');
  // The nudge is for the first time sound plays; from here on the status line shows.
  document.body.classList.add('handled');
  // Files that are still in line carry on from where they stopped; with none left, the
  // start button opens the file picker.
  const paused = startRoute === 'files' && capture.queued > 0;
  status.show(paused ? 'Paused' : 'Not listening', startRoute === 'files' && !paused ? 'open files' : START[startRoute]);
  showSourceKeys();
  if (notice) status.hint(notice);
}

// Whether the visitor's own files are up: playing, or paused with some still in line.
function filesUp() {
  const view = document.body.dataset.view;
  return (view === 'live' && capture.kind === 'files') || (view === 'stopped' && startRoute === 'files' && capture.queued > 0);
}

// The keys for the next file, the one before and for choosing an input show while they
// have something to do, and the seek bar while files are up.
function showSourceKeys() {
  const live = document.body.dataset.view === 'live';
  if (nextKey) nextKey.hidden = !(live && capture.kind === 'files' && capture.queued > 1);
  if (backKey) backKey.hidden = !(live && capture.kind === 'files');
  if (inputKey) inputKey.hidden = !(live && capture.kind === 'microphone');
  document.body.classList.toggle('files', filesUp());
  showProgress();
}

function showProgress() {
  transport.update(filesUp() ? capture.progress : null);
}

// Moves the file that is up by `seconds`, forwards or back.
function seekBy(seconds) {
  const now = filesUp() && capture.progress;
  if (!now) return;
  capture.seek(now.time + seconds);
  showProgress();
}

function startOrStop() {
  const view = document.body.dataset.view;
  if (view === 'live') end();
  else if (view !== 'stopped') return;
  else if (startRoute === 'files' && capture.queued === 0) openPicker();
  else begin(startRoute);
}

function setOptions(open) {
  optionsOpen = open;
  if (open) panel?.show();
  else {
    panel?.hide();
    list?.hide();
    // A learn left waiting would tie the next pad or knob moved, out of sight, for good.
    if (learning) {
      learning = null;
      panel?.showLearn('learn');
    }
  }
  document.body.classList.toggle('options', open);
}

// The options open over the ridge on its own, and over the cover for tuning its look.
function toggleOptions() {
  const view = document.body.dataset.view;
  if (performing || (!onStage() && view !== 'cover')) return;
  if (view === 'live') document.body.classList.add('handled');
  setOptions(!optionsOpen);
}

// `payload` is what the source plays where it plays something of the visitor's: their files.
async function begin(route, payload) {
  if (starting || undrawable) return;
  starting = true;
  // A start from the introduction keeps it up, busy, while the browser asks.
  const asked = document.body.dataset.view === 'intro';
  if (asked) setView('asking');
  intro.setBusy(true);
  // The silence timer restarts with every new capture.
  stats.quietSince = null;
  let result;
  try {
    if (route === 'mic') result = await capture.microphone();
    else if (route === 'files') result = await capture.files(payload);
    else if (route === 'test') result = await capture.testSignal();
    else result = await capture.share(route);
  } catch (error) {
    log(`start failed: ${error.name}: ${error.message}`);
    capture.stop();
    result = { ok: false, why: 'error', error };
  } finally {
    starting = false;
  }
  // A source can end while it starts, as a file the browser cannot play does; end() has
  // already said why.
  if (result.ok && capture.kind === 'none') return;
  if (result.ok) {
    toLive(route);
    if (result.waiting) awaitClick();
    if (route === 'mic') offerInputs();
    return;
  }
  // Past the way in, a start that fails is explained in the status line.
  if (onboarded) {
    toStopped(intro.explain(route, result));
    return;
  }
  if (route === 'tab' || route === 'screen') intro.showGuide(route);
  openIntro({ notice: intro.explain(route, result), at: route === 'tab' || route === 'screen' ? 3 : undefined });
}

// `notice` is a line about why the sound stopped, where it stopped by itself.
function end(notice = '') {
  capture.stop();
  stats.quietSince = null;
  // A stop counts as silence at once, so a ridge that pauses keeps its last picture.
  heardAt = -Infinity;
  if (onboarded) toStopped(notice);
  else if (notice) openIntro({ notice });
  else toCover();
}

// ---- files and inputs ----------------------------------------------------------------

function openPicker() {
  $('picker').click();
}

// Plays what was picked or dropped, or says that none of it was music.
function playFiles(list) {
  if (list.length > 0) {
    begin('files', list);
    return;
  }
  const notice = intro.explain('files', { why: 'nofiles' });
  if (onStage()) status.hint(notice);
  else openIntro({ notice });
}

// A browser holds sound back until the page has been clicked, which a file dropped from
// another window is not. The next click or key lets it play.
function awaitClick() {
  status.hint('Click anywhere to start the music');
  const wake = () => {
    window.removeEventListener('pointerdown', wake);
    window.removeEventListener('keydown', wake);
    status.hint('');
    capture.wake().catch((error) => log(`wake failed: ${error.name}: ${error.message}`));
  };
  window.addEventListener('pointerdown', wake);
  window.addEventListener('keydown', wake);
}

// Once an input is in use the browser names the others. Where one of them is the
// computer's own sound and a microphone was opened, it moves there, or says how to.
async function offerInputs() {
  const list = await capture.inputs();
  if (capture.kind !== 'microphone' || isLoopback(capture.label)) return;
  const target = moved ? null : better(list, capture.label);
  if (target) {
    moved = true;
    status.hint(`Moving to “${target.label}”, which is this computer’s own sound. Allow it if the browser asks`);
    await switchTo(target);
    return;
  }
  const loopback = list.find((input) => input.loopback);
  if (loopback) status.hint(`“${loopback.label}” is this computer’s own sound: press I to listen to it instead`);
}

async function switchTo(input) {
  if (capture.kind !== 'microphone' || input.id === capture.inputId || input.label === plain(capture.label)) return;
  const result = await capture.switchInput(input.id);
  if (document.body.dataset.view !== 'live') return;
  stats.quietSince = null;
  status.hint(result.ok ? '' : `“${input.label}” was not allowed, so nothing changed`);
  status.say(listening('mic'));
}

async function chooseInput() {
  if (inputs.isOpen) {
    inputs.close();
    return;
  }
  if (document.body.dataset.view !== 'live' || capture.kind !== 'microphone') return;
  const list = await capture.inputs();
  if (list.length > 0) inputs.open(list, currentOf(list, capture.inputId, capture.label)?.id);
}

$('picker').addEventListener('change', (event) => {
  const list = picked(event.target.files);
  // Emptied, so that picking the same files again counts as a change.
  event.target.value = '';
  playFiles(list);
});

// Files held over the page: the page says so while they are, and plays them when let go.
let dropTimer = null;
const carriesFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  document.body.classList.add('dropping');
  // No event says the files have left the window, so the notice goes when these stop.
  clearTimeout(dropTimer);
  dropTimer = setTimeout(() => document.body.classList.remove('dropping'), 200);
});
window.addEventListener('drop', async (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  clearTimeout(dropTimer);
  document.body.classList.remove('dropping');
  playFiles(await dropped(event.dataTransfer));
});

// Nothing draws after the graphics device is lost, so the page stops and says so.
function lost(info) {
  log(`graphics lost: ${info && info.message}`);
  end();
  giveUp('The graphics stopped. Reload the page to start again.');
}

// What a change of preset leaves alone, beside the preset itself.
const COLOUR = new Set(['preset', 'palette', 'colours']);
const NOTHING = new Set();
// What a roll leaves alone as well, though it changes the preset: how the ridge answers
// the music, and the camera's drift.
const UNROLLED = new Set(['gamma', 'floorCut', 'gain', 'attack', 'decay', 'rising', 'drift']);
const EVERYTHING = new Set(SETTINGS.map((s) => s.name));

// Every setting as the look that is on brought it: as the preset, the bank's slot, the
// random look or the link left it, before anything was moved by hand since.
const brought = {};
function keepBrought() {
  Object.assign(brought, values);
}

// Puts a setting back as the look brought it.
function putBack(name) {
  if (name in brought && values[name] !== brought[name]) set(name, brought[name]);
}

// The one way a setting changes: from the panel, a key or the link. A change of preset
// leaves the settings named in `kept` as they are.
function set(name, value, kept = NOTHING) {
  if (name === 'preset') {
    const changed = values.preset !== value;
    values.preset = value;
    if (changed) {
      // A preset brings its own defaults for everything but colour. Only what differs is
      // set, so a setting that holds its value is not started afresh.
      const base = defaults(value, values.palette);
      for (const s of SETTINGS) if (!COLOUR.has(s.name) && !s.sticky && !kept.has(s.name) && values[s.name] !== base[s.name]) set(s.name, base[s.name]);
      // A scene brings its colours with it; the other presets leave the colours alone.
      if (PRESET_COLOURS[value]) {
        const own = defaults(value);
        set('palette', own.palette);
        set('colours', own.colours);
      }
      keepBrought();
    }
  } else if (name === 'palette') {
    const palette = findPalette(value);
    values.palette = palette.name;
    values.colours = palette.gradients[0].name;
  } else if (name === 'colours') {
    values.colours = findGradient(findPalette(values.palette), value).name;
  } else {
    values[name] = value;
  }
  if (name === 'speed') ridge.setParams({ rowMs: 1000 / values.speed });
  else if (name in PARAMS) ridge.setParams({ [name]: values[name] });
  if (name === 'palette' || name === 'colours') applyPalette();
  if (name in PARAMS || name === 'speed' || name.startsWith('demo')) refill = true;
  if (name === 'shape' || name === 'line' || name === 'tint' || name === 'backdrop') staleLook = true;
  if (name === 'filter' || name === 'filter2') staleFilters = true;
  if (name === 'rows' || name === 'spacing' || name === 'tilt' || name === 'preset' || name === 'shape') applyLayout();
  if (name === 'fov' && stage) stage.setFov(values.fov);
  if (name === 'drift' && stage && onStage()) stage.setDrift(values.drift);
  if (name === 'pause') pauseKey?.setAttribute('aria-pressed', String(values.pause));
  applyValues();
  if (panel) panel.refresh();
}

// A sleeve layout is fitted to the poster and seen flat on the cover; the others are open.
// A shape that is not the flat ridge brings its own.
const layout = () => {
  const own = findEntry('shape', values.shape).layout;
  const staged = LAYOUTS[values.preset] ?? LAYOUTS.division;
  // A shape's own layout is tuned for a long lens; a preset with a wide one stands back from it.
  return own ? { ...own, framing: own.framing * (staged.back ?? 1) } : staged;
};
const isSleeve = () => layout().sleeve;

// On the sleeve the line setting is the width at a poster of this many pixels; it is scaled
// with the poster, within limits, so the ridge keeps its weight from a phone to a large screen.
const LINE_AT_POSTER = 560;

function applyValues() {
  if (!mesh) return;
  const fitted = Math.min(1.6, Math.max(0.7, posterWidth(window.innerWidth, window.innerHeight) / LINE_AT_POSTER));
  mesh.setValues({ ...values, flow: FLOWS.indexOf(values.flow), lineWidth: values.lineWidth * (isSleeve() ? fitted : 1) });
}

// The camera's front view follows the layout, and on the sleeve the poster's shape follows
// the rows' reach and the tilt.
function applyLayout() {
  const sleeve = isSleeve();
  const depth = (values.rows - 1) * values.spacing;
  const tilt = (values.tilt * Math.PI) / 180;
  const ratio = sleeve ? (depth * Math.sin(tilt) + PEAK_ROOM * Math.cos(tilt)) / ROW_WIDTH : 1;
  document.documentElement.style.setProperty('--poster-ratio', ratio.toFixed(4));
  document.body.classList.toggle('sleeve', sleeve);
  const own = layout();
  if (stage) {
    stage.setLayout({
      depth, sleeve, framing: own.framing, target: own.target, orbit: own.orbit, spin: own.spin, fits: own.fits,
      tilt: own.tilt ?? values.tilt, ownTilt: own.tilt !== undefined,
    });
  }
}

// Puts the ridge together from the look's slots.
function applyLook() {
  staleLook = false;
  const look = { shape: findEntry('shape', values.shape), line: findEntry('line', values.line), tint: findEntry('tint', values.tint) };
  const behind = findEntry('backdrop', values.backdrop);
  // An entry may have changed the palette's colours as it went; with a change of entries
  // they start again from the palette's own.
  const entries = [...Object.values(look), behind];
  if (entries.some((entry, i) => entry !== looking[i])) applyPalette();
  looking = entries;
  staleLook = false;
  // A look made ahead of time is put on as it is, where it is this look.
  const made = takeAhead(lookKey(values, shared.light.value));
  const set = made ? backdrop.put(made.behind) : backdrop.set(behind);
  groundAt = set.groundAt;
  if (made) mesh.putLook(made.ridge);
  else mesh.setLook(ridgeLook(look, set));
  // The filters read the backdrop's picture too.
  staleFilters = true;
  chainAhead = made ? { chain: made.chain } : null;
  applyValues();
}

// What the ridge is made from: the look's entries, and what the backdrop `set` gives it.
const ridgeLook = (look, set) => ({ ...look, ground: set.behindRidge, veil: set.veil, solid: set.solid, groundAt: set.pictured ? set.groundAt : null });

function applyFilters() {
  staleFilters = false;
  filtering = [findEntry('filter', values.filter), findEntry('filter', values.filter2)];
  if (chainAhead) stage.putFilters(chainAhead.chain);
  else stage.setFilters(filtering, { ...shared, ground: groundAt });
  chainAhead = null;
}

// ---- the next look, made ahead --------------------------------------------------------

// A look that changes by itself is made before it is due, while the one before is still
// drawn, and its shaders are compiled in the background: compiling them as the look is put
// on would hold the picture still for as long as it took. `ahead` is that look:
// `{ plan, key, parts, ready }`, where `plan` is what the change will be, `key` what the
// look is made from and `parts` its backdrop, ridge and chain of filters. It is put on only
// if the change turns out to be the look it was made for; any other is built as it comes.
let ahead = null;
// Set while a look is being compiled, which is done for one at a time.
let preparing = null;
// The chain of filters of a look just put on from `ahead`, for applyFilters(): `{ chain }`.
let chainAhead = null;

const SLOT_OF = { shape: 'shape', line: 'line', tint: 'tint', backdrop: 'backdrop', filter: 'filter', filter2: 'filter' };
// What a look is made from: its six entries, and whether it is built for a light background.
const lookKey = (of, light) => [...Object.keys(SLOT_OF).map((name) => findEntry(SLOT_OF[name], of[name]).name), light].join(' ');
const lightOf = (colour) => (0.2126 * colour.r + 0.7152 * colour.g + 0.0722 * colour.b > 0.18 ? 1 : 0);

function letGo(parts) {
  parts.behind.dispose();
  parts.ridge.dispose();
  stage.dropFilters(parts.chain);
}

// The parts of the look made ahead, if it is ready and is the look `key` asks for.
function takeAhead(key) {
  if (!ahead || !ahead.ready || ahead.key !== key) return null;
  const { parts } = ahead;
  ahead = null;
  return parts;
}

// Gives up the look made ahead. One still being compiled is let go once that is over.
function dropAhead() {
  const made = ahead;
  ahead = null;
  if (!made || !made.parts) return;
  if (made.busy) made.dropped = true;
  else letGo(made.parts);
}

// Makes the look that `after` describes (every setting as it will be) and starts
// compiling it. `plan` is the change it is made for.
function makeAhead(plan, after) {
  const gradient = findGradient(findPalette(after.palette), after.colours);
  // A look may be built differently for a light background and a dark one.
  const light = lightOf(shared.background.value.clone().set(gradient.background));
  const made = { plan, key: lookKey(after, light), parts: null, ready: false, busy: false, dropped: false };
  ahead = made;
  const lightNow = shared.light.value;
  shared.light.value = light;
  try {
    made.parts = stage.atFullSize(() => {
      const look = { shape: findEntry('shape', after.shape), line: findEntry('line', after.line), tint: findEntry('tint', after.tint) };
      const behind = backdrop.make(findEntry('backdrop', after.backdrop));
      let ridged = null;
      try {
        ridged = mesh.makeLook(ridgeLook(look, behind));
        const chain = stage.makeFilters([findEntry('filter', after.filter), findEntry('filter', after.filter2)], { ...shared, ground: behind.groundAt });
        return { behind, ridge: ridged, chain };
      } catch (error) {
        behind.dispose();
        ridged?.dispose();
        throw error;
      }
    });
  } catch (error) {
    // Left in place with nothing made, so that it is not tried again before the change.
    log(`a look could not be made ahead: ${error && error.message}`);
    return;
  } finally {
    shared.light.value = lightNow;
  }
  const { parts } = made;
  made.busy = true;
  preparing = stage.prepare([parts.behind.group, parts.ridge.group], parts.chain, (tick) => parts.behind.frame(tick)).then(
    () => { made.ready = true; },
    (error) => { log(`a look could not be compiled ahead: ${error && error.message}`); },
  ).finally(() => {
    preparing = null;
    made.busy = false;
    if (made.dropped) letGo(parts);
    else if (!made.ready && ahead === made) dropAhead();
  });
}

// Works out the change that will come due next, and makes its look.
function planAhead() {
  if (auto.mode === 'bank') {
    const n = bank.step(slotOn, 1);
    const kept = n && n !== slotOn ? bank.get(n) : null;
    const look = kept && readLook(kept.look);
    if (!look) return;
    // Every setting as loading the slot will leave it.
    const base = defaults(look.values.preset, look.values.palette);
    const after = { ...values };
    for (const s of SETTINGS) if (!STICKY.has(s.name)) after[s.name] = s.name in look.values ? look.values[s.name] : base[s.name];
    makeAhead({ slot: n }, after);
    return;
  }
  const rolled = pickRoll();
  makeAhead({ rolled, wild }, { ...values, ...Object.fromEntries(rolled.names.map((name) => [name, rolled.next[name]])) });
}

// The palette's colours as the look's parts see them. An entry's `frame` may move them
// away from the palette's own for as long as it is in use.
function setColours({ background, stops, ink }) {
  if (background !== undefined) {
    shared.background.value.set(background);
    const c = shared.background.value;
    const light = lightOf(c);
    // A look may be built differently for a light background and a dark one.
    if (light !== shared.light.value) staleLook = true;
    shared.light.value = light;
    if (stage) stage.setBackground(shared.background.value);
  }
  if (stops) stops.forEach((colour, i) => shared.stops[i].value.set(colour));
  if (ink !== undefined) shared.ink.value.set(ink);
}

// Runs the made-up signal for as long as the rows hold, ending now, so the whole ridge
// shows the current settings.
function fillFromDemo() {
  const now = performance.now() / 1000;
  for (let t = now - (ridge.capacity * params.rowMs) / 1000; t < now; t += 1 / 60) ridge.advance(t, demo);
  refill = false;
}

function applyPalette() {
  const palette = findPalette(values.palette);
  const gradient = findGradient(palette, values.colours);
  const style = document.documentElement.style;
  style.setProperty('--background', gradient.background);
  style.setProperty('--text', gradient.text);
  gradient.stops.forEach((colour, i) => style.setProperty(`--c${i + 1}`, colour));
  setColours({ background: gradient.background, stops: gradient.stops, ink: gradient.text });
}

// The palette after the one in use, in the order the list has them.
function nextPalette() {
  const { choices } = SETTING.get('palette');
  set('palette', choices[(choices.indexOf(findPalette(values.palette).name) + 1) % choices.length]);
}

// The preset `by` places along the list from the one in use, coming round at either end.
function stepPreset(by) {
  const { choices } = SETTING.get('preset');
  const i = Math.max(choices.indexOf(values.preset), 0);
  set('preset', choices[(i + by + choices.length) % choices.length]);
}

function nextColours() {
  const gradients = findPalette(values.palette).gradients;
  const i = gradients.indexOf(findGradient(findPalette(values.palette), values.colours));
  set('colours', gradients[(i + 1) % gradients.length].name);
}

// Every setting and the camera's view as they stood before each roll, the newest last,
// for stepping back to a look that went by too fast. No more than this many are kept.
const passed = [];
const MOST_PASSED = 50;
// Whether a roll goes further: every slider of the shape, the depth and the camera, and
// the camera's own place, as well as the look. The options have a box for it.
let wild = false;

// What a roll is to leave as it is: names from LOCKS, kept from one visit to the next.
let locked = prefs.get('locked', []).filter((name) => Object.hasOwn(LOCKS, name));

function setLock(name, on) {
  locked = on ? [...new Set([...locked, name])] : locked.filter((other) => other !== name);
  prefs.set('locked', locked);
  // A look made ahead was rolled without this.
  dropAhead();
}

// Keeps the look and the view as they are now, for Shift+R to go back to.
function remember() {
  passed.push({ values: { ...values }, view: stage.getView() });
  if (passed.length > MOST_PASSED) passed.shift();
}

// A look at random that differs from the one that is on: the settings a roll may change,
// with what is locked left out, and what each is to be.
function pickRoll(given = null) {
  const still = lockedNames(locked);
  const names = (wild ? ROLLED_WILD : ROLLED).filter((name) => !still.has(name));
  let next = given ?? roll(Math.random, wild);
  while (names.every((name) => next[name] === values[name])) next = roll(Math.random, wild);
  return { names, next, still };
}

// Puts on a look at random, keeping what it replaces. What is locked stays as it is.
// `given` is a roll made earlier, to be put on now if it still can be.
function putRoll(given = null) {
  const { names, next, still } = pickRoll(given);
  remember();
  const kept = new Set([...UNROLLED, ...still]);
  for (const name of names) set(name, next[name], kept);
  keepBrought();
  if (wild) stage.roam(rollView());
  autoTimer.reset();
}

function rollLook() {
  putRoll();
}

// Back to every setting and the view as the last roll found them.
function unrollLook() {
  const before = passed.pop();
  if (!before) return;
  set('preset', before.values.preset, EVERYTHING);
  for (const s of SETTINGS) if (values[s.name] !== before.values[s.name]) set(s.name, before.values[s.name]);
  keepBrought();
  stage.setView(before.view);
  // The look gone back to has a whole turn before a look that changes by itself replaces it.
  autoTimer.reset();
}

function togglePause() {
  set('pause', !values.pause);
}

let noticeTimer = null;

// Says `notice` in the status line for a moment.
function notify(notice) {
  status.hint(notice);
  status.stir();
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    if ($('hint').textContent === notice) status.hint('');
  }, NOTICE_MS);
}

// The camera's view as a look carries it: none while the camera drifts, since a drifting
// camera has no view to keep.
const viewNow = () => (stage && !stage.isDrifting() ? stage.getView() : null);

// The look as text, for the options to show.
const lookText = () => writeLook(values, viewNow());

// Puts the current look on the clipboard as text, to be pasted into the options of
// another pulsr, on the site or in the desktop app. It goes in the address bar as well,
// so that loading the page again opens on the same look.
async function copyLook() {
  const text = encode(values, viewNow());
  let notice = 'Look copied';
  try {
    // The address keeps what the page was opened with (?webgl and the like); only the look changes.
    history.replaceState(null, '', location.pathname + location.search + (text ? `#${text}` : ''));
    await navigator.clipboard.writeText(lookText());
  } catch {
    notice = 'Could not copy: the look is in the box below';
  }
  notify(notice);
  return notice.toLowerCase();
}

// Puts on a look read from a link or from text, and its view if it has one. The settings
// named in `kept` stay as they are.
function openLook(look, kept = NOTHING) {
  applyLink(look, kept);
  keepBrought();
  // Away from the ridge on its own, the look's view waits for the music; a look without
  // one leaves none waiting.
  if (!(stage && onStage())) linkView = look.view;
  if (!look.view) return;
  // A look that says where the camera stands holds it there: a camera that drifts has no
  // place of its own, and none would be kept with the look the next time it is written.
  if (values.drift) {
    set('drift', false);
    keepBrought();
  }
  if (stage && onStage()) stage.setView(look.view);
}

// Puts on the look pasted into the options, keeping the one it replaces for Shift+R. As a
// slot does, it leaves the settings that are about this device as they are.
function pasteLook(text) {
  const look = readLook(text);
  if (!look) {
    notify('That is not a pulsr look');
    panel.refresh();
    return;
  }
  remember();
  openLook(look, STICKY);
  autoTimer.reset();
}

// Not every browser can fill the screen with a page (an iPhone's cannot).
function fullScreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

// ---- the bank, and looks that change by themselves -----------------------------------

const SETTING = new Map(SETTINGS.map((s) => [s.name, s]));
// What a look put on from the bank, a paste or a link leaves alone: the settings that are
// about this device and this sitting rather than about the look.
const STICKY = new Set(SETTINGS.filter((s) => s.sticky).map((s) => s.name));
const bank = createBank(prefs.get('bank', []));
// The slot whose look was last put on or kept, for stepping on from; 0 before any.
let slotOn = 0;

// Writes the bank down and shows it as it is now.
function keepBank() {
  prefs.set('bank', bank.slots());
  panel?.showBank(bank.slots(), slotOn);
}

// Puts on the look in slot `n`, keeping the one it replaces for Shift+R.
function loadSlot(n) {
  const kept = bank.get(n);
  const look = kept && readLook(kept.look);
  if (!look) {
    // A slot can hold a look from another version that this one cannot read. Stepping
    // through the bank goes on past it.
    if (kept) {
      slotOn = n;
      panel?.showBank(bank.slots(), slotOn);
    }
    notify(kept ? `Slot ${n} holds a look this version cannot put on` : `Slot ${n} is empty`);
    return;
  }
  remember();
  openLook(look, STICKY);
  // A slot kept while the camera drifted has no view of its own: it opens from the front,
  // as a link to it would, rather than from wherever the last look left the camera.
  if (!look.view) stage.resetView();
  slotOn = n;
  autoTimer.reset();
  panel?.showBank(bank.slots(), slotOn);
}

// Keeps the current look in slot `n`, over whatever was there.
function saveSlot(n) {
  if (!bank.put(n, lookText())) return;
  slotOn = n;
  keepBank();
  notify(`Kept in slot ${n}`);
}

// Keeps the current look in the first empty slot.
function saveNew() {
  const n = bank.add(lookText());
  if (n) slotOn = n;
  keepBank();
  notify(n ? `Kept in slot ${n}` : 'The bank is full');
}

function removeSlot(n) {
  if (!bank.remove(n)) return;
  if (slotOn === n) slotOn = 0;
  keepBank();
}

function renameSlot(n, name) {
  if (bank.rename(n, name)) keepBank();
}

// The filled slot `by` places along from the one that is on.
function stepSlot(by) {
  const n = bank.step(slotOn, by);
  if (n) loadSlot(n);
  else notify('The bank is empty: shift+1 keeps this look in slot 1');
}

// The bank as a file, handed to the browser to save.
function exportBank() {
  const file = document.createElement('a');
  file.href = URL.createObjectURL(new Blob([writeBank(bank.slots())], { type: 'application/json' }));
  file.download = 'pulsr-bank.json';
  file.click();
  setTimeout(() => URL.revokeObjectURL(file.href), 1000);
}

// A bank's file is small: anything past this is something else.
const MOST_BANK_BYTES = 1 << 20;

// Asks for a bank's file and takes its looks into this bank.
function importBank() {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.json,application/json';
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    if (!file) return;
    const slots = file.size <= MOST_BANK_BYTES ? readBank(await file.text()) : null;
    const taken = slots ? bank.merge(slots) : 0;
    if (taken) keepBank();
    notify(slots ? `${taken} ${taken === 1 ? 'look' : 'looks'} added to the bank` : 'That is not a pulsr bank');
  });
  picker.click();
}

// How the look changes by itself: { mode, every, unit }, kept from one visit to the next.
const auto = readAuto(prefs.get('auto', {}));
const autoTimer = createAuto();
// The mode the A key turns on.
let autoMode = auto.mode === 'off' ? 'random' : auto.mode;

function setAuto(change) {
  Object.assign(auto, readAuto({ ...auto, ...change }));
  if (auto.mode !== 'off') autoMode = auto.mode;
  prefs.set('auto', auto);
  autoTimer.reset();
  dropAhead();
  autoKey?.setAttribute('aria-pressed', String(auto.mode !== 'off'));
  panel?.showAuto(auto);
}

function switchAuto(on = auto.mode === 'off') {
  if (on === (auto.mode !== 'off')) return;
  setAuto({ mode: on ? autoMode : 'off' });
  const what = auto.mode === 'bank' ? 'the bank’s next slot' : 'a random look';
  notify(on ? `Auto: ${what} every ${auto.every} ${auto.unit}` : 'Auto off');
}

// The change that has come due. A look made ahead for it is put on as the frame after
// builds the look, if it is the one the change asks for, and is given up if it is not.
function autoStep() {
  if (ahead) ahead.due = true;
  const rolled = ahead?.plan.rolled && ahead.plan.wild === wild ? ahead.plan.rolled.next : null;
  if (auto.mode !== 'bank') putRoll(rolled);
  else if (bank.filled().length > 0) loadSlot(bank.step(slotOn, 1));
}

// ---- performing ----------------------------------------------------------------------

// Performance mode: the picture fills the screen and nothing else is drawn over it, not
// the status line, the options or a notice, whatever the pointer does; and the screen is
// kept from sleeping. The keys, a controller and messages still work.
let performing = false;
// Set when performance mode was what filled the screen, so that leaving it gives the screen back.
let filledScreen = false;
let awake = null;

async function stayAwake(on) {
  try {
    if (on && !awake) {
      const hold = await navigator.wakeLock.request('screen');
      // The mode may have ended, or another hold been taken, while this one was asked for.
      if (!performing || awake) {
        hold.release();
        return;
      }
      awake = hold;
      awake.addEventListener('release', () => { awake = null; });
    } else if (!on && awake) {
      await awake.release();
    }
  } catch {
    // Not every browser keeps a screen awake for a page; the rest of the mode still holds.
    awake = null;
  }
}

function switchPerformance(on = !performing) {
  if (on === performing || (on && !onStage())) return;
  performing = on;
  document.body.classList.toggle('performing', on);
  stayAwake(on);
  if (on) {
    setOptions(false);
    inputs.close();
    if (!document.fullscreenElement) {
      filledScreen = true;
      // A browser fills the screen only on a key or a click, so a controller's pad may not.
      (document.documentElement.requestFullscreen?.() ?? Promise.reject()).catch(() => { filledScreen = false; });
    }
  } else if (filledScreen) {
    filledScreen = false;
    if (document.fullscreenElement) document.exitFullscreen();
  }
}

// Esc takes the page off the full screen without telling it, whoever filled the screen:
// that ends the mode too.
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && performing) {
    filledScreen = false;
    switchPerformance(false);
  }
});
// A screen's hold is dropped while the page is out of sight, and taken up again after.
document.addEventListener('visibilitychange', () => {
  if (performing && document.visibilityState === 'visible') stayAwake(true);
});

// ---- portrait and takes --------------------------------------------------------------

// Built in only with PULSR_TAKES=1; otherwise the keys and buttons for them are left out.
const TAKES = __PULSR_TAKES__;

// Portrait: the picture is drawn at a phone video's size, fitted into the window, with
// the parts a video app covers with its own buttons and caption shaded over it.
const PORTRAIT = { width: 1080, height: 1920 };
let portrait = false;

function switchPortrait(on = !portrait) {
  if (on === portrait || !stage) return;
  portrait = on;
  prefs.set('portrait', on);
  document.body.classList.toggle('portrait', on);
  stage.setFixedSize(on ? PORTRAIT : null);
  applyValues();
  notify(on ? 'Portrait: 1080 × 1920' : 'Portrait off');
}

// A take is saved by the desktop app into the computer's videos folder, with the look
// beside it; a browser downloads the video alone.
async function saveTake({ blob, name, ending, text }) {
  if (desktop?.saveTake) {
    const result = await desktop.saveTake({ bytes: await blob.arrayBuffer(), name, ending, text });
    if (!result?.ok) throw new Error(result?.why || 'not saved');
    return result.path;
  }
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: `${name}.${ending}` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return `${name}.${ending}`;
}

const SITE = 'https://pulsrviz.app/';
const recorder = createRecorder({
  canvas,
  log,
  // The picture is held back to meet the sound as it is heard; the take is too.
  lag: () => ring.hold,
  describe: () => ({
    look: [values.shape, values.line, values.palette].join('-'),
    text: `${lookText()}\n\n${SITE}#${encode(values, viewNow())}\n`,
  }),
  save: saveTake,
  onState(state, detail) {
    document.body.classList.toggle('recording', state === 'recording');
    const standing = {
      armed: 'Armed: open or drop a sound to record it (C to cancel)',
      recording: 'Recording (C to throw it away)',
      saving: 'Saving the take',
    };
    status.stand(standing[state] ?? '');
    if (state === 'saved') status.hint(`Saved ${detail}`);
    if (state === 'failed') status.hint(`Not recorded: ${detail}`);
  },
});

// C arms a take, or calls off one that is armed or under way.
function switchTake() {
  if (recorder.state === 'armed' || recorder.state === 'recording') recorder.cancel();
  else recorder.arm();
}

// Blackout and freeze are for the ridge on its own, where the status line can say they are on.
function switchBlackout(on = !document.body.classList.contains('blackout')) {
  if (on && !onStage()) return;
  document.body.classList.toggle('blackout', on);
  showHeld();
}

// Set while the picture is held as it was: nothing moves and nothing is drawn.
let frozen = false;

function switchFreeze(on = !frozen) {
  if (on && !onStage()) return;
  frozen = on;
  if (frozen && stage) {
    // The loop's freeze branch stops ticking filters, so give the chain one held frame
    // here: every filter reads `shared.still`, which makes the VHS transport abort an
    // FF/REW wind at once, return its corner lettering to PLAY and stop its counter.
    // Render that settled frame once so the readout on the held picture matches the
    // transport state; later frozen frames redraw only on a resize.
    shared.still.value = 1;
    stage.frameFilters({ seconds: lastStamp / 1000, dt: 0, shared });
    stage.render(lastStamp || performance.now(), shared.updateCamera);
  }
  showHeld();
}

// While the picture is blacked out or held, the status line says so and how to undo it,
// whatever else it says meanwhile. In performance mode it stays off the picture with the rest.
function showHeld() {
  const blackout = document.body.classList.contains('blackout');
  const lines = [blackout && 'Blackout. Press X to bring the picture back.', frozen && 'Frozen. Press Z to carry on.'];
  status.stand(lines.filter(Boolean).join(' '));
  panel?.showSwitches({ blackout, freeze: frozen });
}

// ---- the beat by hand -----------------------------------------------------------------

// Tapping sets the tempo: each tap is a beat, and from the second tap of a run the beats
// carry on at the run's pace in place of the ones heard in the music, until they are
// handed back to it. A later tap on its own moves the beats onto itself at the same pace.
const taps = createTaps();
// How long the status line says what the tempo is after a tap.
const TEMPO_SHOWN_MS = 4000;
let tempoShown = 0;

function sayTempo(text) {
  status.hint(text);
  clearTimeout(tempoShown);
  tempoShown = setTimeout(() => status.hint(''), TEMPO_SHOWN_MS);
}

function tapTempo() {
  shared.measured.tap(taps.tap(performance.now() / 1000) ?? 0);
  const tempo = shared.measured.tempo();
  sayTempo(tempo ? `${Math.round(tempo)} beats a minute, tapped. Shift+M goes back to the beat in the music.` : 'Tap again to set the tempo.');
}

function hearBeats() {
  taps.reset();
  if (!shared.measured.tempo()) return;
  shared.measured.listen();
  sayTempo('The beat is the music’s own again.');
}

// ---- control from outside: a controller's pads and knobs, and messages ---------------

const SWITCHES = { blackout: switchBlackout, freeze: switchFreeze, auto: switchAuto, performance: switchPerformance };
// What each of the ACTIONS does.
const DO = {
  roll: () => rollLook(),
  back: () => unrollLook(),
  palette: () => nextPalette(),
  colours: () => nextColours(),
  'preset next': () => stepPreset(1),
  'preset previous': () => stepPreset(-1),
  'slot next': () => stepSlot(1),
  'slot previous': () => stepSlot(-1),
  'view reset': () => stage.resetView(),
  blackout: () => switchBlackout(),
  freeze: () => switchFreeze(),
  auto: () => switchAuto(),
  performance: () => switchPerformance(),
  tap: () => tapTempo(),
  'tap off': () => hearBeats(),
};
// Where knobs have been turned to since the last frame, by setting. A knob sends a stream
// of positions; each setting moves once a frame, to the newest.
const turned = new Map();

// Does what `target` names. For a setting, `amount` is how far along its range to put it.
function run(target, amount) {
  const to = readTarget(target);
  if (!to || !stage) return;
  if (to.kind === 'do') DO[to.name]();
  else if (to.kind === 'slot') loadSlot(to.name);
  else if (amount !== undefined) turned.set(to.name, amount);
}

function applyTurned() {
  for (const [name, amount] of turned) {
    const s = SETTING.get(name);
    const value = valueAt(s, amount, s.choicesFor?.(values.palette));
    if (value !== values[name]) set(name, value);
  }
  turned.clear();
}

// A press on a setting: a switch goes over, and a list moves to its next choice.
function nudge(name) {
  const s = SETTING.get(name);
  if (s.kind === 'boolean') set(name, !values[name]);
  else if (s.kind === 'choice') {
    const choices = s.choices ?? s.choicesFor(values.palette);
    set(name, choices[(choices.indexOf(values[name]) + 1) % choices.length]);
  }
}

// Sets `name` to `value` as it arrived from outside, if it is a value the setting can take.
function setTo(name, value) {
  const s = SETTING.get(name);
  if (!s) return;
  if (s.kind === 'number') {
    if (typeof value === 'number' && Number.isFinite(value)) set(name, Math.min(s.max, Math.max(s.min, value)));
  } else if (s.kind === 'boolean') {
    set(name, value === true || value === 'true' || (typeof value === 'number' && value >= 0.5));
  } else if ((s.choices ?? s.choicesFor(values.palette)).includes(value)) {
    set(name, value);
  }
}

// The last thing heard from a controller and from the network, for the options to show.
const heard = { midi: 'not connected', osc: 'off' };
const LABELS = new Map(targets().map((t) => [t.target, t.label]));
const mapping = createMapping(prefs.get('midi', {}));
const pressed = createPresses();
// The target waiting for a control to be moved, while one is being learned.
let learning = null;

// The controllers plugged in, by name, as the browser last listed them.
let controllers = [];

// What the options' midi button says once controllers are being listened to.
function devicesText() {
  if (controllers.length === 0) return 'midi: nothing plugged in';
  return `midi: ${controllers.length === 1 ? controllers[0] : `${controllers.length} controllers`}`.slice(0, 40);
}

// One message from a controller: learned from, or acted on.
function onMidi(message) {
  const key = keyOf(message);
  if (learning) {
    mapping.bind(message, learning);
    prefs.set('midi', mapping.entries());
    heard.midi = `${key} tied to ${LABELS.get(learning)}`;
    learning = null;
    panel?.showLearn('learn');
    // The movement that was learned from is not also acted on.
    pressed(message);
    return;
  }
  const target = mapping.targetOf(message);
  heard.midi = target ? `${key}: ${LABELS.get(target) ?? target}` : key;
  if (!target) return;
  const to = readTarget(target);
  // A knob puts a setting where the knob is; a pad or a button presses.
  if (to.kind === 'set' && message.kind === 'cc') run(target, message.value);
  else if (!pressed(message) || !stage) return;
  else if (to.kind === 'set') nudge(to.name);
  else run(target);
}

const midi = createMidi({
  onMessage: onMidi,
  onDevices(names) {
    controllers = names;
    heard.midi = names.length > 0 ? 'listening' : 'nothing plugged in';
    panel?.showMidi(devicesText());
  },
});

// Starts listening to controllers; resolves to what the button should say.
async function connectMidi() {
  if (!midi.available) return 'midi does not work in this browser';
  const ok = await midi.connect();
  prefs.set('midiOn', ok);
  return ok ? null : 'midi was not allowed';
}

// Waits for a control to tie to `target`, or stops waiting if it already was.
async function learnMidi(target) {
  if (learning) {
    learning = null;
    return 'learn';
  }
  const failed = await connectMidi();
  if (failed) return failed;
  // Options closed while the browser asked leave nothing waiting.
  if (!optionsOpen) return 'learn';
  learning = target;
  return 'move a control… (press to cancel)';
}

function forgetMidi(target) {
  const count = mapping.forget(target);
  prefs.set('midi', mapping.entries());
  heard.midi = count ? `${LABELS.get(target)} untied` : `nothing was tied to ${LABELS.get(target)}`;
  learning = null;
  return 'learn';
}

// A visit that follows one where controllers were in use takes them up again, if the
// browser will hand them over without asking.
if (prefs.get('midiOn', false)) midi.allowed().then((ok) => ok && midi.connect());

// The desktop app's side of the page, where there is one: it listens on the network.
const desktop = window.pulsrDesktop ?? null;
// The port kept from an earlier visit, where it is one that can be listened on.
const keptPort = prefs.get('oscPort', 9000);
const osc = { on: prefs.get('osc', false), port: Number.isInteger(keptPort) && keptPort >= 1024 && keptPort <= 65535 ? keptPort : 9000, why: '' };

async function listenOsc(change = {}) {
  if (!desktop) return;
  Object.assign(osc, change);
  prefs.set('osc', osc.on);
  prefs.set('oscPort', osc.port);
  const result = osc.on ? await desktop.listenOsc(osc.port) : await desktop.closeOsc();
  heard.osc = !osc.on ? 'off' : result.ok ? `listening on port ${result.port}` : `could not listen: ${result.why}`;
  // Why it is not listening though switched on, for the control list to say.
  osc.why = osc.on && !result.ok ? result.why : '';
  list?.refresh();
}

// Settings and looks asked for by message since the last frame: each setting is set once
// a frame, to the newest value sent, and one look is put on.
const waiting = createWaiting();

function applyWaiting() {
  for (const change of waiting.take()) change();
}

function onOsc({ address, args }) {
  // A message that arrives after "osc in" was switched off is not acted on.
  if (!osc.on) return;
  heard.osc = `${address} ${args.join(' ')}`.slice(0, 48);
  const asked = routeOsc(address, args);
  if (!asked || !stage) return;
  if ('look' in asked) waiting.put('look', () => pasteLook(asked.look));
  else if ('set' in asked) waiting.put(`set:${asked.set}`, () => setTo(asked.set, asked.value));
  else {
    // Anything else is done at once, after what was sent before it: a slot kept straight
    // after a setting was sent keeps that setting.
    applyWaiting();
    if ('switch' in asked) SWITCHES[asked.switch](asked.on);
    else if ('save' in asked) saveSlot(asked.save);
    else run(asked.run, asked.amount);
  }
}

if (desktop) {
  desktop.onOsc(onOsc);
  if (osc.on) listenOsc();
}

// Where OSC messages are to be sent just now, in a line for the control list.
async function whereToSend() {
  if (!osc.on) return 'OSC is off: switch on “osc in” in the options.';
  if (osc.why) return `OSC could not listen on port ${osc.port}: ${osc.why}.`;
  const here = (await desktop.addresses?.()) ?? [];
  return `Listening on port ${osc.port}. Send ${here.length > 0 ? `to ${here.join(' or ')} from another device, or ` : ''}to 127.0.0.1 from this computer.`;
}
list = createControlList({ desktop: !!desktop, where: whereToSend, version: __PULSR_VERSION__ });

// ---- frames --------------------------------------------------------------------------

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
// How fast the hold on the picture moves to a new value, in seconds of hold a second.
const HOLD_EASE = 0.5;
let lastStamp = 0;
// Lowers the resolution under a look that is too heavy to keep the picture moving.
const pace = createPace();
// A resolution asked for, put on as the next frame starts: a change of resolution resizes
// the canvas, which wipes it, so it is made before a frame is drawn rather than after.
let scaleDue = null;

function frame(stamp) {
  if (waiting.size > 0) applyWaiting();
  if (turned.size > 0) applyTurned();
  if (frozen) {
    // The held channel stays true for the whole freeze; switchFreeze already gave the
    // filter chain its one settling held frame when freeze was turned on.
    shared.still.value = 1;
    // A resize wipes the canvas, so the held picture is drawn again as it was when held.
    if (stage.takeResized()) stage.render(lastStamp, shared.updateCamera);
    return;
  }
  const idle = capture.kind === 'none';
  // Before anything has played the ridge moves to its made-up signal; once stopped it is silent.
  const made = idle && document.body.dataset.view !== 'stopped';
  if (made && refill) fillFromDemo();
  // The made-up signal is only for show: hold it still for reduced motion. What is real
  // holds still through silence when asked to.
  const held = made ? reducedMotion.matches : values.pause && stamp - heardAt > PAUSE_AFTER_MS;
  // The picture is held back to meet sound that is heard after it is analysed, easing to
  // a new delay so that a change of speakers does not make it jump.
  const heardAfter = capture.heardAfter;
  const hold = Math.min(Math.max(heardAfter + (heardAfter > 0 ? values.sync / 1000 : 0), 0), MOST_HOLD_SEC);
  const step = Math.max(stamp - lastStamp, 0) / 1000;
  lastStamp = stamp;
  ring.hold += Math.min(Math.max(hold - ring.hold, -step * HOLD_EASE), step * HOLD_EASE);
  if (!held) ridge.advance(stamp / 1000, made ? demo : idle ? quiet : ring);
  // A new look starts at full resolution, whatever the last one needed.
  if ((staleLook || staleFilters) && pace.reset()) scaleDue = 1;
  if (scaleDue !== null) {
    stage.setScale(scaleDue);
    scaleDue = null;
  }
  // A look made ahead is put on whole, though only its filters differ from the one that is on.
  if (staleFilters && !staleLook && ahead?.ready && ahead.key === lookKey(values, shared.light.value)) staleLook = true;
  if (staleLook) applyLook();
  if (staleFilters) applyFilters();
  // The change a look was made ahead for has been and gone without it.
  if (ahead?.due) dropAhead();
  const seconds = stamp / 1000;
  const sounding = made ? !held : !idle && stamp - heardAt <= PAUSE_AFTER_MS;
  const dt = shared.update(ridge, seconds, sounding);
  if (auto.mode !== 'off' && document.body.dataset.view === 'live') {
    // A change that is due waits for the look being made for it.
    if (autoTimer.tick({ ...auto, dt, beats: shared.signals.beats.value, heard: sounding, ready: !ahead || !ahead.busy })) autoStep();
    else if (!ahead && !preparing && autoTimer.soon(auto)) planAhead();
  } else if (ahead) {
    dropAhead();
  }
  // The hold channel every filter reads: reduced motion, or the pause-on-silence hold
  // once the sound has been gone for PAUSE_AFTER_MS. While it is true the VHS transport
  // aborts a wind and freezes its counter; clearing it lets the counter continue in place.
  shared.still.value = reducedMotion.matches || held ? 1 : 0;
  // What each part of the look is told once a frame.
  const palette = findPalette(values.palette);
  const tick = { seconds, dt, heard: sounding, shared, values, camera: stage.camera, palette, gradient: findGradient(palette, values.colours), setColours };
  for (const entry of looking) entry.frame?.(tick);
  for (const entry of filtering) entry.frame?.(tick);
  mesh.frame(ridge, tick);
  // A shape that travels says where the camera should keep looking.
  stage.setLead(looking[0]?.lead?.() ?? null);
  backdrop.frame(tick);
  stage.frameFilters(tick);
  // The camera's uniforms are written once it has moved for this frame.
  stage.render(stamp, shared.updateCamera);
  recorder.frame(stamp / 1000);
  stats.paints += 1;
  const share = document.visibilityState === 'visible' ? pace.feed(step * 1000) : null;
  if (share !== null) {
    scaleDue = share;
    log(`frames were slow: drawing at ${Math.round(share * 100)}% of full resolution until the look changes`);
  }
}

function showStats() {
  const now = performance.now();
  const peak = stats.peak;
  diagnostics.tick({
    paints: stats.paints,
    frames: stats.frames,
    peak,
    lateMs: ring.takeLateness(),
    kind: capture.kind,
    sampleRate: capture.context ? capture.context.sampleRate : 0,
    holdMs: ring.hold * 1000,
    heardAfterMs: capture.heardAfter * 1000,
    scale: pace.scale,
  });

  // A share that delivers nothing but zeros gets a line of direction.
  if (capture.stream && capture.kind !== 'none') {
    if (peak > 0) {
      if (stats.quietSince !== null && !$('hint').hidden) status.hint('');
      stats.quietSince = null;
    } else if (stats.quietSince === null) {
      stats.quietSince = now;
    } else if ($('hint').hidden && now - stats.quietSince > SILENT_HINT_MS) {
      log('the capture has delivered only silence for 4 s');
      status.hint('Nothing is coming through yet. Is it playing?');
    }
  }
  stats.paints = 0;
  stats.frames = 0;
  stats.peak = 0;
}

// ---- wiring --------------------------------------------------------------------------

// Sets every setting to the link's value, or the default under its preset and palette
// where the link has none, in table order so a palette comes before its colours.
function applyLink(given, kept = NOTHING) {
  const base = defaults(given.values.preset, given.values.palette);
  for (const s of SETTINGS) if (!kept.has(s.name)) set(s.name, s.name in given.values ? given.values[s.name] : base[s.name]);
}

applyLink(link);
// A link with a view holds the camera there, so it does not also ask it to drift.
if (link.view && values.drift) set('drift', false);
// The camera's drift is for a visit that opens on the page as it comes, with nothing asked
// of it; picking a preset afterwards sets it back to the preset's default, which is off.
if (Object.keys(link.values).length === 0 && !link.view) set('drift', true);
keepBrought();
// A link pasted into this tab changes only the fragment, which does not reload the page.
window.addEventListener('hashchange', () => {
  openLook(decode(location.hash.slice(1)), STICKY);
});
toCover();
$('panel').hidden = !query.has('debug');

const supported = navigator.mediaDevices ? navigator.mediaDevices.getSupportedConstraints() : {};
log(navigator.userAgent);
log(
  `secure context: ${window.isSecureContext}, getDisplayMedia: ${!!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)}, ` +
    `CaptureController: ${'CaptureController' in window}, seen as: ${where.browser || '?'} on ${where.system || '?'}, offered: ${offer.ways.join(', ')}`,
);
log(
  `constraints known: ${['displaySurface', 'suppressLocalAudioPlayback', 'restrictOwnAudio']
    .filter((name) => supported[name])
    .join(', ') || 'none of the capture ones'}`,
);

try {
  stage = await createStage(canvas, { forceWebGL: query.has('webgl'), onLost: lost });
} catch (error) {
  log(`graphics did not start: ${error && error.message}`);
  giveUp('This browser could not start its graphics, so there is nothing to draw the ridge with.');
}
if (stage) start();

// Everything past here needs the stage.
function start() {
  log(`graphics backend: ${stage.backend}`);
  mesh = createRidgeMesh({
    history: new HistoryRows(ridge.fineCount, ridge.capacity),
    resolution: stage.resolution,
    pixelRatio: stage.pixelRatio,
    fit: stage.fit,
    shared,
  });
  backdrop = createBackdrop({ scene: stage.scene, shared, resolution: stage.resolution, pixelRatio: stage.pixelRatio, renderer: stage.renderer });
  stage.scene.add(mesh.object);
  applyLook();
  applyFilters();
  window.addEventListener('resize', applyValues);
  stage.setFov(values.fov);
  stage.controls.enabled = onStage();
  applyPalette();
  panel = createPanel({
    values, onChange: set, onPutBack: putBack, onResetView: () => stage.resetView(), onCopyLook: copyLook, onWild: (on) => { wild = on; dropAhead(); },
    lookText, onPasteLook: pasteLook,
    bank: { onLoad: loadSlot, onSave: saveSlot, onNew: saveNew, onRemove: removeSlot, onRename: renameSlot, onExport: exportBank, onImport: importBank },
    rolling: { locked, onLock: setLock, auto, onAuto: setAuto },
    control: {
      heard, desktop: !!desktop, osc,
      ...(TAKES && { onPortrait: () => switchPortrait(), onTake: () => switchTake() }),
      onPerformance: () => switchPerformance(), onBlackout: () => switchBlackout(), onFreeze: () => switchFreeze(),
      onConnect: async () => (await connectMidi()) ?? devicesText(), onLearn: learnMidi, onForget: forgetMidi, onOsc: listenOsc, onList: () => list.toggle(),
    },
  });
  panel.showBank(bank.slots(), slotOn);
  if (TAKES && prefs.get('portrait', false)) switchPortrait(true);
  // A start that beat the graphics is already live.
  if (onStage()) stage.goLive({ view: linkView, drift: values.drift });

  applyLayout();
  if (!onStage()) stage.showCover();
  // The page opens on a full ridge.
  fillFromDemo();

  // The first move of the camera retires the nudge and brings in the status line.
  // It also ends the camera's drift, and the setting says so.
  stage.controls.addEventListener('start', () => {
    document.body.classList.add('handled');
    if (values.drift) set('drift', false);
  });

  status.addKey('t', 'palette', nextPalette);
  status.addKey('g', 'colours', nextColours);
  status.addKey('r', 'random', rollLook).title = 'a look at random. shift+R goes back to the one before';
  status.addKey('v', 'reset view', () => stage.resetView());
  status.addKey('f', 'full screen', fullScreen);
  pauseKey = status.addKey('q', 'pause on silence', togglePause);
  pauseKey.setAttribute('aria-pressed', String(values.pause));
  autoKey = status.addKey('a', 'auto', () => switchAuto());
  autoKey.title = 'changes the look by itself every so often. the options say how';
  autoKey.setAttribute('aria-pressed', String(auto.mode !== 'off'));
  status.addKey('p', 'options', toggleOptions);
  status.addKey('o', 'open files', openPicker);
  backKey = status.addKey('b', 'back', () => capture.previousFile());
  nextKey = status.addKey('n', 'next', () => capture.nextFile());
  inputKey = status.addKey('i', 'input', chooseInput);
  showSourceKeys();

  // Shift with the left and right arrows moves through a file, and keeps moving while held.
  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || !event.shiftKey || !filesUp()) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    // In a field or a list the arrows are the field's.
    if (event.target.closest?.('textarea, input, select, [role="slider"]')) return;
    event.preventDefault();
    status.stir();
    seekBy(event.key === 'ArrowLeft' ? -SEEK_STEP_SEC : SEEK_STEP_SEC);
  });
  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    // Letters typed into a text or number field are the field's.
    if (event.target.closest?.('textarea, input:not([type="checkbox"])')) return;
    const key = event.key.toLowerCase();
    // Up and down step through the presets, except where the arrows belong to a list, a
    // menu or one of the options' sliders. R puts on a look at random, and with shift goes
    // back to the one before. Neither brings the status line back, so a look can be tried
    // after another with nothing over the picture.
    const arrows = !event.target.closest?.('select, menu, .tp-sldv_t');
    const stepping = arrows && (key === 'arrowup' || key === 'arrowdown');
    // Left and right go back and forward through the bank's slots, as [ and ] do.
    const banking = arrows && !event.shiftKey && (key === 'arrowleft' || key === 'arrowright');
    // The number keys are the bank's first ten slots, 0 being the tenth: a key puts its
    // slot's look on, and with shift keeps the current look there. They are read by
    // where they are on the keyboard, since shift changes what a number key types.
    const slot = /^Digit\d$/.test(event.code) ? Number(event.code.slice(5)) || 10 : 0;
    if (!stepping && !banking && !slot && !(TAKES ? 'rxzmc[]' : 'rxzm[]').includes(key)) status.stir();
    if (event.key === 'Escape' && document.body.dataset.view === 'intro') toCover();
    if (event.key === 'Escape') switchPerformance(false);
    if (event.key === 'Escape') list.hide();
    // While performing, the keys that would put something over the picture do nothing.
    if (performing && 'pdio'.includes(key)) return;
    // A hotkey on a focused list replaces the list's own jump to a matching entry: a number
    // key would otherwise put on a slot and then jump the list to an entry such as 4am.
    if ((slot || (key.length === 1 && (TAKES ? 'tgrpfvdsqonibaxzmc[]' : 'tgrpfvdsqonibaxzm[]').includes(key))) && event.target instanceof HTMLSelectElement) {
      event.preventDefault();
      event.target.blur();
    }
    if (stepping) {
      event.preventDefault();
      stepPreset(key === 'arrowup' ? -1 : 1);
    }
    if (banking) {
      event.preventDefault();
      stepSlot(key === 'arrowleft' ? -1 : 1);
    }
    if (slot) (event.shiftKey ? saveSlot : loadSlot)(slot);
    else if (key === 't') nextPalette();
    else if (key === 'g') nextColours();
    else if (key === 'r') (event.shiftKey ? unrollLook : rollLook)();
    else if (key === 'p') toggleOptions();
    else if (key === 'f') (event.shiftKey ? switchPerformance : fullScreen)();
    else if (key === 'a') switchAuto();
    else if (key === 'x') switchBlackout();
    else if (key === 'z') switchFreeze();
    else if (key === 'm') (event.shiftKey ? hearBeats : tapTempo)();
    else if (key === 'c' && TAKES) (event.shiftKey ? switchPortrait : switchTake)();
    else if (key === '[') stepSlot(-1);
    else if (key === ']') stepSlot(1);
    else if (key === 'v') stage.resetView();
    else if (key === 'q') togglePause();
    else if (key === 'd') diagnostics.toggle();
    else if (key === 's') startOrStop();
    else if (key === 'o') openPicker();
    else if (key === 'n') capture.nextFile();
    else if (key === 'b') capture.previousFile();
    else if (key === 'i') chooseInput();
  });
  window.addEventListener('pointermove', status.stir);
  window.addEventListener('pointermove', (event) => {
    shared.pointer.value.set(event.clientX / window.innerWidth, event.clientY / window.innerHeight);
  });
  setInterval(showStats, 500);
  setInterval(showProgress, 250);
  stage.renderer.setAnimationLoop(frame);

  // A hook for checking the page from a console.
  window.pulsr = { ring, ridge, stats, stage, mesh, shared, values, set, panel, lookAhead: () => ahead, rollLook, unrollLook, bank, run, onOsc, onMidi, heard, report: diagnostics.report, toCover, openIntro, toLive, explain: intro.explain, showGuide: intro.showGuide };
}
