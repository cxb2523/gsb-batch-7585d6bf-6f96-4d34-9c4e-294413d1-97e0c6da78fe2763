import './style.css';
import { loadWebAnalytics, setCommonProps, track, trackErrors } from './analytics';
import { renderVoiceRain } from './background';
import { chromeIntentUrl, isAndroid, isInAppBrowser } from './inapp';
import { UnsupportedError } from './encode/errors';
import { detectLang, isLang, UI_STRINGS, type Lang, type UiKey } from './i18n';
import { canShareFile, shareOrDownload } from './share/share';
import { canMakeVideo, platformOf } from './support';
import { splitGraphemes } from './timeline/graphemes';
import { MAX_CHARS, MAX_CHARS_ANY } from './timeline/limits';
import type { Mode } from './timeline/types';
import type { PresetId } from './timeline/presets';
import type { Previews, PreviewSpec } from './preview';
import { RenderRunManager, type RenderRun } from './render/runs';

/**
 * The video module (renderer + Mediabunny + fonts) loads separately: the page opens instantly
 * and the module is fetched in the background — once the user starts typing or the browser is idle.
 */
let videoModule: Promise<typeof import('./video')> | null = null;
const loadVideoModule = () => {
  videoModule ??= import('./video').catch((err) => {
    videoModule = null; // network hiccup — retry on the next click
    throw err;
  });
  return videoModule;
};
const prefetchVideo = () => {
  void loadVideoModule().catch(() => {});
  void import('./fonts').then((m) => m.loadFonts());
};

const LANG_KEY = 'pjt.lang';
const storage = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null; // private mode / blocked storage — just don't remember
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* see above */
    }
  },
};

let lang: Lang = detectLang(location.search, navigator.languages ?? [navigator.language], storage.get(LANG_KEY));
let ui = UI_STRINGS[lang];

const canonical = document.createElement('link');
canonical.rel = 'canonical';
document.head.appendChild(canonical);

/** Translates the page in place: index.html is authored in English, texts are marked with data-i18n. */
function applyLang(next: Lang) {
  lang = next;
  ui = UI_STRINGS[lang];
  document.documentElement.lang = lang;
  document.title = ui.metaTitle;
  document.querySelector('meta[name="description"]')?.setAttribute('content', ui.metaDescription);
  // Canonical: the main URL, or its own ?lang=xx URL (listed via hreflang in index.html).
  const inUrl = new URLSearchParams(location.search).get('lang');
  canonical.href = `https://pleasejusttext.me/${inUrl === lang ? `?lang=${lang}` : ''}`;
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    el.textContent = ui[el.dataset.i18n as UiKey];
  }
  for (const el of document.querySelectorAll<HTMLTextAreaElement>('[data-i18n-placeholder]')) {
    el.placeholder = ui[el.dataset.i18nPlaceholder as UiKey];
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-aria]')) {
    el.setAttribute('aria-label', ui[el.dataset.i18nAria as UiKey]);
  }
  renderPresets();
  const code = document.getElementById('lang-code');
  if (code) code.textContent = lang.toUpperCase();
  setCommonProps({ lang });
}

/**
 * A set of live sped-up previews (the real renderer) that runs only while its tab is open.
 * The preview module is loaded on first use.
 */
function previewGroup(items: () => { canvas: HTMLCanvasElement; spec: PreviewSpec }[]) {
  let ctl: Previews | null = null;
  let running = false;
  /** Bumped on every start/stop so a late module load doesn't start a stale set. */
  let gen = 0;
  const stop = () => {
    gen++;
    running = false;
    ctl?.stop();
    ctl = null;
  };
  const start = () => {
    stop();
    running = true;
    const my = gen;
    void import('./preview')
      .then((m) => {
        if (my === gen) ctl = m.startPreviews(items(), lang);
      })
      .catch(() => {}); // previews are a nice-to-have
  };
  return {
    start,
    stop,
    /** After the canvases or the language changed. */
    restart: () => running && start(),
    update: (canvas: HTMLCanvasElement, spec: PreviewSpec) => ctl?.update(canvas, spec),
  };
}

/**
 * Ready-made replies: one tap renders a scenario, no typing needed. `mode` is for analytics only.
 * Two groups of two, each card visibly different even as a tiny sped-up preview. More scenarios live in
 * presets.ts (lastWord, hesitate, grandpa) — swap them in here if the stats say so.
 */
const PRESET_GROUPS: { title: UiKey; cards: { id: PresetId; mode: Mode; title: UiKey; hint: UiKey }[] }[] = [
  {
    title: 'presetGroupErase',
    cards: [
      { id: 'stages', mode: 'drafts', title: 'presetStages', hint: 'presetStagesHint' },
      { id: 'never', mode: 'drafts', title: 'presetNever', hint: 'presetNeverHint' },
    ],
  },
  {
    title: 'presetGroupSlow',
    cards: [
      { id: 'manicure', mode: 'manicure', title: 'presetManicure', hint: 'presetManicureHint' },
      { id: 'breaks', mode: 'breaks', title: 'presetBreaks', hint: 'presetBreaksHint' },
    ],
  },
];
const presetPreviews = previewGroup(() =>
  [...document.querySelectorAll<HTMLButtonElement>('#presets .preset')].map((btn) => ({
    canvas: btn.querySelector('canvas')!,
    spec: { preset: btn.dataset.preset as PresetId },
  })),
);

/** The chosen typing style, played on the user's text (or a sample) next to the style picker. */
const styleCanvas = document.getElementById('style-preview') as HTMLCanvasElement;
const styleSpec = (): PreviewSpec => {
  const text = (document.getElementById('text') as HTMLTextAreaElement).value.trim();
  return { mode: (document.getElementById('mode') as HTMLSelectElement).value as Mode, text: text || ui.previewSample };
};
const stylePreviews = previewGroup(() => [{ canvas: styleCanvas, spec: styleSpec() }]);

function renderPresets() {
  const box = document.getElementById('presets');
  if (!box) return;
  const card = ({ id, mode, title, hint }: (typeof PRESET_GROUPS)[number]['cards'][number]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset';
    btn.dataset.preset = id;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const b = document.createElement('b');
    b.textContent = ui[title];
    const small = document.createElement('small');
    small.textContent = ui[hint];
    btn.append(canvas, b, small);
    btn.addEventListener('click', () => void makeReply('', mode, id));
    return btn;
  };
  box.replaceChildren(
    ...PRESET_GROUPS.flatMap(({ title, cards }) => {
      const h = document.createElement('h3');
      h.className = 'preset-group';
      h.textContent = ui[title];
      const grid = document.createElement('div');
      grid.className = 'preset-grid';
      grid.append(...cards.map(card));
      return [h, grid];
    }),
  );
  // New canvases / language: restart whatever previews are on screen.
  presetPreviews.restart();
  stylePreviews.restart();
}
applyLang(lang);

// Not at startup: page first, heavy stuff later. Focusing the input is a strong hint a video is coming.
// The style preview starts then too (the Your text tab is open by default).
const onIdle = () => {
  prefetchVideo();
  if (!document.getElementById('form')!.hidden) stylePreviews.start();
};
if ('requestIdleCallback' in window) requestIdleCallback(onIdle, { timeout: 4000 });
else setTimeout(onIdle, 2500);
renderVoiceRain(document.getElementById('voice-rain')!);

trackErrors();
loadWebAnalytics(import.meta.env.VITE_CF_BEACON_TOKEN);
track('view');

// Social app in-app browser: suggest opening a real browser (on Android, a direct Open in Chrome button).
if (isInAppBrowser(navigator.userAgent)) {
  document.getElementById('inapp')!.hidden = false;
  if (isAndroid(navigator.userAgent)) {
    const btn = document.getElementById('open-chrome') as HTMLAnchorElement;
    btn.href = chromeIntentUrl(location.href);
    btn.hidden = false;
  }
}

/** “This browser can’t make videos” in words for this platform (banner and render error). */
const platform = platformOf(navigator.userAgent, navigator.maxTouchPoints);
const NO_VIDEO_KEY: UiKey = platform === 'android' ? 'noVideoAndroid' : platform === 'ios' ? 'noVideoIos' : 'noVideoDesktop';

// No WebCodecs H.264 (Firefox on Android, old iOS…): say so before they type anything.
// Replaces the in-app hint, which would say much the same.
void canMakeVideo(720, 720).then((ok) => {
  if (ok) return;
  const text = document.getElementById('nocodec-text')!;
  text.dataset.i18n = NO_VIDEO_KEY;
  text.textContent = ui[NO_VIDEO_KEY];
  if (platform === 'android') {
    const btn = document.getElementById('nocodec-chrome') as HTMLAnchorElement;
    btn.href = chromeIntentUrl(location.href);
    btn.hidden = false;
  }
  document.getElementById('inapp')!.hidden = true;
  document.getElementById('nocodec')!.hidden = false;
});
document.querySelector('.why')?.addEventListener('click', () => track('why_click'));

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('form');
const textEl = $<HTMLTextAreaElement>('text');
const modeEl = $<HTMLSelectElement>('mode');
const counterEl = $<HTMLSpanElement>('counter');
const limitHintEl = $<HTMLParagraphElement>('limit-hint');
const renderBtn = $<HTMLButtonElement>('render');
const langEl = $<HTMLSelectElement>('lang');

const sheet = $<HTMLDialogElement>('sheet');
const sheetTitle = $<HTMLHeadingElement>('sheet-title');
const sheetCloseBtn = $<HTMLButtonElement>('sheet-close');
const sheetMedia = sheet.querySelector<HTMLElement>('.sheet-media')!;
const sheetProgress = $<HTMLElement>('sheet-progress');
const sheetPct = $<HTMLElement>('sheet-pct');
const sheetBar = $<HTMLElement>('sheet-bar');
const sheetNote = $<HTMLParagraphElement>('sheet-note');
const previewEl = $<HTMLVideoElement>('preview');
const shareBtn = $<HTMLButtonElement>('share');
const shareHint = $<HTMLParagraphElement>('share-hint');
const secondaryBtn = $<HTMLButtonElement>('sheet-secondary');

let current: { blob: Blob; url: string; mode: Mode } | null = null;
let overLimit = false;
/** One slot per render attempt; gives every run an id and an abort signal of its own. */
const runs = new RenderRunManager();

/**
 * Limits count graphemes, not UTF-16 units (maxlength would count an emoji as 2–11 chars).
 * The global maximum is enforced by truncation; the per-mode limit (grandpa) is only highlighted,
 * so switching modes back doesn't lose text.
 */
function updateLimit() {
  let g = splitGraphemes(textEl.value);
  if (g.length > MAX_CHARS_ANY) {
    g = g.slice(0, MAX_CHARS_ANY);
    textEl.value = g.join('');
  }
  const limit = MAX_CHARS[modeEl.value as Mode];
  const wasOver = overLimit;
  overLimit = g.length > limit;
  if (overLimit && !wasOver) track('limit_hit', { mode: modeEl.value, chars: g.length });
  counterEl.textContent = `${g.length}/${limit}`;
  counterEl.classList.toggle('over', overLimit);
  limitHintEl.hidden = !overLimit;
  const mode = modeEl.value as Mode;
  const tooLong = mode === 'breaks' ? ui.breaksTooLong : mode === 'drafts' ? ui.draftsTooLong : ui.grandpaTooLong;
  limitHintEl.textContent = overLimit ? tooLong.replace('{n}', String(limit)) : '';
  renderBtn.disabled = runs.running || overLimit;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#presets .preset')) b.disabled = runs.running;
  // Second thoughts: the reply is optional (empty → a curt “ok”), so the placeholder explains the mode.
  textEl.required = mode !== 'drafts';
  textEl.placeholder = mode === 'drafts' ? ui.draftsPlaceholder : ui.textPlaceholder;
}
textEl.addEventListener('input', updateLimit);
// The style preview follows the text, a moment after typing stops.
let previewTimer = 0;
textEl.addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => stylePreviews.update(styleCanvas, styleSpec()), 500);
});
textEl.addEventListener('focus', prefetchVideo, { once: true });
modeEl.addEventListener('change', () => {
  track('mode_change', { mode: modeEl.value });
  stylePreviews.update(styleCanvas, styleSpec());
  updateLimit();
});
updateLimit();

// ——— Tabs: your own text | ready-made replies ———
const tabs = [
  { tab: $<HTMLButtonElement>('tab-write'), panel: form as HTMLElement },
  { tab: $<HTMLButtonElement>('tab-presets'), panel: $<HTMLElement>('presets-panel') },
];
function selectTab(i: number) {
  tabs.forEach(({ tab, panel }, j) => {
    const on = i === j;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
  });
  if (i === 1) {
    stylePreviews.stop();
    presetPreviews.start();
  } else {
    presetPreviews.stop();
    stylePreviews.start();
  }
}
tabs.forEach(({ tab }, i) => {
  tab.addEventListener('click', () => {
    selectTab(i);
    if (i === 1) prefetchVideo(); // a preset tap is coming
  });
  // Arrow keys move between tabs, as in the WAI-ARIA tabs pattern.
  tab.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = (i + 1) % tabs.length;
    selectTab(next);
    tabs[next]!.tab.focus();
  });
});

// ——— Result sheet: rendering (progress + Cancel) → ready (video + Send) | error ———

type SheetState = { kind: 'rendering'; progress: number } | { kind: 'ready' } | { kind: 'error'; unsupported: boolean };
let sheetState: SheetState | null = null;

function renderSheet() {
  const st = sheetState;
  if (!st) return;
  const isRendering = st.kind === 'rendering';
  const isReady = st.kind === 'ready';

  sheetTitle.textContent = isRendering ? ui.renderingTitle : isReady ? ui.videoReady : ui.failed;
  sheetMedia.hidden = st.kind === 'error';
  sheetProgress.hidden = !isRendering;
  previewEl.hidden = !isReady;
  if (isRendering) setProgress(st.progress);

  const note = isRendering ? ui.rendering : st.kind === 'error' && st.unsupported ? ui[NO_VIDEO_KEY] : '';
  sheetNote.textContent = note;
  sheetNote.hidden = !note;

  shareBtn.hidden = shareHint.hidden = !isReady;
  if (isReady && current) {
    const canShare = canShareFile(current.blob);
    shareBtn.textContent = canShare ? ui.share : ui.download;
    shareHint.textContent = canShare ? ui.shareHint : ui.downloadHint;
  }
  secondaryBtn.textContent = isRendering ? ui.cancel : isReady ? ui.makeAnother : ui.close;
}

let lastPct = -1;
function setProgress(fraction: number) {
  const pct = Math.round(fraction * 100);
  if (pct === lastPct) return; // onProgress fires on every frame
  lastPct = pct;
  sheetPct.textContent = `${pct}%`;
  sheetBar.style.width = `${pct}%`;
  sheetProgress.setAttribute('aria-valuenow', String(pct));
}

function openSheet(state: SheetState) {
  sheetState = state;
  lastPct = -1;
  renderSheet();
  document.documentElement.classList.add('modal-open');
  if (!sheet.open) sheet.showModal();
}

/** Recycles the blob URL of the current result; safe to call when there is none. */
function revokeCurrentUrl() {
  if (current) {
    URL.revokeObjectURL(current.url);
    current = null;
  }
  previewEl.removeAttribute('src');
  previewEl.load();
}

// Closing by any means (×, Cancel, Esc) aborts an in-progress render and frees its URL,
// so reopening the sheet never keeps an old blob (or an old video element) alive.
sheet.addEventListener('close', () => {
  runs.abort();
  sheetState = null;
  previewEl.pause();
  revokeCurrentUrl();
  document.documentElement.classList.remove('modal-open');
});
sheetCloseBtn.addEventListener('click', () => sheet.close());
secondaryBtn.addEventListener('click', () => {
  const makeAnother = sheetState?.kind === 'ready';
  sheet.close();
  if (makeAnother) textEl.focus();
});

// Page unload / bfcache eviction: stop an in-flight encoder and free the current URL.
window.addEventListener('pagehide', () => {
  runs.abort();
  revokeCurrentUrl();
});

// Language switcher: translate without reloading (text, mode and the finished video stay),
// remember the choice and put ?lang= in the URL so reloads and shared links keep the language.
langEl.value = lang;
langEl.addEventListener('change', () => {
  const next = langEl.value;
  if (!isLang(next) || next === lang) return;
  const prev = lang;
  storage.set(LANG_KEY, next);
  const url = new URL(location.href);
  url.searchParams.set('lang', next);
  history.replaceState(null, '', url);
  applyLang(next);
  updateLimit();
  renderSheet();
  track('lang_change', { result: prev });
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = textEl.value.trim();
  if ((!text && modeEl.value !== 'drafts') || overLimit) return;
  void makeReply(text, modeEl.value as Mode);
});

/**
 * Renders a video into the sheet: from the user’s text, or a ready-made preset (then `text` is ignored).
 *
 * Each call owns a {@link RenderRun}. Starting again while a render is in flight aborts the
 * old run (encoder released inside the encode layer) and supersedes it: the old run's progress,
 * result, error and cleanup are all gated on `run.isCurrent()` so they can never touch the
 * sheet or buttons the new run is using.
 */
async function makeReply(text: string, mode: Mode, preset?: PresetId) {
  const run = runs.start();
  renderBtn.disabled = true;
  openSheet({ kind: 'rendering', progress: 0 });

  const chars = splitGraphemes(text).length;
  const started = performance.now();
  track('render_start', { mode, chars, result: preset && `preset:${preset}` });

  try {
    const { makeVideo } = await loadVideoModule();
    const { blob, duration } = await makeVideo(
      text,
      lang,
      mode,
      // Only the run currently shown may write progress into the sheet.
      (fraction) => {
        if (run.isCurrent()) setProgress(fraction);
      },
      run.signal,
      preset,
    );
    // Abort can win a race with finalization; never show a blob belonging to a canceled run.
    if (run.signal.aborted) return;
    // A newer run already owns the sheet: drop this blob without touching its state.
    // No object URL is created, so there is nothing to leak.
    if (!run.isCurrent()) return;

    // New successful run: recycle the previous result's object URL before replacing it.
    if (current) URL.revokeObjectURL(current.url);
    current = { blob, url: URL.createObjectURL(blob), mode };
    previewEl.src = current.url;
    track('render_done', {
      mode,
      chars,
      ms: Math.round(performance.now() - started),
      sec: Math.round(duration),
      kb: Math.round(blob.size / 1024),
      result: preset && `preset:${preset}`,
    });
    if (sheet.open) {
      sheetState = { kind: 'ready' };
      renderSheet();
      void previewEl.play().catch(() => {}); // muted autoplay is allowed, but just in case
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      // A superseded run's cancellation is bookkeeping, not a user-visible cancel.
      if (run.isCurrent()) track('render_cancel', { mode, chars, ms: Math.round(performance.now() - started) });
      return;
    }
    console.error(err);
    const unsupported = err instanceof UnsupportedError;
    track('render_fail', { mode, chars, result: unsupported ? 'unsupported' : 'error' });
    if (run.isCurrent() && sheet.open) {
      sheetState = { kind: 'error', unsupported };
      renderSheet();
    }
  } finally {
    // Only the latest run's cleanup may re-enable the buttons; a stale run leaves them alone.
    if (run.isCurrent()) {
      runs.end(run);
      updateLimit();
    }
  }
}

// Separate button: share must be called from a user gesture.
shareBtn.addEventListener('click', async () => {
  if (!current) return;
  const { mode } = current;
  track('share_click', { mode });
  const result = await shareOrDownload(current.blob, 'reply.mp4');
  track('share_result', { mode, result });
});
