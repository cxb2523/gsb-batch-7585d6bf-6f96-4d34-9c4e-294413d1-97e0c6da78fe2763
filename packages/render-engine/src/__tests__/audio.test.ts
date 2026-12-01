import { describe, expect, it } from "vitest";
import type {
  AudioContent,
  Clip,
  MediaAsset,
  ProjectDocument,
  Track,
  VideoContent,
} from "@cutaway/types";
import { staticValue } from "@cutaway/types";
import { createClip, createProject, createTrack } from "@cutaway/utils";
import {
  gainEnvelopePoints,
  resolvedClipGainAtFrame,
  resolveAudioTimeline,
  transitionGainMultiplierAt,
} from "../audio";

function audioContent(over: Partial<AudioContent> = {}): AudioContent {
  return {
    kind: "audio",
    mediaId: "a1",
    sourceInFrame: 0,
    speed: 1,
    volume: staticValue(1),
    muted: false,
    fadeInFrames: 0,
    fadeOutFrames: 0,
    ...over,
  };
}

function videoContent(over: Partial<VideoContent> = {}): VideoContent {
  return {
    kind: "video",
    mediaId: "v1",
    sourceInFrame: 0,
    speed: 1,
    volume: staticValue(1),
    muted: false,
    ...over,
  };
}

/** A minimal MediaAsset carrying only the audio-relevant metadata the resolver reads. */
function media(id: string, hasAudio: boolean): MediaAsset {
  return {
    id,
    metadata: { hasAudio },
  } as unknown as MediaAsset;
}

function projectWith(
  tracks: Track[],
  clips: Clip[],
  mediaAssets: MediaAsset[] = [],
): ProjectDocument {
  const base = createProject(); // 30 fps default
  return {
    ...base,
    entities: {
      ...base.entities,
      tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
      clips: Object.fromEntries(clips.map((c) => [c.id, c])),
      media: Object.fromEntries(mediaAssets.map((m) => [m.id, m])),
    },
    trackOrder: tracks.map((t) => t.id),
  };
}

const audioTrack = (over: Partial<Track> = {}): Track => ({
  ...createTrack({ id: "at", kind: "audio", index: 0 }),
  ...over,
});

const videoTrack = (over: Partial<Track> = {}): Track => ({
  ...createTrack({ id: "vt", kind: "video", index: 0 }),
  ...over,
});

describe("resolveAudioTimeline", () => {
  it("places a clip in output time and reads from its source in-point", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 30, // 1s at 30fps
      durationFrames: 60, // 2s
      content: audioContent({ sourceInFrame: 15 }), // 0.5s into the source
    });

    const [resolved] = resolveAudioTimeline(projectWith([track], [clip]), 0, 300);

    expect(resolved).toMatchObject({
      mediaId: "a1",
      startSeconds: 1,
      durationSeconds: 2,
      sourceInSeconds: 0.5,
      gain: 1,
    });
  });

  it("multiplies clip volume by track volume for gain", () => {
    const track = audioTrack({ volume: 0.5 });
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 30,
      content: audioContent({ volume: staticValue(0.6) }),
    });

    expect(resolveAudioTimeline(projectWith([track], [clip]), 0, 300)[0]!.gain).toBeCloseTo(0.3);
  });

  it("clips the head and advances the source when exporting a sub-range", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 120, // 4s
      content: audioContent({ sourceInFrame: 0, speed: 1 }),
    });

    // Export starts at frame 30 (1s) — the first second of the clip is skipped.
    const resolved = resolveAudioTimeline(projectWith([track], [clip]), 30, 90)[0]!;
    expect(resolved.startSeconds).toBe(0); // starts at the export's beginning
    expect(resolved.sourceInSeconds).toBe(1); // 1s already consumed
    expect(resolved.durationSeconds).toBe(2); // frames 30..90 → 2s
  });

  it("advances the source faster than real time when sped up", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 120,
      content: audioContent({ sourceInFrame: 0, speed: 2 }),
    });

    // Skipping 30 output frames at 2× consumes 60 source frames = 2s.
    expect(resolveAudioTimeline(projectWith([track], [clip]), 30, 90)[0]!.sourceInSeconds).toBe(2);
  });

  it("excludes muted clips, muted tracks, and hidden clips", () => {
    const track = audioTrack();
    const base = { trackId: track.id, startFrame: 0, durationFrames: 30 };
    const clips = [
      createClip({ id: "muted-clip", ...base, content: audioContent({ muted: true }) }),
      { ...createClip({ id: "hidden", ...base, content: audioContent() }), hidden: true },
    ];
    expect(resolveAudioTimeline(projectWith([track], clips), 0, 300)).toHaveLength(0);

    const mutedTrack = audioTrack({ muted: true });
    const onMuted = createClip({
      ...base,
      id: "c",
      trackId: mutedTrack.id,
      content: audioContent(),
    });
    expect(resolveAudioTimeline(projectWith([mutedTrack], [onMuted]), 0, 300)).toHaveLength(0);
  });

  it("silences non-soloed tracks when any audio track is soloed", () => {
    const soloed = audioTrack({ id: "solo", index: 0, solo: true });
    const other = audioTrack({ id: "other", index: 1 });
    const base = { startFrame: 0, durationFrames: 30 };
    const clips = [
      createClip({ id: "on-solo", trackId: soloed.id, ...base, content: audioContent() }),
      createClip({ id: "on-other", trackId: other.id, ...base, content: audioContent() }),
    ];

    const resolved = resolveAudioTimeline(projectWith([soloed, other], clips), 0, 300);
    expect(resolved.map((r) => r.clipId)).toEqual(["on-solo"]);
  });

  it("ignores clips entirely outside the export range", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 200,
      durationFrames: 30,
      content: audioContent(),
    });
    expect(resolveAudioTimeline(projectWith([track], [clip]), 0, 100)).toHaveLength(0);
  });

  it("carries fade durations through in seconds", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 60,
      content: audioContent({ fadeInFrames: 15, fadeOutFrames: 30 }),
    });
    const resolved = resolveAudioTimeline(projectWith([track], [clip]), 0, 300)[0]!;
    expect(resolved.fadeInSeconds).toBe(0.5);
    expect(resolved.fadeOutSeconds).toBe(1);
  });
});

describe("resolveAudioTimeline — video clips", () => {
  it("includes a video clip's embedded audio when the media has an audio stream", () => {
    const track = videoTrack();
    const clip = createClip({
      id: "v",
      trackId: track.id,
      startFrame: 30,
      durationFrames: 60,
      content: videoContent({ mediaId: "v1", volume: staticValue(0.8) }),
    });

    const [resolved] = resolveAudioTimeline(
      projectWith([track], [clip], [media("v1", true)]),
      0,
      300,
    );
    expect(resolved).toMatchObject({
      mediaId: "v1",
      startSeconds: 1,
      durationSeconds: 2,
      gain: 0.8,
    });
  });

  it("excludes a silent video (media without an audio stream)", () => {
    const track = videoTrack();
    const clip = createClip({
      id: "v",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    expect(
      resolveAudioTimeline(projectWith([track], [clip], [media("v1", false)]), 0, 300),
    ).toHaveLength(0);
  });

  it("excludes a video clip whose own audio is muted, or whose track is muted", () => {
    const track = videoTrack();
    const mutedClip = createClip({
      id: "v1c",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1", muted: true }),
    });
    expect(
      resolveAudioTimeline(projectWith([track], [mutedClip], [media("v1", true)]), 0, 300),
    ).toHaveLength(0);

    const mutedTrack = videoTrack({ muted: true });
    const clip = createClip({
      id: "v2c",
      trackId: mutedTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    expect(
      resolveAudioTimeline(projectWith([mutedTrack], [clip], [media("v1", true)]), 0, 300),
    ).toHaveLength(0);
  });

  it("silences video-clip audio when an audio track is soloed", () => {
    const vTrack = videoTrack({ id: "vt", index: 0 });
    const aTrack = audioTrack({ id: "at", index: 1, solo: true });
    const vClip = createClip({
      id: "v",
      trackId: vTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    const aClip = createClip({
      id: "a",
      trackId: aTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: audioContent(),
    });

    const resolved = resolveAudioTimeline(
      projectWith([vTrack, aTrack], [vClip, aClip], [media("v1", true)]),
      0,
      300,
    );
    expect(resolved.map((r) => r.clipId)).toEqual(["a"]);
  });

  it("mixes audio-track and video-track audio together when both are audible", () => {
    const vTrack = videoTrack({ id: "vt", index: 0 });
    const aTrack = audioTrack({ id: "at", index: 1 });
    const vClip = createClip({
      id: "v",
      trackId: vTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    const aClip = createClip({
      id: "a",
      trackId: aTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: audioContent(),
    });

    const resolved = resolveAudioTimeline(
      projectWith([vTrack, aTrack], [vClip, aClip], [media("v1", true)]),
      0,
      300,
    );
    expect(resolved.map((r) => r.clipId).sort()).toEqual(["a", "v"]);
  });
});

describe("resolveAudioTimeline — transition overlap gains", () => {
  /** Two adjacent audio clips on one audio track; the incoming owns the transition. */
  function transitionAudioProject(
    transition: Clip["transitionIn"],
    over: { track?: Partial<Track>; outVolume?: number; inVolume?: number; inStart?: number } = {},
    mediaAssets: MediaAsset[] = [],
  ): { project: ProjectDocument; track: Track; out: Clip; incoming: Clip } {
    const track = audioTrack(over.track ?? {});
    const out = createClip({
      id: "a-out",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 100,
      content: audioContent({ mediaId: "ao", volume: staticValue(over.outVolume ?? 1) }),
    });
    const incoming = {
      ...createClip({
        id: "a-in",
        trackId: track.id,
        startFrame: over.inStart ?? 100,
        durationFrames: 100,
        content: audioContent({ mediaId: "ai", volume: staticValue(over.inVolume ?? 1) }),
      }),
      transitionIn: transition,
    } as Clip;
    return {
      project: projectWith([track], [out, incoming], mediaAssets),
      track,
      out,
      incoming,
    };
  }

  const gainsAt = (resolved: ReturnType<typeof resolveAudioTimeline>, frame: number) => {
    const byId = Object.fromEntries(resolved.map((r) => [r.clipId, r]));
    return {
      out: resolvedClipGainAtFrame(byId["a-out"]!, frame, 0, 30),
      incoming: resolvedClipGainAtFrame(byId["a-in"]!, frame, 0, 30),
      byId,
    };
  };

  it("attaches the shared crossfade envelope and extends the outgoing placement through the tail", () => {
    const { project } = transitionAudioProject({ kind: "crossfade", durationFrames: 20 });
    const resolved = resolveAudioTimeline(project, 0, 300);
    const byId = Object.fromEntries(resolved.map((r) => [r.clipId, r]));
    const out = byId["a-out"]!;
    const incoming = byId["a-in"]!;

    expect(out.transitionEnvelopes).toHaveLength(1);
    expect(out.transitionEnvelopes[0]).toMatchObject({
      kind: "crossfade",
      side: "outgoing",
      cutFrame: 100,
      durationFrames: 20,
      startSeconds: 100 / 30,
      durationSeconds: 20 / 30,
    });
    expect(incoming.transitionEnvelopes[0]).toMatchObject({
      kind: "crossfade",
      side: "incoming",
      cutFrame: 100,
      durationFrames: 20,
      startSeconds: 100 / 30,
      durationSeconds: 20 / 30,
    });

    // The outgoing placement now spans its 20-frame fade tail: 120 frames = 4s.
    expect(out.startSeconds).toBe(0);
    expect(out.durationSeconds).toBeCloseTo(120 / 30);
    expect(out.sourceInSeconds).toBe(0);
    // The incoming placement keeps its own 100-frame body.
    expect(incoming.startSeconds).toBeCloseTo(100 / 30);
    expect(incoming.durationSeconds).toBeCloseTo(100 / 30);

    // Base gains are still clip volume × track volume, untouched by the curve.
    expect(out.gain).toBe(1);
    expect(incoming.gain).toBe(1);
  });

  it("runs the two gains along the picture crossfade curve at window start/mid/end", () => {
    const { project } = transitionAudioProject({ kind: "crossfade", durationFrames: 20 });
    const resolved = resolveAudioTimeline(project, 0, 300);

    // Window start (frame 100, t = 0): outgoing full, incoming silent.
    expect(gainsAt(resolved, 100).out).toBeCloseTo(1);
    expect(gainsAt(resolved, 100).incoming).toBeCloseTo(0);
    // Quarter / halfway points follow 1-t and t.
    expect(gainsAt(resolved, 105).out).toBeCloseTo(0.75);
    expect(gainsAt(resolved, 105).incoming).toBeCloseTo(0.25);
    expect(gainsAt(resolved, 110).out).toBeCloseTo(0.5);
    expect(gainsAt(resolved, 110).incoming).toBeCloseTo(0.5);
    expect(gainsAt(resolved, 115).out).toBeCloseTo(0.25);
    expect(gainsAt(resolved, 115).incoming).toBeCloseTo(0.75);
    // Window end (frame 120, t = 1): outgoing gone, incoming full — continuous.
    expect(gainsAt(resolved, 120).out).toBeCloseTo(0);
    expect(gainsAt(resolved, 120).incoming).toBeCloseTo(1);
  });

  it("runs the dip curve through black on both sides", () => {
    const { project } = transitionAudioProject({ kind: "dip", durationFrames: 20 });
    const resolved = resolveAudioTimeline(project, 0, 300);

    expect(gainsAt(resolved, 100).out).toBeCloseTo(1);
    expect(gainsAt(resolved, 100).incoming).toBeCloseTo(0);
    // First half: outgoing collapses to black; incoming stays at zero.
    expect(gainsAt(resolved, 105).out).toBeCloseTo(0.5);
    expect(gainsAt(resolved, 105).incoming).toBeCloseTo(0);
    expect(gainsAt(resolved, 110).out).toBeCloseTo(0);
    expect(gainsAt(resolved, 110).incoming).toBeCloseTo(0);
    // Second half: outgoing stays silent; incoming rises from black.
    expect(gainsAt(resolved, 115).out).toBeCloseTo(0);
    expect(gainsAt(resolved, 115).incoming).toBeCloseTo(0.5);
    expect(gainsAt(resolved, 120).out).toBeCloseTo(0);
    expect(gainsAt(resolved, 120).incoming).toBeCloseTo(1);
  });

  it("keeps gains flat outside the overlap and leaves unrelated clips untouched", () => {
    const track = audioTrack();
    const pair = transitionAudioProject({ kind: "crossfade", durationFrames: 20 });
    const far = createClip({
      id: "far",
      trackId: track.id,
      startFrame: 500,
      durationFrames: 30,
      content: audioContent({ mediaId: "af", volume: staticValue(0.8) }),
    });
    const project = projectWith([track], [pair.out, pair.incoming, far]);

    const resolved = resolveAudioTimeline(project, 0, 600);
    const byId = Object.fromEntries(resolved.map((r) => [r.clipId, r]));

    // Far from the cut: base gain exactly clip volume × track volume, no envelope.
    expect(byId["far"]!.gain).toBeCloseTo(0.8);
    expect(byId["far"]!.transitionEnvelopes).toEqual([]);
    expect(resolvedClipGainAtFrame(byId["far"]!, 510, 0, 30)).toBeCloseTo(0.8);
    expect(transitionGainMultiplierAt(byId["far"]!, 510 / 30)).toBe(1);

    // The transition clips are flat away from the window too.
    expect(resolvedClipGainAtFrame(byId["a-out"]!, 50, 0, 30)).toBeCloseTo(1);
    expect(resolvedClipGainAtFrame(byId["a-in"]!, 199, 0, 30)).toBeCloseTo(1);
    expect(transitionGainMultiplierAt(byId["a-out"]!, 0)).toBeCloseTo(1);
  });

  it("scales the transition curve by clip volume and track volume", () => {
    const { project } = transitionAudioProject(
      { kind: "crossfade", durationFrames: 20 },
      { track: { volume: 0.5 }, outVolume: 0.6, inVolume: 0.6 },
    );
    const resolved = resolveAudioTimeline(project, 0, 300);
    const { out, incoming } = gainsAt(resolved, 110);
    // base = 0.6 clip × 0.5 track = 0.3; half curve → 0.15.
    expect(resolved.find((r) => r.clipId === "a-out")!.gain).toBeCloseTo(0.3);
    expect(out).toBeCloseTo(0.15);
    expect(incoming).toBeCloseTo(0.15);
    expect(gainsAt(resolved, 120).incoming).toBeCloseTo(0.3);
  });

  it("creates no transition gain when the clips have a gap", () => {
    const { project } = transitionAudioProject(
      { kind: "crossfade", durationFrames: 20 },
      { inStart: 120 }, // outgoing ends at 100, incoming starts at 120
    );
    const resolved = resolveAudioTimeline(project, 0, 300);
    const byId = Object.fromEntries(resolved.map((r) => [r.clipId, r]));

    expect(byId["a-out"]!.transitionEnvelopes).toEqual([]);
    expect(byId["a-in"]!.transitionEnvelopes).toEqual([]);
    // No tail extension: the outgoing placement keeps its 100-frame body.
    expect(byId["a-out"]!.durationSeconds).toBeCloseTo(100 / 30);
    expect(resolvedClipGainAtFrame(byId["a-out"]!, 105, 0, 30)).toBeCloseTo(1);
    expect(resolvedClipGainAtFrame(byId["a-in"]!, 125, 0, 30)).toBeCloseTo(1);
  });

  it("applies the same transition rule to a video clip's embedded audio", () => {
    const track = videoTrack();
    const out = createClip({
      id: "v-out",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 100,
      content: videoContent({ mediaId: "v1" }),
    });
    const incoming = {
      ...createClip({
        id: "v-in",
        trackId: track.id,
        startFrame: 100,
        durationFrames: 100,
        content: videoContent({ mediaId: "v2" }),
      }),
      transitionIn: { kind: "crossfade" as const, durationFrames: 20 },
    } as Clip;

    const resolved = resolveAudioTimeline(
      projectWith([track], [out, incoming], [media("v1", true), media("v2", true)]),
      0,
      300,
    );
    const byId = Object.fromEntries(resolved.map((r) => [r.clipId, r]));
    expect(Object.keys(byId).sort()).toEqual(["v-in", "v-out"]);
    expect(byId["v-out"]!.transitionEnvelopes[0]?.side).toBe("outgoing");
    expect(byId["v-in"]!.transitionEnvelopes[0]?.side).toBe("incoming");
    expect(byId["v-out"]!.durationSeconds).toBeCloseTo(120 / 30);
    expect(resolvedClipGainAtFrame(byId["v-out"]!, 110, 0, 30)).toBeCloseTo(0.5);
    expect(resolvedClipGainAtFrame(byId["v-in"]!, 110, 0, 30)).toBeCloseTo(0.5);
  });

  it("produces scheduler-ready automation knots matching the curve", () => {
    const { project } = transitionAudioProject({ kind: "crossfade", durationFrames: 20 });
    const resolved = resolveAudioTimeline(project, 0, 300);
    const byId = Object.fromEntries(resolved.map((r) => [r.clipId, r]));

    const inPoints = gainEnvelopePoints(byId["a-in"]!);
    expect(inPoints[0]).toMatchObject({ offsetSeconds: 0, gain: 0 });
    const rampTop = inPoints.find((p) => Math.abs(p.offsetSeconds - 20 / 30) < 1e-9)!;
    expect(rampTop.gain).toBeCloseTo(1);
    expect(inPoints[inPoints.length - 1]!.offsetSeconds).toBeCloseTo(100 / 30);
    expect(inPoints[inPoints.length - 1]!.gain).toBeCloseTo(1);

    const outPoints = gainEnvelopePoints(byId["a-out"]!);
    expect(outPoints[0]).toMatchObject({ offsetSeconds: 0, gain: 1 });
    const windowStart = outPoints.find((p) => Math.abs(p.offsetSeconds - 100 / 30) < 1e-9)!;
    expect(windowStart.gain).toBeCloseTo(1);
    const outEnd = outPoints[outPoints.length - 1]!;
    expect(outEnd.offsetSeconds).toBeCloseTo(120 / 30);
    expect(outEnd.gain).toBeCloseTo(0);
  });

  it("includes the dip midpoint knot in the automation envelope", () => {
    const { project } = transitionAudioProject({ kind: "dip", durationFrames: 20 });
    const resolved = resolveAudioTimeline(project, 0, 300);
    const incoming = resolved.find((r) => r.clipId === "a-in")!;
    const points = gainEnvelopePoints(incoming);
    // Incoming window starts at the clip start; the dip midpoint is 10 frames in.
    const midKnot = points.find((p) => Math.abs(p.offsetSeconds - 10 / 30) < 1e-9)!;
    expect(midKnot.gain).toBeCloseTo(0);
    const endKnot = points.find((p) => Math.abs(p.offsetSeconds - 20 / 30) < 1e-9)!;
    expect(endKnot.gain).toBeCloseTo(1);
  });
});
