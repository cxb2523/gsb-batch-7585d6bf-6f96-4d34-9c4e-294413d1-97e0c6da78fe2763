import { describe, expect, it } from "vitest";
import type { Clip, ProjectDocument, Track } from "@cutaway/types";
import { staticValue } from "@cutaway/types";
import { createClip, createProject, createTrack } from "@cutaway/utils";
import { transitionOpacity } from "../scene";
import {
  overlapBetween,
  resolveTransitionOverlaps,
  transitionCurveFactor,
  transitionFactorAtFrame,
  transitionOverlapAt,
  overlapsForClip,
} from "../transition";

function videoContent(mediaId = "m1") {
  return {
    kind: "video" as const,
    mediaId,
    sourceInFrame: 0,
    speed: 1,
    volume: staticValue(1),
    muted: false,
  };
}

function projectWith(tracks: Track[], clips: Clip[]): ProjectDocument {
  const base = createProject();
  return {
    ...base,
    entities: {
      ...base.entities,
      tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
      clips: Object.fromEntries(clips.map((c) => [c.id, c])),
    },
    trackOrder: tracks.map((t) => t.id),
  };
}

function clip(
  id: string,
  startFrame: number,
  durationFrames: number,
  transitionIn: Clip["transitionIn"] = null,
  trackId = "t",
): Clip {
  return {
    ...createClip({ id, trackId, startFrame, durationFrames, content: videoContent(id) }),
    transitionIn,
  };
}

const cross = (durationFrames: number) => ({ kind: "crossfade" as const, durationFrames });
const dip = (durationFrames: number) => ({ kind: "dip" as const, durationFrames });

describe("transition shared rule — overlap enumeration", () => {
  const track = createTrack({ id: "t", kind: "video", index: 0 });

  it("enumerates an exact-cut pair driven by the incoming transitionIn", () => {
    const out = clip("out", 0, 100); // ends at 100
    const incoming = clip("in", 100, 100, cross(20));
    const overlaps = resolveTransitionOverlaps(projectWith([track], [out, incoming]));

    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toMatchObject({
      trackId: "t",
      cutFrame: 100,
      durationFrames: 20,
      kind: "crossfade",
    });
    expect(overlaps[0]!.outgoingClip.id).toBe("out");
    expect(overlaps[0]!.incomingClip.id).toBe("in");
  });

  it("does not create an overlap when there is a gap between clips", () => {
    const out = clip("out", 0, 100); // ends at 100
    const incoming = clip("in", 120, 100, cross(20)); // starts at 120
    expect(overlapBetween(out, incoming)).toBeNull();
    expect(resolveTransitionOverlaps(projectWith([track], [out, incoming]))).toEqual([]);
  });

  it("does not create an overlap without a transition or with zero duration", () => {
    const out = clip("out", 0, 100);
    const noTransition = clip("in", 100, 100);
    const zeroDuration = clip("in2", 100, 100, cross(0));
    expect(overlapBetween(out, noTransition)).toBeNull();
    expect(overlapBetween(out, zeroDuration)).toBeNull();
    expect(
      resolveTransitionOverlaps(projectWith([track], [out, noTransition, zeroDuration])),
    ).toEqual([]);
  });

  it("only pairs clips on the same track", () => {
    const t1 = createTrack({ id: "t1", kind: "video", index: 0 });
    const t2 = createTrack({ id: "t2", kind: "video", index: 1 });
    const out = clip("out", 0, 100, null, "t1");
    const incoming = clip("in", 100, 100, cross(20), "t2");
    const project = projectWith([t1, t2], [out, incoming]);
    expect(resolveTransitionOverlaps(project)).toEqual([]);
  });

  it("finds a chained clip as incoming of one cut and outgoing of the next", () => {
    const a = clip("a", 0, 100);
    const b = clip("b", 100, 100, cross(10)); // transition a→b
    const c = clip("c", 200, 100, dip(20)); // transition b→c
    const overlaps = resolveTransitionOverlaps(projectWith([track], [a, b, c]));

    expect(overlaps.map((o) => [o.outgoingClip.id, o.incomingClip.id])).toEqual([
      ["a", "b"],
      ["b", "c"],
    ]);
    expect(overlapsForClip(overlaps, "b").map((m) => m.side)).toEqual(["incoming", "outgoing"]);
    expect(overlapsForClip(overlaps, "a").map((m) => m.side)).toEqual(["outgoing"]);
    expect(overlapsForClip(overlaps, "c").map((m) => m.side)).toEqual(["incoming"]);
  });
});

describe("transition shared rule — curves match the picture resolver", () => {
  it("crossfade factors are the linear mutual dissolve", () => {
    expect(transitionCurveFactor("crossfade", "outgoing", 0)).toBe(1);
    expect(transitionCurveFactor("crossfade", "outgoing", 0.5)).toBeCloseTo(0.5);
    expect(transitionCurveFactor("crossfade", "outgoing", 1)).toBe(0);
    expect(transitionCurveFactor("crossfade", "incoming", 0)).toBe(0);
    expect(transitionCurveFactor("crossfade", "incoming", 0.5)).toBeCloseTo(0.5);
    expect(transitionCurveFactor("crossfade", "incoming", 1)).toBe(1);
  });

  it("dip routes both sides through black at the midpoint", () => {
    expect(transitionCurveFactor("dip", "outgoing", 0)).toBe(1);
    expect(transitionCurveFactor("dip", "outgoing", 0.25)).toBeCloseTo(0.5);
    expect(transitionCurveFactor("dip", "outgoing", 0.5)).toBe(0);
    expect(transitionCurveFactor("dip", "outgoing", 1)).toBe(0);
    expect(transitionCurveFactor("dip", "incoming", 0)).toBe(0);
    expect(transitionCurveFactor("dip", "incoming", 0.25)).toBe(0);
    expect(transitionCurveFactor("dip", "incoming", 0.5)).toBe(0);
    expect(transitionCurveFactor("dip", "incoming", 0.75)).toBeCloseTo(0.5);
    expect(transitionCurveFactor("dip", "incoming", 1)).toBe(1);
  });

  it("transitionFactorAtFrame agrees with transitionOpacity on every window frame", () => {
    for (const kind of ["crossfade", "dip"] as const) {
      const out = clip("out", 0, 100);
      const incoming = clip("in", 100, 100, kind === "crossfade" ? cross(20) : dip(20));
      const overlap = overlapBetween(out, incoming)!;

      for (let frame = 100; frame < 120; frame += 1) {
        const sharedOut = transitionFactorAtFrame(overlap, "outgoing", frame);
        const pictureOut = transitionOpacity(out, incoming, frame);
        expect(sharedOut).not.toBeNull();
        expect(sharedOut!).toBeCloseTo(pictureOut!);

        const sharedIn = transitionFactorAtFrame(overlap, "incoming", frame);
        const pictureIn = transitionOpacity(incoming, undefined, frame);
        expect(sharedIn).not.toBeNull();
        expect(sharedIn!).toBeCloseTo(pictureIn!);
      }

      // Half-open window: the frame at the end belongs to neither tail.
      expect(transitionFactorAtFrame(overlap, "outgoing", 120)).toBeNull();
      expect(transitionOverlapAt([overlap], 120)).toBeNull();
      expect(transitionOverlapAt([overlap], 110)).toBe(overlap);
    }
  });

  it("clamps out-of-range progress for endpoint-continuous evaluation", () => {
    const overlap = overlapBetween(clip("out", 0, 100), clip("in", 100, 100, cross(20)))!;
    // Before the window the outgoing side is still full; after it the incoming
    // side is full — the clamped endpoint values keep gains continuous.
    expect(transitionFactorAtFrame(overlap, "outgoing", 99)).toBeNull(); // half-open query
    expect(transitionCurveFactor(overlap.kind, "outgoing", -1)).toBe(1);
    expect(transitionCurveFactor(overlap.kind, "incoming", 2)).toBe(1);
  });
});
