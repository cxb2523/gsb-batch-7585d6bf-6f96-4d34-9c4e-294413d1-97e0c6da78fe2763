/**
 * M3U8 master-playlist parsing + stale-request-safe quality resolution.
 *
 * The parser itself is pure-ish (fetch + text parsing) and works in Node as
 * long as a global fetch exists. `QualityResolutionController` is the part
 * that fixes the server-switch race: every new resolution invalidates the
 * previous request. A late response from server 1 can therefore never write
 * `qualityOptions` or trigger `applyQuality` for server 2.
 */

import type { QualityLevel, QualityOption } from './types';
import { AUTO_QUALITY_OPTION } from './types';

const QUALITY_TIERS = [2160, 1440, 1080, 720, 480, 360, 240];

const snapToTier = (h: number): number => {
  let closest = QUALITY_TIERS[0];
  let minDiff = Math.abs(h - closest);
  for (const tier of QUALITY_TIERS) {
    const diff = Math.abs(h - tier);
    if (diff < minDiff) {
      minDiff = diff;
      closest = tier;
    }
  }
  return closest;
};

/** Resolve a possibly-relative/root-absolute child playlist URL against the master URL. */
export const resolveUrl = (base: string, child: string): string => {
  const trimmed = child.trim();
  // Absolute URL (http/https/anything with a scheme) — use as-is.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  try {
    // Handles relative ("720p/index.m3u8"), root-absolute ("/server2/...")
    // and protocol-relative ("//cdn/...") references correctly.
    return new URL(trimmed, base).href;
  } catch {
    // Fallback for exotic base schemes: directory-relative concatenation
    // (the original parser behaviour).
    const baseDir = base.substring(0, base.lastIndexOf('/') + 1);
    return baseDir + trimmed;
  }
};

export interface ParseM3u8Options {
  /** AbortSignal for cancelling an in-flight fetch when the server changes. */
  signal?: AbortSignal;
  /** Injectable fetch (tests / non-standard runtimes). */
  fetchImpl?: typeof fetch;
  /** Extra headers merged over the default UA header. */
  headers?: Record<string, string>;
}

/**
 * Parse an HLS master playlist into quality options sorted highest-first,
 * always including an `Auto` entry. Playlists without `#EXT-X-STREAM-INF`
 * (i.e. a media playlist or a direct file) yield just `[Auto]`.
 *
 * Never throws: network/parse failures degrade to `[Auto]`, matching the
 * previous behaviour so playback is never blocked by quality discovery.
 */
export const parseM3u8Qualities = async (
  m3u8Url: string,
  options: ParseM3u8Options = {},
): Promise<QualityOption[]> => {
  const fetchImpl = options.fetchImpl ?? (globalThis as any).fetch;
  try {
    const res = await fetchImpl(m3u8Url, {
      headers: { 'User-Agent': 'Mozilla/5.0', ...(options.headers ?? {}) },
      signal: options.signal,
    });
    const text = await res.text();

    if (!text.includes('#EXT-X-STREAM-INF')) {
      return [AUTO_QUALITY_OPTION];
    }

    const seen = new Map<number, QualityOption>();
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-STREAM-INF')) continue;

      let childUri = '';
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j].trim();
        if (next && !next.startsWith('#')) {
          childUri = next;
          break;
        }
      }

      let height = 0;
      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      if (resMatch) {
        height = snapToTier(parseInt(resMatch[2], 10));
      } else {
        const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
        if (bwMatch) {
          const bw = parseInt(bwMatch[1], 10);
          if (bw >= 4_000_000) height = 1080;
          else if (bw >= 2_000_000) height = 720;
          else if (bw >= 800_000) height = 480;
          else height = 360;
        }
      }

      if (height && !seen.has(height)) {
        seen.set(height, {
          label: `${height}p`,
          value: String(height),
          resolution: height,
          uri: childUri ? resolveUrl(m3u8Url, childUri) : undefined,
        });
      }
    }

    const sorted = Array.from(seen.values()).sort(
      (a, b) => (b.resolution ?? 0) - (a.resolution ?? 0),
    );
    return [AUTO_QUALITY_OPTION, ...sorted];
  } catch (err) {
    // Aborts are expected when the user switches server quickly; callers
    // guard staleness anyway. Degrade quietly to Auto.
    if ((err as any)?.name !== 'AbortError') {
      // eslint-disable-next-line no-console
      console.warn('[Player] Failed to parse quality playlist:', m3u8Url, err);
    }
    return [AUTO_QUALITY_OPTION];
  }
};

export interface QualityResolutionOutcome {
  /** Options for the resolved server (always includes Auto). */
  options: QualityOption[];
  /** The quality the UI should apply: saved preference if present, else Auto. */
  quality: QualityLevel;
  /** The master URL this outcome belongs to. */
  masterUrl: string;
}

export interface QualityResolutionDeps {
  parse: (url: string, signal: AbortSignal) => Promise<QualityOption[]>;
  /** Read the user's saved quality preference at resolution time. */
  getSavedQuality: () => QualityLevel;
  /** Called ONLY for the latest non-cancelled request. */
  onOutcome: (outcome: QualityResolutionOutcome) => void;
}

/**
 * Serialises quality discovery across server switches.
 *
 * Usage in a React effect:
 *
 *   useEffect(() => {
 *     const cancel = qualityController.resolve(activeServerUrl, deps);
 *     return cancel; // effect cleanup invalidates this request
 *   }, [activeServerUrl]);
 *
 * A request is considered stale when:
 *   - the effect cleanup ran (server changed / unmount),
 *   - a newer `resolve()` bumped the sequence,
 *   - or its AbortSignal fired.
 * Stale outcomes are dropped BEFORE any state write or `applyQuality` call.
 */
export class QualityResolutionController {
  private seq = 0;
  private currentAbort: AbortController | null = null;

  resolve(masterUrl: string, deps: QualityResolutionDeps): () => void {
    const requestId = ++this.seq;

    // Cancel any in-flight parse from a previous server.
    this.currentAbort?.abort();
    const controller = new AbortController();
    this.currentAbort = controller;

    let cancelled = false;

    deps
      .parse(masterUrl, controller.signal)
      .then((options) => {
        if (cancelled || requestId !== this.seq || controller.signal.aborted) {
          return; // stale: late result from an older server — drop it
        }
        const saved = deps.getSavedQuality() || 'auto';
        const exists = options.some((o) => o.value === saved);
        deps.onOutcome({
          options,
          quality: exists ? saved : 'auto',
          masterUrl,
        });
      })
      .catch(() => {
        // parse() already swallows errors; this is a defensive no-op.
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }

  /** Invalidate everything (screen unmount). */
  dispose(): void {
    this.seq += 1;
    this.currentAbort?.abort();
    this.currentAbort = null;
  }

  /** Number of resolutions started (useful for tests/debugging). */
  get requestCount(): number {
    return this.seq;
  }
}
