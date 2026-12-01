import type Player from 'video.js/dist/types/player';
import type { SourceOptions, IKPlayerOptions } from '../../interfaces';
import { parseChaptersFromVTT, type ChapterMarker } from './vtt-chapters';
import { ChapterSession, type ChapterLogger } from './chapter-session';
import { CleanupRegistry } from '../../cleanup-registry';
import { prepareChaptersVttSrc } from '../../utils';
// Side effect: register the ChapterMarkersProgressBarControl Video.js
// component referenced by name in mountChapters(). Kept here so importing the
// chapters module directly (tests, alternate entries) also registers it.
import './chapterMarkerProgressBar';

/** Debounce for subtitle `change` events; the session itself is latest-wins. */
const SUBTITLE_SWITCH_DEBOUNCE_MS = 50;

/**
 * Per-player chapter runtime. A new runtime is created lazily for each player
 * instance (so multiple players on one page never share chapter state), and a
 * fresh {@link ChapterSession} is installed for every video source.
 */
interface ChapterRuntime {
  player: Player;
  /** Session bound to the current video source; null before the first init. */
  session: ChapterSession | null;
  /** Listeners owned by the currently mounted chapter set (cuechange, …). */
  perChapterCleanup: CleanupRegistry | null;
  /**
   * Resources owned by the current source wiring: the subtitle-track `change`
   * listener and the debounce/attach timers. Disposed and replaced on every
   * source change so old listeners/timers can never fire into a new source.
   */
  sourceCleanup: CleanupRegistry;
}

const runtimes = new WeakMap<Player, ChapterRuntime>();

function getRuntime(player: Player): ChapterRuntime {
  let runtime = runtimes.get(player);
  if (!runtime) {
    runtime = {
      player,
      session: null,
      perChapterCleanup: null,
      sourceCleanup: new CleanupRegistry(),
    };
    runtimes.set(player, runtime);
  }
  return runtime;
}

function getChapterLogger(player: Player): ChapterLogger {
  return player.log as unknown as ChapterLogger;
}

/**
 * Remove existing chapter text tracks of kind `chapters` from the player.
 */
function cleanupChapterTextTracks(player: Player): void {
  const playerWithTextTracks = player as unknown as {
    remoteTextTracks(): TextTrackList;
    removeRemoteTextTrack(track: TextTrack): void;
  };
  const textTracks = playerWithTextTracks.remoteTextTracks();

  for (let i = textTracks.length - 1; i >= 0; i--) {
    if (textTracks[i].kind === 'chapters') {
      playerWithTextTracks.removeRemoteTextTrack(textTracks[i]);
    }
  }
}

/**
 * Remove the chapter label display from the control bar.
 */
function cleanupChapterLabelDisplay(player: Player): void {
  const playerWithQuery = player as unknown as {
    $(selector: string): HTMLElement | null;
  };
  const spacer = playerWithQuery.$('.vjs-control-bar .vjs-spacer') as HTMLElement | null;
  if (spacer) {
    spacer.classList.remove('vjs-control-bar-chapter-wrapper');
    const display = spacer.querySelector('.vjs-control-bar-chapter-display');
    if (display) {
      display.remove();
    }
  }
}

/**
 * Tear down the chapter UI for the active language/source: chapter text
 * tracks, the control-bar label, per-chapter listeners and the progress-bar
 * marker control. Safe to call repeatedly; leaves the subtitle sync listener
 * alone (that lives in `sourceCleanup`).
 */
function cleanupChapterUi(player: Player, runtime: ChapterRuntime): void {
  cleanupChapterTextTracks(player);
  cleanupChapterLabelDisplay(player);

  if (runtime.perChapterCleanup) {
    runtime.perChapterCleanup.dispose();
    runtime.perChapterCleanup = null;
  }

  const existing = player.getChild('ChapterMarkersProgressBarControl');
  if (existing) {
    try {
      existing.dispose();
    } catch {
      // The control may already be torn down with the player.
    }
  }
}

/**
 * Begin a new video-source generation for a player: invalidate the previous
 * source's chapter session (so its in-flight loads/switches are discarded),
 * remove its chapter UI and release the subtitle sync listener/timers.
 * Returns the runtime whose `sourceCleanup` is now fresh.
 */
function resetChapterSource(player: Player): ChapterRuntime {
  const runtime = getRuntime(player);

  // Invalidate first: any continuation from the old source's requests sees the
  // session as inactive and stops before caching or applying.
  runtime.session?.invalidate();
  runtime.session = null;

  cleanupChapterUi(player, runtime);

  // Removes the previous source's textTrack 'change' listener and clears any
  // pending debounce/attach timers.
  runtime.sourceCleanup.dispose();
  runtime.sourceCleanup = new CleanupRegistry();

  return runtime;
}

/**
 * Mount a chapter list into the player: one `chapters` text track with cues,
 * the control-bar label (cuechange-driven) and the progress-bar marker control.
 * The previous chapter UI is torn down first, so a language swap never leaves
 * duplicate tracks, labels or controls.
 */
function mountChapters(
  player: Player,
  runtime: ChapterRuntime,
  chapterList: ChapterMarker[],
  langCode: string
): void {
  // Always swap from a clean slate. The session serializes swaps, but this
  // makes the mount itself idempotent even if called directly.
  cleanupChapterUi(player, runtime);

  if (chapterList.length === 0) {
    return;
  }

  try {
    const trackEl = player.addRemoteTextTrack(
      {
        kind: 'chapters',
        default: true,
      },
      false
    ) as unknown as HTMLTrackElement;

    const chaptersTrack = trackEl.track;

    chapterList.forEach((chapter) => {
      const cue = new VTTCue(chapter.startTime, chapter.endTime, chapter.label);
      chaptersTrack.addCue(cue);
    });

    setupChapterLabelDisplay(player, runtime, chaptersTrack);

    // Update the chapters button so its menu reflects the new track.
    const controlBar = player.getChild('ControlBar');
    if (controlBar) {
      const chaptersButton = controlBar.getChild('ChaptersButton') as unknown as
        | { update?: () => void }
        | null
        | undefined;
      if (chaptersButton && typeof chaptersButton.update === 'function') {
        chaptersButton.update();
      }
    }
  } catch (e) {
    player.log.warn(`Failed to create chapter text track for ${langCode}: ${e}`);
  }

  const existingControl = player.getChild('ChapterMarkersProgressBarControl');
  if (existingControl) {
    try {
      existingControl.dispose();
    } catch {
      // ignore
    }
  }
  player.addChild('ChapterMarkersProgressBarControl', { chapters: chapterList });
}

/**
 * Setup the listener that switches chapters to match the active subtitle
 * language. All listeners/timers are registered on the runtime's source
 * registry and removed when the source changes.
 */
function setupSubtitleChapterSync(
  player: Player,
  runtime: ChapterRuntime,
  session: ChapterSession,
  languageUrls: ReadonlyMap<string, string>
): void {
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingTimer = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };
  runtime.sourceCleanup.register(clearPendingTimer);

  const handler = () => {
    // Get a fresh reference to textTracks inside the handler to avoid stale
    // references when source changes reset/clear the TextTrackList.
    const currentTextTracks = player.textTracks();
    if (!currentTextTracks || player.isDisposed()) {
      return;
    }

    let targetLang = 'base';

    // Find the active subtitle/caption track. TextTrackList is array-like.
    const textTracksList = currentTextTracks as unknown as TextTrack[];
    for (let i = 0; i < textTracksList.length; i++) {
      const track = textTracksList[i];
      if (
        (track.kind === 'subtitles' || track.kind === 'captions') &&
        track.mode === 'showing'
      ) {
        targetLang = (track.language || 'en').toLowerCase();
        break;
      }
    }

    // Normalize: a language without a translated chapter VTT falls back to
    // the source's base chapters.
    if (!languageUrls.has(targetLang) && languageUrls.has('base')) {
      targetLang = 'base';
    }

    // The session already shows this language (its latest winning switch).
    if (targetLang === session.currentLang) {
      return;
    }

    // Debounce rapid track-change events; the session's monotonic token is the
    // ultimate latest-request-wins guard.
    clearPendingTimer();
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (player.isDisposed() || !session.isActive) {
        return;
      }
      const url = languageUrls.get(targetLang);
      session.switchTo(targetLang, url).catch((err) => {
        player.log.warn('Chapter switch failed:', err);
      });
    }, SUBTITLE_SWITCH_DEBOUNCE_MS);
  };

  // Defer listener setup to the next tick to ensure the TextTrackList is
  // stable. The timer is tracked so a source change cancels it.
  runtime.sourceCleanup.registerTimeout(() => {
    if (player.isDisposed() || !session.isActive) {
      return;
    }

    const textTracks = player.textTracks();
    runtime.sourceCleanup.registerEventListener(
      textTracks as unknown as EventTarget,
      'change',
      handler
    );
    handler(); // initial sync
  }, 0);
}

/**
 * Setup the chapter label display in the control bar.
 * Displays the current chapter name and updates on cuechange events.
 */
function setupChapterLabelDisplay(
  player: Player,
  runtime: ChapterRuntime,
  chaptersTrack: TextTrack
): void {
  const playerWithQuery = player as unknown as {
    $(selector: string): HTMLElement | null;
  };

  const controlBarChapterHolder =
    (playerWithQuery.$('.vjs-control-bar-chapter-display') as HTMLElement | null) ||
    document.createElement('div');
  controlBarChapterHolder.setAttribute('class', 'vjs-control-bar-chapter-display');

  const spacer = playerWithQuery.$('.vjs-control-bar .vjs-spacer') as HTMLElement | null;
  if (!spacer) {
    player.log.warn('Control bar spacer not found, cannot setup chapter display');
    return;
  }

  const existingDisplay = spacer.querySelector('.vjs-control-bar-chapter-display');
  if (existingDisplay) {
    existingDisplay.remove();
  }

  spacer.classList.add('vjs-control-bar-chapter-wrapper');
  spacer.appendChild(controlBarChapterHolder);

  const cueChangeHandler = () => {
    // Safari needs Array.from() for activeCues
    const activeCues = Array.from(chaptersTrack.activeCues ?? []);
    if (activeCues.length > 0) {
      const cue = activeCues[0] as VTTCue;
      controlBarChapterHolder.innerText = cue.text || '';
    } else {
      controlBarChapterHolder.innerText = '';
    }
  };

  // Owned by the current chapter set and disposed on every language/source swap.
  if (!runtime.perChapterCleanup) {
    runtime.perChapterCleanup = new CleanupRegistry();
  }
  runtime.perChapterCleanup.registerEventListener(
    chaptersTrack,
    'cuechange',
    cueChangeHandler
  );
  cueChangeHandler();
}

function waitForLoadedMetadata(player: Player): Promise<void> {
  return new Promise((resolve) => {
    if (player.readyState() > 0) {
      resolve();
      return;
    }
    player.one('loadedmetadata', () => resolve());
  });
}

/**
 * Install the session for the current source generation. If a stale
 * overlapping initialization installed a session in the meantime, retire it
 * so its in-flight loads/switches can never apply to the newer source.
 */
function installSession(runtime: ChapterRuntime, session: ChapterSession): void {
  if (runtime.session && runtime.session !== session) {
    runtime.session.invalidate();
  }
  runtime.session = session;
}

/**
 * Initialize chapter markers for the video player.
 *
 * Supports three entry behaviors:
 * 1. Auto-generate: `chapters: true` (with optional translated chapter VTTs,
 *    synced to the active subtitle language via latest-request-wins switches).
 * 2. Manual VTT URL: `chapters: { url: string }`.
 * 3. Manual object: `chapters: { [timeInSec]: title }`.
 *
 * The chapter cache and all in-flight loads are bound to the current source:
 * every call (typically one per `loadstart`) tears down the previous source's
 * session and invalidates its pending results.
 */
export async function initChapterMarkers(
  player: Player,
  source: SourceOptions | SourceOptions[] | null,
  ikGlobalSettings: IKPlayerOptions
): Promise<void> {
  // New source generation: clean up old chapter UI/listeners and invalidate
  // every load/switch started for the previous source.
  const runtime = resetChapterSource(player);

  if (!source) {
    return;
  }

  const src = Array.isArray(source) ? source[0] : source;
  if (!src || !src.chapters) {
    return;
  }

  await waitForLoadedMetadata(player);

  // The session for THIS source generation. The URL map is populated by the
  // auto-generate branch and read lazily by the subtitle sync handler.
  const languageUrls = new Map<string, string>();
  const session = new ChapterSession({
    parseVtt: parseChaptersFromVTT,
    fetch: (url, init) => fetch(url, init),
    apply: (chapterList, langCode) => mountChapters(player, runtime, chapterList, langCode),
    log: getChapterLogger(player),
    resolveUrl: (langCode) => languageUrls.get(langCode),
  });
  installSession(runtime, session);

  // This initialization is current only while its own session is still the
  // runtime's active session (a newer overlapping init replaces/invalidates it).
  const isCurrentGeneration = (): boolean =>
    !player.isDisposed() && runtime.session === session && session.isActive;

  if (typeof src.chapters === 'object' && 'url' in src.chapters) {
    // ─── Entry 2: Manual VTT URL ────────────────────────────────────────────
    let vttUrl = src.chapters.url;

    if (ikGlobalSettings.signerFn) {
      try {
        vttUrl = await ikGlobalSettings.signerFn(vttUrl);
      } catch (err) {
        player.log.error(
          `Failed to sign chapter VTT URL: ${err instanceof Error ? err.message : String(err)}`
        );
        return;
      }
    }

    if (!isCurrentGeneration()) {
      return;
    }

    // Routed through the session so the fetch is deduplicated/tracked and a
    // source change mid-fetch invalidates the result.
    await session.switchTo('manual-url', vttUrl);
    return;
  }

  if (typeof src.chapters === 'object') {
    // ─── Entry 3: Manual chapter object ─────────────────────────────────────
    if (!isCurrentGeneration()) {
      return;
    }

    const entries = Object.entries(src.chapters)
      .map(([time, label]) => ({ startTime: Number(time), label: String(label) }))
      .sort((a, b) => a.startTime - b.startTime);

    const duration = player.duration() || 0;

    const chapterList: ChapterMarker[] = entries.map((entry, index) => {
      const endTime =
        index < entries.length - 1
          ? entries[index + 1].startTime
          : duration || entry.startTime + 10;
      return {
        startTime: entry.startTime,
        endTime: endTime,
        label: entry.label,
      };
    });

    if (chapterList.length > 0) {
      mountChapters(player, runtime, chapterList, 'manual');
    }
    return;
  }

  if (src.chapters === true) {
    // ─── Entry 1: Auto-generate chapters with translations ────────────────────
    try {
      const { baseUrl, translatedUrls } = await prepareChaptersVttSrc(src, ikGlobalSettings);

      languageUrls.set('base', baseUrl);
      for (const [langCode, url] of translatedUrls.entries()) {
        languageUrls.set(langCode, url);
      }

      if (!isCurrentGeneration()) {
        return;
      }

      // Load + mount the base (default) chapters through the latest-wins
      // switch path so the session's applied language is initialized.
      await session.switchTo('base', baseUrl);

      // A newer source init may have taken over while the base load settled.
      if (!isCurrentGeneration()) {
        return;
      }

      // Pre-load translated chapters in the background so switching to a
      // subtitle language is a cache hit. Each load is bound to this source
      // session and cannot leak into a later source's cache.
      if (translatedUrls.size > 0) {
        for (const [langCode, url] of translatedUrls.entries()) {
          session.loadLanguage(langCode, url).catch((err) => {
            player.log.warn(`Failed to pre-load chapters for ${langCode}:`, err);
          });
        }

        setupSubtitleChapterSync(player, runtime, session, languageUrls);
      }
    } catch (e) {
      player.log.error(`Failed to fetch default chapters VTT: ${e}`);
    }
  }
}
