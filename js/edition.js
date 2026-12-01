// Edition (audio version) state machine — the single source of truth for *which version* of an episode is
// playing: 'sub' (Japanese audio with subtitles) or 'dub' (English audio).
//
// Every version-dependent subsystem reads the current edition from here:
//   • source resolution (js/sources.js) keys its cache by edition
//   • segment warm-up (js/prefetch.js) keeps its cache per playback URL, i.e. per edition
//   • the player re-resolves the source, re-picks default subtitles, re-arms the next-episode card and
//     rewrites Media Session metadata whenever the edition changes
//
// Two independent generations guard async work:
//   • loadSeq  — bumped on every episode/title load; an edition switch in flight for a previous episode is
//                dropped the moment a new episode starts loading.
//   • switchSeq — bumped on every edition switch; when the viewer switches twice in a row, the first
//                (slower) resolution resolves stale and is discarded so the final state always matches the
//                last choice, with no residual loading state.
export const EDITIONS = ['sub', 'dub'];
export const normalizeEdition = (e) => (e === 'dub' ? 'dub' : 'sub');

export class EditionController {
  /**
   * @param {{getPref?: (k: string) => any, setPref?: (k: string, v: any) => void}} [hooks]
   *   prefs hooks default to a no-op in-memory store so the controller is testable outside the player.
   */
  constructor({ getPref, setPref } = {}) {
    this.edition = 'sub';
    this.loadSeq = 0;
    this.switchSeq = 0;
    this.switching = false;
    this._get = getPref || (() => undefined);
    this._set = setPref || (() => {});
  }

  /** Initialise from a persisted preference (or an explicitly supplied edition, e.g. when entering an episode). */
  init(edition) {
    this.loadSeq++;
    this.switchSeq++;
    this.switching = false;
    this.edition = normalizeEdition(edition ?? this._get('edition'));
    return this.edition;
  }

  /** Begin a new episode/title load: in-flight switches from the previous episode become stale. */
  beginLoad(edition) {
    this.loadSeq++;
    this.switchSeq++;
    this.switching = false;
    if (edition !== undefined) this.edition = normalizeEdition(edition);
    return this.loadSeq;
  }

  /** Forget every in-flight switch (used when the player tears down). */
  cancel() {
    this.loadSeq++;
    this.switchSeq++;
    this.switching = false;
  }

  get current() {
    return this.edition;
  }

  /**
   * Resolve and apply a new edition.
   * @param {'sub'|'dub'} edition
   * @param {(edition: 'sub'|'dub') => Promise<object|null>} resolve  returns the source for that edition,
   *   or null when the version is unavailable
   * @param {{onUnavailable?: (edition: string) => void, onApply?: (src: object, edition: string) => void|Promise<void>,
   *          onBusyChange?: (busy: boolean) => void}} [handlers]
   * @returns {Promise<{ok: boolean, src?: object, stale?: boolean}>}
   */
  async switchTo(edition, resolve, handlers = {}) {
    const want = normalizeEdition(edition);
    if (want === this.edition && !this.switching) return { ok: true, src: null, same: true };
    const loadTok = this.loadSeq;
    const switchTok = ++this.switchSeq;
    this.switching = true;
    handlers.onBusyChange?.(true);
    let src;
    try {
      src = await resolve(want);
    } catch {
      src = null;
    }
    // A newer switch, an episode jump or teardown happened while resolving: this answer belongs to nobody.
    if (switchTok !== this.switchSeq || loadTok !== this.loadSeq) {
      if (switchTok === this.switchSeq) handlers.onBusyChange?.(false);
      return { ok: false, stale: true };
    }
    this.switching = false;
    handlers.onBusyChange?.(false);
    if (!src) {
      // Keep the current edition playing; the caller restores the non-loading UI state.
      handlers.onUnavailable?.(want);
      return { ok: false };
    }
    this.edition = want;
    this._set('edition', want);
    await handlers.onApply?.(src, want);
    return { ok: true, src };
  }
}

/** Human label for an edition, used in panels, Media Session metadata and toasts. */
export const editionLabel = (edition) => (normalizeEdition(edition) === 'dub' ? 'English · Dub' : 'Japanese · Subtitled');

/** Default subtitle language for an edition. Dubs default to English subs; subbed streams use the viewer's pick. */
export const defaultSubLang = (edition, preferred = 'en') => (normalizeEdition(edition) === 'dub' ? 'en' : preferred);
