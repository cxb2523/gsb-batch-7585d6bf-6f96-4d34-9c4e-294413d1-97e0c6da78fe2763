/**
 * Resolving the project's audio into a flat, mixable timeline.
 *
 * The realtime preview plays audio a frame at a time; export needs the whole
 * thing laid out at once to render offline. This module turns every audible clip
 * — audio-track clips *and* video clips that carry an audio stream — into
 * placements: where each starts in the output, where it reads from its source,
 * how long, how loud. It is the single source of truth for audibility, consumed
 * by both the export mixer and the preview's scheduler, so what you hear while
 * editing is exactly what lands in the file. Pure and DOM-free; the actual Web
 * Audio mixing lives in the adapters.
 */

import type {
  Animatable,
  Clip,
  Frame,
  ProjectDocument,
  TransitionKind,
  Unit,
} from "@cutaway/types";
import { evaluate } from "@cutaway/animation-engine";
import {
  overlapsForClip,
  resolveTransitionOverlaps,
  transitionCurveFactor,
  type TransitionSide,
} from "./transition";

/** The audio-bearing fields shared by audio clips and video clips. */
interface ClipAudio {
  mediaId: string;
  sourceInFrame: number;
  speed: number;
  volume: Animatable<Unit>;
  muted: boolean;
  fadeInFrames: number;
  fadeOutFrames: number;
}

/** The audio source of a clip, or null for clips that carry no audio. */
function clipAudioOf(clip: Clip): ClipAudio | null {
  if (clip.content.kind === "audio") {
    const c = clip.content;
    return {
      mediaId: c.mediaId,
      sourceInFrame: c.sourceInFrame,
      speed: c.speed,
      volume: c.volume,
      muted: c.muted,
      fadeInFrames: c.fadeInFrames,
      fadeOutFrames: c.fadeOutFrames,
    };
  }
  if (clip.content.kind === "video") {
    const c = clip.content;
    // A video clip's embedded audio has no fade controls of its own yet.
    return {
      mediaId: c.mediaId,
      sourceInFrame: c.sourceInFrame,
      speed: c.speed,
      volume: c.volume,
      muted: c.muted,
      fadeInFrames: 0,
      fadeOutFrames: 0,
    };
  }
  return null;
}

/**
 * The transition overlap this placement crosses, as gain automation data.
 *
 * Times are in the same output-relative seconds as {@link ResolvedAudioClip.startSeconds}
 * (seconds from the export range's first frame). The gain multiplier over
 * `[startSeconds, startSeconds + durationSeconds)` is the shared picture curve
 * (`transitionCurveFactor`), so audio and picture fade together. Empty when the
 * clip is not one side of an exact-cut transition.
 */
export interface ResolvedAudioTransitionEnvelope {
  kind: TransitionKind;
  /** Whether this clip is the fading-out tail or the fading-in head. */
  side: TransitionSide;
  /** The cut frame in project timeline coordinates. */
  cutFrame: Frame;
  /** The overlap length in frames. */
  durationFrames: Frame;
  /** Window start in output seconds. */
  startSeconds: number;
  /** Window length in output seconds. */
  durationSeconds: number;
}

/** One audio clip placed on the output timeline, ready to schedule for mixing. */
export interface ResolvedAudioClip {
  clipId: string;
  mediaId: string;
  /** Start time in the *output* (seconds from the export's first frame, ≥ 0). */
  startSeconds: number;
  /** Offset into the source media to begin reading, in seconds. */
  sourceInSeconds: number;
  /** Output duration in seconds (already clipped to the export range). */
  durationSeconds: number;
  /** Playback rate; 2 = double speed. */
  speed: number;
  /** Linear gain — clip volume × track volume, evaluated at the clip's start. */
  gain: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /**
   * Transition gain envelopes for the overlap windows this clip participates
   * in, driven by the same shared rule as the picture. The base `gain` is
   * unchanged; these multiply it during the window and are identity outside
   * it. Usually zero or one entry; a clip can be the incoming side of one cut
   * and the outgoing side of the next.
   */
  transitionEnvelopes: ResolvedAudioTransitionEnvelope[];
}

/**
 * Resolves all audible audio clips overlapping `[startFrame, endFrame)` into
 * output-relative placements. Frames outside the range are clipped, and a clip
 * that starts before the range has its source in-point advanced accordingly, so
 * exporting a sub-range stays sample-accurate.
 */
export function resolveAudioTimeline(
  project: ProjectDocument,
  startFrame: Frame,
  endFrame: Frame,
): ResolvedAudioClip[] {
  const { entities, settings } = project;
  const fps = settings.frameRate;

  const hasSoloedAudio = Object.values(entities.tracks).some(
    (track) => track.kind === "audio" && track.solo,
  );

  // The transition overlap rule is resolved once from the project and shared
  // with the picture and caption paths (see ./transition). Audio must not
  // re-derive adjacency or curve shape.
  const overlaps = resolveTransitionOverlaps(project);

  const resolved: ResolvedAudioClip[] = [];

  for (const clip of Object.values(entities.clips)) {
    const audio = clipAudioOf(clip);
    if (!audio) continue;
    if (clip.hidden || audio.muted) continue;

    const track = entities.tracks[clip.trackId];
    if (!track) continue;

    if (clip.content.kind === "audio") {
      // Audio tracks honour solo/mute among themselves.
      if (hasSoloedAudio ? !track.solo : track.muted) continue;
    } else {
      // A video clip lends its embedded audio only when the media actually has
      // an audio stream, its track is not muted, and no audio track is soloed
      // (a solo means "isolate that audio").
      if (hasSoloedAudio || track.muted) continue;
      if (!entities.media[audio.mediaId]?.metadata.hasAudio) continue;
    }

    const clipStart = clip.startFrame;
    const clipEnd = clip.startFrame + clip.durationFrames;

    // Attach the shared transition envelopes for every overlap this clip is a
    // side of, and let the outgoing placement span its fade-out tail exactly
    // as the picture does (the tail reads past the clip's nominal end).
    const transitionEnvelopes: ResolvedAudioTransitionEnvelope[] = [];
    let placementEnd = clipEnd;
    for (const match of overlapsForClip(overlaps, clip.id)) {
      const { overlap, side } = match;
      transitionEnvelopes.push({
        kind: overlap.kind,
        side,
        cutFrame: overlap.cutFrame,
        durationFrames: overlap.durationFrames,
        startSeconds: (overlap.cutFrame - startFrame) / fps,
        durationSeconds: overlap.durationFrames / fps,
      });
      if (side === "outgoing") {
        placementEnd = Math.max(placementEnd, overlap.cutFrame + overlap.durationFrames);
      }
    }

    // Intersect the clip (plus any transition tail) with the export range.
    const from = Math.max(clipStart, startFrame);
    const to = Math.min(placementEnd, endFrame);
    if (to <= from) continue;

    // Frames of the clip skipped because the export starts mid-clip; the source
    // must advance by that much (scaled by speed, as it consumes source faster).
    const headFrames = from - clipStart;
    const sourceInSeconds = (audio.sourceInFrame + headFrames * audio.speed) / fps;

    resolved.push({
      clipId: clip.id,
      mediaId: audio.mediaId,
      startSeconds: (from - startFrame) / fps,
      sourceInSeconds,
      durationSeconds: (to - from) / fps,
      speed: audio.speed,
      gain: evaluate(audio.volume, from) * track.volume,
      fadeInSeconds: audio.fadeInFrames / fps,
      fadeOutSeconds: audio.fadeOutFrames / fps,
      transitionEnvelopes,
    });
  }

  // Deterministic order (by start, then id) so a mix is reproducible.
  resolved.sort((a, b) => a.startSeconds - b.startSeconds || a.clipId.localeCompare(b.clipId));
  return resolved;
}

/**
 * The transition gain multiplier of a resolved placement at an output time in
 * seconds (the coordinate of {@link ResolvedAudioClip.startSeconds}).
 *
 * Each envelope applies the picture's curve for its side; progress is clamped
 * so evaluation at or beyond a window endpoint yields the endpoint factor
 * (outgoing 0 / incoming 1 for crossfade, with the dip plateaus likewise).
 * Outside every window the multiplier is exactly 1 — the base gain is untouched.
 */
export function transitionGainMultiplierAt(clip: ResolvedAudioClip, atSeconds: number): number {
  let multiplier = 1;
  for (const envelope of clip.transitionEnvelopes) {
    const t =
      envelope.durationSeconds > 0
        ? (atSeconds - envelope.startSeconds) / envelope.durationSeconds
        : 0;
    multiplier *= transitionCurveFactor(envelope.kind, envelope.side, t);
  }
  return multiplier;
}

/**
 * Effective linear gain of a resolved placement at an output time in seconds:
 * the unchanged base gain (clip volume × track volume) times the shared
 * transition curve. Clip-level fade in/out automation is applied separately
 * by the adapters and is not part of this value.
 */
export function resolvedClipGainAt(clip: ResolvedAudioClip, atSeconds: number): number {
  return clip.gain * transitionGainMultiplierAt(clip, atSeconds);
}

/**
 * Frame-coordinate convenience for {@link resolvedClipGainAt}: `frame` is a
 * project timeline frame and `startFrame` is the export range start passed to
 * {@link resolveAudioTimeline} (so output seconds are `(frame - startFrame) /
 * frameRate`).
 */
export function resolvedClipGainAtFrame(
  clip: ResolvedAudioClip,
  frame: Frame,
  startFrame: Frame,
  frameRate: number,
): number {
  return resolvedClipGainAt(clip, (frame - startFrame) / frameRate);
}

/** One knot of a gain automation envelope, in seconds relative to clip start. */
export interface GainEnvelopePoint {
  offsetSeconds: number;
  /** Absolute linear gain at this knot (base level × all active envelopes). */
  gain: number;
}

/**
 * Builds the complete piecewise-linear gain automation for a placement, in
 * seconds relative to its start, merging the clip's own fade in/out with the
 * transition curves. The returned knots include every slope change of every
 * component plus both placement endpoints, so a backend can schedule them with
 * `setValueAtTime`/`linearRampToValueAtTime` and reproduce the resolver's
 * levels exactly. With no transition envelopes this is equivalent to the
 * legacy fade scheduling.
 */
export function gainEnvelopePoints(clip: ResolvedAudioClip): GainEnvelopePoint[] {
  const duration = Math.max(0, clip.durationSeconds);
  const base = clip.gain;

  const fadeIn = Math.min(clip.fadeInSeconds, duration);
  const fadeOutStartOffset = Math.max(0, duration - clip.fadeOutSeconds);

  const breaks = new Set<number>([0, duration]);
  if (fadeIn > 0) breaks.add(fadeIn);
  if (clip.fadeOutSeconds > 0) breaks.add(fadeOutStartOffset);
  for (const envelope of clip.transitionEnvelopes) {
    const windowStartOffset = envelope.startSeconds - clip.startSeconds;
    const windowEndOffset = windowStartOffset + envelope.durationSeconds;
    if (windowStartOffset >= 0 && windowStartOffset <= duration) breaks.add(windowStartOffset);
    if (windowEndOffset >= 0 && windowEndOffset <= duration) breaks.add(windowEndOffset);
    // The dip curve changes slope at its midpoint (through black).
    if (envelope.kind === "dip" && envelope.durationSeconds > 0) {
      const midOffset = windowStartOffset + envelope.durationSeconds / 2;
      if (midOffset >= 0 && midOffset <= duration) breaks.add(midOffset);
    }
  }

  const sortedOffsets = [...breaks].sort((a, b) => a - b);
  return sortedOffsets.map((offsetSeconds) => {
    const atOutputSeconds = clip.startSeconds + offsetSeconds;
    let multiplier = 1;

    if (fadeIn > 0) {
      multiplier *= Math.min(1, Math.max(0, offsetSeconds / fadeIn));
    }
    if (clip.fadeOutSeconds > 0) {
      const fadeSpan = duration - fadeOutStartOffset;
      const fadeFactor =
        offsetSeconds <= fadeOutStartOffset
          ? 1
          : fadeSpan > 0
            ? Math.min(1, Math.max(0, (duration - offsetSeconds) / fadeSpan))
            : 0;
      multiplier *= fadeFactor;
    }

    multiplier *= transitionGainMultiplierAt(clip, atOutputSeconds);
    return { offsetSeconds, gain: base * multiplier };
  });
}
