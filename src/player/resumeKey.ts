/**
 * Source-scoped resume keys.
 *
 * The old implementation stored every resume record under `resume:<title>`.
 * That collapsed distinct playback sources that happened to share a title
 * (same series name, different episode titles aside; same title on different
 * servers; the same movie resolved through different streams). Switching
 * servers then read/wrote the wrong position — the classic "old video's
 * position lands on the new video" bug.
 *
 * The key now mixes:
 *   - a stable slug of the human-readable title (kept for debugging and for
 *     namespacing in storage),
 *   - a non-reversible fingerprint of the *source identity* (the selected
 *     server/master URL, or an explicit content id when no URL is available).
 *
 * Quality switches do NOT change the key: the identity is the server/master
 * playlist, never the variant child playlist URI (`activeUri` swaps between
 * master and child during a quality change).
 *
 * Keys stay under the legacy `resume:` prefix so any external tooling that
 * scans for resume records still recognises the family.
 */

export const RESUME_PREFIX = 'resume:';

/** Bumped when the key shape changes; keeps v1 title-only records isolated. */
export const RESUME_KEY_SCHEMA = 'v2';

/** Do not offer resume for positions at or past this fraction of duration. */
export const RESUME_THRESHOLD = 0.95;

/** Positions at/below this many seconds are not worth a resume prompt. */
export const MIN_RESUME_POSITION = 5;

export interface ResumeRecord {
  position: number;
  duration: number;
  savedAt?: number;
  /** Source identity the record belongs to (diagnostics only). */
  sourceUrl?: string;
  title?: string;
}

export interface ResumeKeyParams {
  title?: string | null;
  /** The selected server/master URL — the primary source identity. */
  sourceUrl?: string | null;
  /** Fallback identity when no source URL exists (e.g. route contentId). */
  contentId?: string | number | null;
}

/**
 * FNV-1a 32-bit hash rendered as base-36. Synchronous, dependency-free and
 * stable across runs/platforms — storage keys must not depend on Math.random
 * or Date.
 */
export function fingerprint(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    // FNV prime (32-bit), keep in unsigned 32-bit range.
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Normalise a source URL for identity purposes: trim whitespace and drop the
 * fragment (`#...`). Query strings are kept — signed/unique stream URLs are
 * part of the source identity and must not be collapsed.
 */
export function normalizeSourceIdentity(url: string): string {
  return String(url ?? '').trim().split('#')[0];
}

/**
 * Turn a title into a storage-key-safe slug. Unicode letters/numbers
 * (including Arabic/CJK) are preserved; runs of everything else become `-`.
 */
export function titleSlug(title: string | null | undefined): string {
  const raw = String(title ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!raw) return 'video';
  const slug = raw
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'video';
}

/**
 * Build the storage key for one (title, source) pair.
 *
 * Examples:
 *   buildResumeKey({title: 'Inception', sourceUrl: 'https://s1/m.m3u8'})
 *     -> 'resume:v2:inception:<fp>'
 *   buildResumeKey({title: 'Inception', sourceUrl: 'https://s2/m.m3u8'})
 *     -> 'resume:v2:inception:<different-fp>'
 */
export function buildResumeKey(params: ResumeKeyParams): string {
  const titlePart = titleSlug(params.title);

  let identity: string;
  const sourceUrl = params.sourceUrl ? normalizeSourceIdentity(params.sourceUrl) : '';
  if (sourceUrl) {
    identity = `url:${sourceUrl}`;
  } else if (params.contentId !== null && params.contentId !== undefined && params.contentId !== '') {
    identity = `cid:${String(params.contentId)}`;
  } else {
    // Last resort: title-only identity. Two unnamed sources with the same
    // title still share a key, but callers always pass the active server URL
    // in practice (PlayerScreen falls back to route `url`).
    identity = `title:${String(params.title ?? '')}`;
  }

  return `${RESUME_PREFIX}${RESUME_KEY_SCHEMA}:${titlePart}:${fingerprint(identity)}`;
}

/** Parse + validate a stored resume blob. Returns null for corrupt/empty data. */
export function parseResumeRecord(raw: string | null | undefined): ResumeRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ResumeRecord>;
    const position = Number(parsed.position);
    const duration = Number(parsed.duration);
    if (!Number.isFinite(position) || position < 0) return null;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    return {
      position,
      duration,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : undefined,
      sourceUrl: typeof parsed.sourceUrl === 'string' ? parsed.sourceUrl : undefined,
      title: typeof parsed.title === 'string' ? parsed.title : undefined,
    };
  } catch {
    return null;
  }
}

/** True when the position is at/beyond the clear threshold (default 95%). */
export function isNearEnd(record: ResumeRecord, threshold: number = RESUME_THRESHOLD): boolean {
  if (record.duration <= 0) return false;
  return record.position / record.duration >= threshold;
}

export type ResumeDecision =
  | { kind: 'resume'; position: number; record: ResumeRecord }
  | { kind: 'discard'; record: ResumeRecord }
  | { kind: 'none' };

/**
 * Pure resume decision used by PlayerScreen on the first load of a source.
 * Encodes the existing rules:
 *   - no/invalid record                 -> nothing
 *   - position <= 5s                    -> nothing (record left untouched)
 *   - ratio >= 0.95                     -> discard (caller deletes the key)
 *   - otherwise                         -> resume at `position`
 */
export function decideResume(
  raw: string | null | undefined,
  options: { threshold?: number; minPosition?: number } = {},
): ResumeDecision {
  const threshold = options.threshold ?? RESUME_THRESHOLD;
  const minPosition = options.minPosition ?? MIN_RESUME_POSITION;
  const record = parseResumeRecord(raw);
  if (!record) return { kind: 'none' };
  if (record.position <= minPosition) return { kind: 'none' };
  if (isNearEnd(record, threshold)) return { kind: 'discard', record };
  return { kind: 'resume', position: record.position, record };
}

/** Serialise a resume record for storage. */
export function serializeResumeRecord(record: ResumeRecord): string {
  return JSON.stringify({
    position: record.position,
    duration: record.duration,
    savedAt: record.savedAt ?? Date.now(),
    ...(record.sourceUrl ? { sourceUrl: record.sourceUrl } : {}),
    ...(record.title ? { title: record.title } : {}),
  });
}
