/**
 * The single time rule for a transition overlap.
 *
 * A transition is owned by the *incoming* clip (`Clip.transitionIn`) and only
 * becomes a two-sided overlap when the previous clip on the same track ends
 * exactly where the incoming one starts (`outgoing.end === incoming.start`,
 * the half-open "exact cut" convention). The overlap window is then
 * `[cutFrame, cutFrame + durationFrames)` on the shared timeline.
 *
 * Picture (`transitionOpacity` in `scene.ts`), captions (`resolveCaptions`)
 * and audio (`resolveAudioTimeline`) all derive their overlap behaviour from
 * the descriptors and curves here — nobody re-derives the adjacency test or
 * the fade shape, so a gap can never produce an overlap on one track while
 * another link still fades.
 *
 * The curves are the picture's curves, frame-for-frame:
 * - `crossfade`: linear mutual dissolve — outgoing `1 - t`, incoming `t`.
 * - `dip`: both sides route through black — the outgoing reaches 0 at the
 *   window midpoint (`max(0, 1 - 2t)`) and the incoming leaves black over the
 *   second half (`max(0, 2t - 1)`).
 *
 * Pure and DOM-free.
 */

import type {
  Clip,
  Frame,
  FrameDuration,
  Id,
  ProjectDocument,
  TransitionKind,
} from "@cutaway/types";

/** Which side of an overlap a clip plays. */
export type TransitionSide = "outgoing" | "incoming";

/**
 * One valid transition overlap window between two adjacent clips on a track.
 *
 * `cutFrame` is the shared cut: the outgoing clip's exclusive end and the
 * incoming clip's start. The window spans the incoming transition's duration
 * from that cut.
 */
export interface TransitionOverlap {
  readonly trackId: Id;
  /** The earlier clip, whose rendered tail extends past its own end. */
  readonly outgoingClip: Clip;
  /** The later clip that owns `transitionIn`. */
  readonly incomingClip: Clip;
  /** Timeline frame of the cut (`outgoing.end === incoming.start`). */
  readonly cutFrame: Frame;
  /** Overlap length in frames (the incoming transition's duration). */
  readonly durationFrames: FrameDuration;
  /** The transition shape driving every link. */
  readonly kind: TransitionKind;
}

/**
 * The normalized curve factor for one side at progress `t` in `[0, 1]`.
 *
 * This is the exact arithmetic `transitionOpacity` uses per frame, extracted
 * so captions/audio apply the identical shape. Endpoints are included here
 * (`t = 0` / `t = 1`) so envelope evaluation at the window boundaries is
 * continuous; the per-frame helpers below keep the half-open visibility
 * convention.
 */
export function transitionCurveFactor(
  kind: TransitionKind,
  side: TransitionSide,
  t: number,
): number {
  const clamped = Math.min(1, Math.max(0, t));
  if (kind === "dip") {
    return side === "outgoing" ? Math.max(0, 1 - clamped * 2) : Math.max(0, clamped * 2 - 1);
  }
  // crossfade: linear mutual fade.
  return side === "outgoing" ? 1 - clamped : clamped;
}

/**
 * Builds the overlap descriptor for an adjacent pair when the incoming clip
 * carries a positive-duration transition and the cut is exact. Returns `null`
 * for a gap (or a missing/zero-duration transition) — the only condition under
 * which the two sides do not overlap.
 */
export function overlapBetween(outgoing: Clip, incoming: Clip): TransitionOverlap | null {
  const transition = incoming.transitionIn;
  if (!transition || transition.durationFrames <= 0) return null;

  const cutFrame = outgoing.startFrame + outgoing.durationFrames;
  // The one adjacency rule: only an exact cut creates the shared window.
  if (incoming.startFrame !== cutFrame) return null;

  return {
    trackId: incoming.trackId,
    outgoingClip: outgoing,
    incomingClip: incoming,
    cutFrame,
    durationFrames: transition.durationFrames,
    kind: transition.kind,
  };
}

/**
 * Enumerates every valid transition overlap in the project, in deterministic
 * track/start order. Each adjacent sorted pair on a track is tested once via
 * {@link overlapBetween}; clips on different tracks never form an overlap.
 */
export function resolveTransitionOverlaps(project: ProjectDocument): TransitionOverlap[] {
  const overlaps: TransitionOverlap[] = [];

  for (const trackId of project.trackOrder) {
    const track = project.entities.tracks[trackId];
    if (!track) continue;

    const trackClips = Object.values(project.entities.clips)
      .filter((clip) => clip.trackId === trackId)
      .sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id));

    for (let i = 0; i + 1 < trackClips.length; i += 1) {
      const overlap = overlapBetween(trackClips[i]!, trackClips[i + 1]!);
      if (overlap) overlaps.push(overlap);
    }
  }

  return overlaps;
}

/**
 * The overlap window containing `frame` under the half-open convention
 * `[cutFrame, cutFrame + durationFrames)`, or `null` outside every window.
 * When windows nest (an unusually long transition), the first enumerated
 * window wins.
 */
export function transitionOverlapAt(
  overlaps: readonly TransitionOverlap[],
  frame: Frame,
): TransitionOverlap | null {
  for (const overlap of overlaps) {
    if (frame >= overlap.cutFrame && frame < overlap.cutFrame + overlap.durationFrames) {
      return overlap;
    }
  }
  return null;
}

/**
 * The overlap a clip participates in, plus which side it is, or `null`.
 * A clip can be the incoming side of one cut and the outgoing side of the
 * next; the first match in enumeration order is returned. Callers that need
 * both (audio placements) should use {@link overlapsForClip}.
 */
export function overlapForClip(
  overlaps: readonly TransitionOverlap[],
  clipId: Id,
): { overlap: TransitionOverlap; side: TransitionSide } | null {
  for (const overlap of overlaps) {
    if (overlap.incomingClip.id === clipId) return { overlap, side: "incoming" };
    if (overlap.outgoingClip.id === clipId) return { overlap, side: "outgoing" };
  }
  return null;
}

/** Every overlap a clip participates in, in enumeration order, with its side. */
export function overlapsForClip(
  overlaps: readonly TransitionOverlap[],
  clipId: Id,
): Array<{ overlap: TransitionOverlap; side: TransitionSide }> {
  const matches: Array<{ overlap: TransitionOverlap; side: TransitionSide }> = [];
  for (const overlap of overlaps) {
    if (overlap.incomingClip.id === clipId) matches.push({ overlap, side: "incoming" });
    else if (overlap.outgoingClip.id === clipId) matches.push({ overlap, side: "outgoing" });
  }
  return matches;
}

/**
 * The picture-consistent opacity/gain factor for `side` at `frame` within the
 * overlap's half-open window, or `null` when the frame is outside the window.
 * This is the shared arithmetic behind `transitionOpacity`'s tail/head
 * branches.
 */
export function transitionFactorAtFrame(
  overlap: TransitionOverlap,
  side: TransitionSide,
  frame: Frame,
): number | null {
  const end = overlap.cutFrame + overlap.durationFrames;
  if (frame < overlap.cutFrame || frame >= end) return null;
  const t = (frame - overlap.cutFrame) / overlap.durationFrames;
  return transitionCurveFactor(overlap.kind, side, t);
}

/**
 * The curve multiplier for `side` at a timeline time given in *seconds* on
 * the same coordinate as the cut (e.g. project seconds, or export-relative
 * seconds with the cut shifted accordingly). Progress is clamped to
 * `[0, 1]` so evaluation exactly at or beyond the window end yields the
 * endpoint value (`0` outgoing / `1` incoming) — the continuity the mixer and
 * tests rely on at the window boundary.
 */
export function transitionFactorAtSeconds(
  overlap: TransitionOverlap,
  side: TransitionSide,
  atSeconds: number,
  frameRate: number,
  /**
   * Output-relative offset of the project's frame 0, in seconds. When the
   * resolver exports a sub-range `[startFrame, endFrame)`, pass
   * `startFrame / frameRate` so `atSeconds` is interpreted in output time.
   */
  exportStartSeconds = 0,
): number {
  const cutOutputSeconds = overlap.cutFrame / frameRate - exportStartSeconds;
  const durationSeconds = overlap.durationFrames / frameRate;
  const t = durationSeconds > 0 ? (atSeconds - cutOutputSeconds) / durationSeconds : 0;
  return transitionCurveFactor(overlap.kind, side, t);
}
