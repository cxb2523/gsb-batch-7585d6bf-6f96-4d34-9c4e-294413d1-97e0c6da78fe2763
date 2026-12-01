/**
 * Source-scoped chapter loading and language-switch arbitration.
 *
 * This module is intentionally free of video.js / DOM imports so the race
 * semantics can be verified with a controllable fetch in plain Node.
 *
 * Guarantees
 * ----------
 * 1. Latest request wins. Every {@link ChapterSession.switchTo} call captures a
 *    monotonic sequence token. When the chapters arrive, the result is handed
 *    to the UI only if that switch is still the newest one AND the session is
 *    still bound to the current video source. An older request that resolves
 *    later is dropped before any UI mutation.
 * 2. Cache is bound to one video source: a new `ChapterSession` is created per
 *    source and {@link ChapterSession.invalidate} orphans the previous one.
 *    A late response from a pre-source-change load can neither populate the
 *    old session's cache (it is marked inactive) nor reach the player; the new
 *    source owns a fresh cache.
 * 3. Within one source, successfully loaded languages are cached and
 *    `switchTo` back to them is served from the cache without another fetch;
 *    concurrent loads for the same language are deduplicated.
 * 4. UI application is serialized through a chain and re-validated at execution
 *    time, so a superseded switch can never mount a second chapter track, label
 *    or progress control.
 */

import type { ChapterMarker } from './vtt-chapters';

export interface ChapterCacheEntry {
  langCode: string;
  chapterList: ChapterMarker[];
  vttUrl: string;
}

export interface ChapterFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type ChapterFetch = (
  url: string,
  init?: { signal?: AbortSignal }
) => Promise<ChapterFetchResponse>;

export interface ChapterLogger {
  debug?(message: string, ...args: unknown[]): void;
  info?(message: string, ...args: unknown[]): void;
  warn?(message: string, ...args: unknown[]): void;
  error?(message: string, ...args: unknown[]): void;
}

export interface ChapterSessionHooks {
  /** Parses raw VTT text into chapter markers (the production parser). */
  parseVtt: (vtt: string) => ChapterMarker[];
  /** Fetch implementation; defaults to the global `fetch`. */
  fetch?: ChapterFetch;
  /**
   * Mount a chapter list into the player (chapter text track + label +
   * progress-bar markers). The player wiring performs the full teardown of the
   * previous chapter UI inside this callback, so each winning swap leaves
   * exactly one track/label/control.
   */
  apply: (chapters: ChapterMarker[], langCode: string) => void | Promise<void>;
  /** Optional logger (usually the Video.js player's `log`). */
  log?: ChapterLogger;
  /** Resolve the VTT URL for a language known to this source. */
  resolveUrl?: (langCode: string) => string | undefined;
}

export type ChapterSwitchReason =
  | 'applied'
  | 'applied-empty'
  | 'stale'
  | 'invalidated'
  | 'unknown-language';

export interface ChapterSwitchResult {
  langCode: string;
  /** Whether this switch's chapters were actually mounted. */
  applied: boolean;
  reason: ChapterSwitchReason;
  chapterCount: number;
  /** Monotonic token of this switch; larger = requested later. */
  seq: number;
}

export class ChapterSession {
  private readonly cache = new Map<string, ChapterCacheEntry>();
  private readonly inflight = new Map<string, Promise<ChapterMarker[]>>();
  private readonly fetchCounts = new Map<string, number>();
  private readonly abortControllers = new Set<AbortController>();

  /** Monotonic switch token; incremented on every switchTo and on invalidate. */
  private latestSeq = 0;
  /** False once the bound video source changes / the runtime is torn down. */
  private active = true;
  /** Language whose chapters were last mounted (updated only by winning swaps). */
  private appliedLang: string | null = null;

  /** Serializes UI mutations so swaps can never interleave. */
  private applyChain: Promise<void> = Promise.resolve();

  private readonly hooks: ChapterSessionHooks;

  constructor(hooks: ChapterSessionHooks) {
    this.hooks = hooks;
  }

  // ─── Introspection (used by diagnostics and verification) ─────────────────

  get isActive(): boolean {
    return this.active;
  }

  get currentLang(): string | null {
    return this.appliedLang;
  }

  hasCached(langCode: string): boolean {
    return this.cache.has(langCode);
  }

  getCached(langCode: string): ChapterMarker[] | undefined {
    return this.cache.get(langCode)?.chapterList;
  }

  /** Languages currently held in this source's cache. */
  cachedLanguages(): string[] {
    return Array.from(this.cache.keys());
  }

  /** Number of network fetches issued for a language within this session. */
  fetchCountFor(langCode: string): number {
    return this.fetchCounts.get(langCode) ?? 0;
  }

  /** Total network fetches issued by this session. */
  totalFetchCount(): number {
    let total = 0;
    this.fetchCounts.forEach((count) => {
      total += count;
    });
    return total;
  }

  /** Languages with a load still in flight. */
  inflightLanguages(): string[] {
    return Array.from(this.inflight.keys());
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * Detach the session from its video source. Pending loads become invalid:
   * their results are neither cached nor applied. In-flight requests are
   * aborted when the fetch implementation honors the signal.
   */
  invalidate(): void {
    this.active = false;
    // Bump the token so any switch currently waiting on data loses.
    this.latestSeq += 1;

    for (const controller of this.abortControllers) {
      try {
        controller.abort();
      } catch {
        // AbortController is available in every supported environment.
      }
    }
    this.abortControllers.clear();

    // Drop the source cache with the session. The session object itself is
    // discarded by the player runtime after a source change.
    this.cache.clear();
  }

  // ─── Loading + caching ────────────────────────────────────────────────────

  /**
   * Load (and cache) the chapters for one language.
   *
   * - Cache hits resolve immediately without network access.
   * - Concurrent callers for the same language share one in-flight request.
   * - A response that arrives after {@link invalidate} is discarded and never
   *   written to the cache.
   *
   * The returned list is never applied to the UI by this method; use
   * {@link switchTo} for that.
   */
  loadLanguage(langCode: string, vttUrl?: string): Promise<ChapterMarker[]> {
    const cached = this.cache.get(langCode);
    if (cached) {
      return Promise.resolve(cached.chapterList);
    }

    const pending = this.inflight.get(langCode);
    if (pending) {
      return pending;
    }

    const url = vttUrl ?? this.hooks.resolveUrl?.(langCode);
    if (!url) {
      return Promise.resolve([]);
    }

    this.fetchCounts.set(langCode, (this.fetchCounts.get(langCode) ?? 0) + 1);

    const controller = new AbortController();
    this.abortControllers.add(controller);

    const fetchImpl: ChapterFetch =
      this.hooks.fetch ??
      ((globalThis as { fetch?: ChapterFetch }).fetch as ChapterFetch | undefined) ??
      (() => Promise.reject(new Error('fetch is not available')));

    const loadPromise = (async (): Promise<ChapterMarker[]> => {
      try {
        const response = await fetchImpl(url, { signal: controller.signal });

        // Source changed while the request was in flight: drop the result.
        if (!this.active) {
          return [];
        }

        if (response.status === 202) {
          this.hooks.log?.warn?.(`Chapters for ${langCode} are still being generated`);
          return [];
        }
        if (!response.ok) {
          this.hooks.log?.warn?.(
            `Chapter VTT fetch failed for ${langCode} with status: (${response.status})`
          );
          return [];
        }

        const vttData = await response.text();

        // The source may have changed while reading the body too.
        if (!this.active) {
          return [];
        }

        const chapterList = this.hooks.parseVtt(vttData);

        // Only a live session writes its source-bound cache.
        this.cache.set(langCode, { langCode, chapterList, vttUrl: url });
        return chapterList;
      } catch (error) {
        if (controller.signal.aborted || !this.active) {
          return [];
        }
        this.hooks.log?.error?.(
          `Failed to fetch chapters for ${langCode}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        return [];
      } finally {
        this.inflight.delete(langCode);
        this.abortControllers.delete(controller);
      }
    })();

    this.inflight.set(langCode, loadPromise);
    return loadPromise;
  }

  // ─── Latest-wins switching ───────────────────────────────────────────────

  /**
   * Switch the visible chapters to `langCode`.
   *
   * The call with the highest sequence token at resolution time wins. Older
   * calls that resolve later return `{ applied: false, reason: 'stale' }` and
   * never touch the player UI. The winning swap is serialized and re-checked
   * inside the UI chain.
   */
  async switchTo(langCode: string, vttUrl?: string): Promise<ChapterSwitchResult> {
    const seq = (this.latestSeq += 1);
    const isCurrent = (): boolean => this.active && seq === this.latestSeq;

    const knownUrl = vttUrl ?? this.hooks.resolveUrl?.(langCode);
    if (!knownUrl && !this.cache.has(langCode)) {
      this.hooks.log?.warn?.(`No chapter track found for language: ${langCode}`);
      return { langCode, applied: false, reason: 'unknown-language', chapterCount: 0, seq };
    }

    let chapterList: ChapterMarker[];
    try {
      chapterList = await this.loadLanguage(langCode, knownUrl);
    } catch {
      chapterList = [];
    }

    // Superseded by a newer switch, or orphaned by a source change: stop here.
    if (!isCurrent()) {
      return {
        langCode,
        applied: false,
        reason: this.active ? 'stale' : 'invalidated',
        chapterCount: chapterList.length,
        seq,
      };
    }

    return this.enqueueApply(langCode, chapterList, seq);
  }

  /**
   * Queue the UI swap. The token is re-checked when the chain reaches this
   * task so a swap that was current when its data arrived but got queued
   * behind another swap is still dropped.
   */
  private enqueueApply(
    langCode: string,
    chapterList: ChapterMarker[],
    seq: number
  ): Promise<ChapterSwitchResult> {
    const run = this.applyChain.then(async (): Promise<ChapterSwitchResult> => {
      if (!this.active || seq !== this.latestSeq) {
        return {
          langCode,
          applied: false,
          reason: this.active ? 'stale' : 'invalidated',
          chapterCount: chapterList.length,
          seq,
        };
      }

      try {
        await this.hooks.apply(chapterList, langCode);
      } catch (error) {
        this.hooks.log?.warn?.(
          `Failed to apply chapters for ${langCode}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }

      // A newer switch may have invalidated this one while the apply ran.
      if (!this.active || seq !== this.latestSeq) {
        return {
          langCode,
          applied: false,
          reason: this.active ? 'stale' : 'invalidated',
          chapterCount: chapterList.length,
          seq,
        };
      }

      this.appliedLang = langCode;
      return {
        langCode,
        applied: true,
        reason: chapterList.length > 0 ? 'applied' : 'applied-empty',
        chapterCount: chapterList.length,
        seq,
      };
    });

    // Keep the chain alive even if an individual apply rejects (the hook
    // already catches, but this guards the chain itself).
    this.applyChain = run.then(
      () => undefined,
      () => undefined
    );

    return run;
  }
}
