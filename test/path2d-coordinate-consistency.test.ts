import { describe, expect, it } from "vitest";
import { PassThrough, Readable } from "node:stream";
import * as pureimage from "../src/index.js";
import { Path2D } from "../src/index.js";
import { PATH_COMMAND } from "../src/types.js";

const RED: number[] = [255, 0, 0, 255];
const GREEN: number[] = [0, 255, 0, 255];
const BLUE: number[] = [0, 0, 255, 255];
const TRANSPARENT: number[] = [0, 0, 0, 0];

/** A 100x100 canvas painted opaque red, with green selected as fill/stroke style. */
function redCanvas(width = 100, height = 100) {
  const image = pureimage.make(width, height);
  const ctx = image.getContext("2d");
  ctx.fillStyle = "#f00";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#0f0";
  ctx.strokeStyle = "#0f0";
  const px = (x: number, y: number) => Array.from(image.getPixelRGBA_separate(x, y));
  return { image, ctx, px };
}

/** A fully transparent canvas with green selected as the fill style. */
function clearCanvas(width = 100, height = 100) {
  const image = pureimage.make(width, height);
  const ctx = image.getContext("2d");
  // a fresh Bitmap starts opaque black; clear it so uncovered pixels are transparent
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#0f0";
  return { image, ctx };
}

const rgba = (image: pureimage.Bitmap, x: number, y: number): number[] =>
  Array.from(image.getPixelRGBA_separate(x, y));

/**
 * A Point-independent snapshot of the commands stored in a Path2D. Rendering and clipping
 * must never change these coordinates: the path keeps its user-space points.
 */
function snapshot(path: Path2D): unknown {
  return path.path.map((cmd) => [
    cmd[0],
    cmd.slice(1).map((pt) => (pt ? { x: pt.x, y: pt.y } : null)),
  ]);
}

/** Count pixels that are exactly opaque green (the fast fillRect / opaque fill colour). */
function countExactColor(image: pureimage.Bitmap, color: number[]): number {
  const d = image.data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] === color[0] && d[i + 1] === color[1] && d[i + 2] === color[2] && d[i + 3] === color[3]) {
      n++;
    }
  }
  return n;
}

describe("Path2D coordinate space: reuse across transforms", () => {
  it("stores points in user space and fills at the translated position", () => {
    const path = new Path2D();
    path.rect(0, 0, 10, 10);
    expect(snapshot(path)[0]).toEqual([PATH_COMMAND.MOVE, [{ x: 0, y: 0 }]]);
    const before = snapshot(path);

    const { ctx, px } = redCanvas();
    ctx.translate(50, 20);
    ctx.fill(path);

    // the user-space square [0,10)x[0,10) is drawn at device [50,60)x[20,30)
    expect(px(50, 20)).toEqual(GREEN);
    expect(px(55, 25)).toEqual(GREEN);
    expect(px(59, 29)).toEqual(GREEN);
    // the original user-space location stays background
    expect(px(5, 5)).toEqual(RED);
    // drawing applied the transform at use time only: the path object is untouched
    expect(snapshot(path)).toEqual(before);
  });

  it("reuses one Path2D in translated, scaled and identity contexts without pollution", () => {
    const path = new Path2D();
    path.rect(0, 0, 10, 10);
    const before = snapshot(path);

    // context 1: translation
    const translated = redCanvas();
    translated.ctx.translate(50, 20);
    translated.ctx.fill(path);
    expect(translated.px(55, 25)).toEqual(GREEN);
    expect(translated.px(5, 5)).toEqual(RED);

    // context 2: non-uniform scale -> device rectangle [0,20) x [0,30)
    const scaled = redCanvas();
    scaled.ctx.scale(2, 3);
    scaled.ctx.fill(path);
    expect(scaled.px(15, 20)).toEqual(GREEN);
    expect(scaled.px(19, 29)).toEqual(GREEN);
    expect(scaled.px(25, 5)).toEqual(RED); // past the scaled width
    expect(scaled.px(5, 35)).toEqual(RED); // past the scaled height

    // context 3: identity again still sees the original 10x10 user-space square
    const identity = redCanvas();
    identity.ctx.fill(path);
    expect(identity.px(5, 5)).toEqual(GREEN);
    expect(identity.px(15, 15)).toEqual(RED);

    // context 4: a different translation on a larger canvas
    const far = redCanvas(120, 120);
    far.ctx.translate(100, 100);
    far.ctx.fill(path);
    expect(far.px(105, 105)).toEqual(GREEN);
    expect(far.px(5, 5)).toEqual(RED);

    // every use left the stored user-space coordinates exactly as built
    expect(snapshot(path)).toEqual(before);
  });
});

describe("Path2D.addPath coordinate transform", () => {
  it("adds a translated copy and leaves the source path unchanged", () => {
    const source = new Path2D();
    source.rect(0, 0, 10, 10);
    const sourceBefore = snapshot(source);

    const target = new Path2D();
    target.addPath(source, { e: 40, f: 30 });

    // the source's stored points are byte-for-byte the same user-space coordinates
    expect(snapshot(source)).toEqual(sourceBefore);
    expect(source.path[0][1].x).toBe(0);
    expect(source.path[0][1].y).toBe(0);

    const sourceCanvas = redCanvas();
    sourceCanvas.ctx.fill(source);
    expect(sourceCanvas.px(5, 5)).toEqual(GREEN); // source still renders at the origin
    expect(sourceCanvas.px(45, 35)).toEqual(RED);

    const targetCanvas = redCanvas();
    targetCanvas.ctx.fill(target);
    expect(targetCanvas.px(45, 35)).toEqual(GREEN); // the added copy is shifted by (40,30)
    expect(targetCanvas.px(5, 5)).toEqual(RED);

    // hit-testing agrees with the rendered positions
    const { ctx } = redCanvas();
    expect(ctx.isPointInPath(source, 5, 5)).toBe(true);
    expect(ctx.isPointInPath(source, 45, 35)).toBe(false);
    expect(ctx.isPointInPath(target, 45, 35)).toBe(true);
    expect(ctx.isPointInPath(target, 5, 5)).toBe(false);
  });

  it("bakes scale / long-hand matrix keys into the added copy only, without sharing points", () => {
    const source = new Path2D();
    source.rect(0, 0, 10, 10);

    const scaled = new Path2D();
    scaled.addPath(source, { a: 2, d: 2 });

    const aliased = new Path2D();
    aliased.addPath(source, { m41: 10, m42: 20 });

    const { ctx } = redCanvas();
    // scaled copy covers user/device [0,20)x[0,20)
    expect(ctx.isPointInPath(scaled, 15, 15)).toBe(true);
    expect(ctx.isPointInPath(scaled, 25, 25)).toBe(false);
    // aliased translation keys work like e/f
    expect(ctx.isPointInPath(aliased, 15, 25)).toBe(true); // (5,5) + (10,20)
    expect(ctx.isPointInPath(aliased, 5, 5)).toBe(false);
    // the source is still the original 10x10 square
    expect(ctx.isPointInPath(source, 5, 5)).toBe(true);
    expect(ctx.isPointInPath(source, 15, 15)).toBe(false);

    // mapPath builds fresh Point objects: mutating the copy cannot reach the source
    const movedMove = scaled.path.find((cmd) => cmd[0] === PATH_COMMAND.MOVE);
    expect(movedMove).toBeDefined();
    movedMove![1].x = 999;
    expect(source.path[0][1].x).toBe(0);
  });

  it("treats a non-finite addPath matrix as adding nothing", () => {
    const source = new Path2D();
    source.rect(0, 0, 10, 10);
    const target = new Path2D();
    target.addPath(source);
    const lengthWithCopy = target.path.length;
    target.addPath(source, { a: Number.NaN });
    expect(target.path).toHaveLength(lengthWithCopy);
  });
});

describe("Path2D clipping shares the fill coordinate conversion", () => {
  it("clip(path) region coincides with fill(path) and never mutates the path", () => {
    const path = new Path2D();
    path.rect(10, 10, 30, 30);
    const before = snapshot(path);

    // canvas A: clip to the path, then paint the whole canvas with a green rect
    const clipped = clearCanvas();
    clipped.ctx.clip(path);
    clipped.ctx.fillRect(0, 0, 100, 100);

    // canvas B: fill the same path directly
    const filled = clearCanvas();
    filled.ctx.fill(path);

    expect(rgba(clipped.image, 25, 25)).toEqual(GREEN);
    expect(rgba(clipped.image, 5, 5)).toEqual(TRANSPARENT);
    expect(snapshot(path)).toEqual(before);

    // for integer-aligned axis rects the two rasters are pixel-identical
    expect(Array.from(clipped.image.data)).toEqual(Array.from(filled.image.data));
    expect(countExactColor(clipped.image, GREEN)).toBe(30 * 30);
    expect(countExactColor(filled.image, GREEN)).toBe(30 * 30);
  });

  it.each([
    // label, apply transform, an interior device pixel, an outside device pixel
    ["identity", () => {}, [10, 10], [50, 50]],
    ["translated", (ctx: pureimage.Context) => ctx.translate(30, 40), [40, 50], [2, 2]],
    ["scaled", (ctx: pureimage.Context) => ctx.scale(2, 2), [10, 10], [60, 60]],
  ] as const)(
    "clip(path) and fill(path) coincide under %s",
    (_label, applyTransform, inside, outside) => {
      const path = new Path2D();
      path.rect(0, 0, 20, 20);
      const before = snapshot(path);

      const clipped = clearCanvas();
      applyTransform(clipped.ctx);
      clipped.ctx.clip(path);
      // a user-space rect far larger than the path, covering the whole canvas after transform
      clipped.ctx.fillRect(-200, -200, 400, 400);

      const filled = clearCanvas();
      applyTransform(filled.ctx);
      filled.ctx.fill(path);

      // an interior device pixel is painted in both
      expect(rgba(clipped.image, inside[0], inside[1])).toEqual(GREEN);
      expect(rgba(filled.image, inside[0], inside[1])).toEqual(GREEN);
      // a pixel well outside the transformed region stays transparent in both
      expect(rgba(clipped.image, outside[0], outside[1])).toEqual(TRANSPARENT);
      expect(rgba(filled.image, outside[0], outside[1])).toEqual(TRANSPARENT);

      // the complete raster (including every edge pixel) matches
      expect(Array.from(clipped.image.data)).toEqual(Array.from(filled.image.data));
      expect(snapshot(path)).toEqual(before);
    },
  );

  it("honours the evenodd fill rule for clip just like fill", () => {
    const path = new Path2D();
    path.rect(0, 0, 80, 80);
    path.rect(20, 20, 40, 40);

    const clipped = redCanvas();
    clipped.ctx.clip(path, "evenodd");
    clipped.ctx.fillRect(0, 0, 100, 100);
    expect(clipped.px(10, 10)).toEqual(GREEN); // inside the outer rect only
    expect(clipped.px(40, 40)).toEqual(RED); // the evenodd hole stays background

    const filled = redCanvas();
    filled.ctx.fill(path, "evenodd");
    expect(filled.px(10, 10)).toEqual(GREEN);
    expect(filled.px(40, 40)).toEqual(RED);
  });

  it("intersects a second clip with the existing clip instead of replacing it", () => {
    const { image, ctx, px } = redCanvas(100, 100);
    const first = new Path2D();
    first.rect(0, 0, 60, 60); // device block [0,60) x [0,60)
    const second = new Path2D();
    second.rect(40, 40, 60, 60); // device block [40,100) x [40,100)

    ctx.clip(first);
    ctx.clip(second);
    ctx.fillRect(0, 0, 100, 100);

    expect(px(20, 20)).toEqual(RED); // only in the first clip
    expect(px(80, 80)).toEqual(RED); // only in the second clip
    expect(px(40, 40)).toEqual(GREEN); // pixel centre (40.5,40.5) is inside both
    expect(px(45, 45)).toEqual(GREEN);
    expect(px(50, 50)).toEqual(GREEN); // centre of the 20x20 overlap
    expect(px(59, 59)).toEqual(GREEN);
    expect(px(60, 60)).toEqual(RED); // centre (60.5,60.5) is outside the first clip

    // exactly the overlapping 20x20 pixel block was painted
    expect(countExactColor(image, GREEN)).toBe(20 * 20);
  });

  it("restores the previous clip region on save/restore", () => {
    const { ctx, px } = redCanvas(100, 100);
    const big = new Path2D();
    big.rect(0, 0, 90, 90);
    const small = new Path2D();
    small.rect(0, 0, 30, 30);

    ctx.clip(big);
    ctx.save();
    ctx.clip(small);
    ctx.fillRect(0, 0, 100, 100);
    expect(px(15, 15)).toEqual(GREEN);
    expect(px(60, 60)).toEqual(RED); // excluded by the nested small clip

    ctx.restore();
    ctx.fillStyle = "#00f";
    ctx.fillRect(0, 0, 100, 100);
    expect(px(15, 15)).toEqual(BLUE); // back to the big clip only
    expect(px(60, 60)).toEqual(BLUE); // inside the big clip again
    expect(px(95, 95)).toEqual(RED); // still outside the big clip
  });
});

describe("Path2D SVG path data coordinate space", () => {
  const triangleData = "M 10 10 L 50 10 L 50 50 Z";

  it("parses SVG coordinates as user space and transforms them only at fill time", () => {
    const path = new Path2D(triangleData);
    expect(snapshot(path)[0]).toEqual([PATH_COMMAND.MOVE, [{ x: 10, y: 10 }]]);
    const before = snapshot(path);

    const { ctx, px } = redCanvas(120, 120);
    ctx.translate(20, 20);
    ctx.fill(path);
    // the triangle vertices move from (10,10),(50,10),(50,50) to (30,30),(70,30),(70,70)
    expect(px(60, 40)).toEqual(GREEN); // device point from user (40,20), interior
    expect(px(65, 50)).toEqual(GREEN); // device point from user (45,30), interior
    expect(px(25, 25)).toEqual(RED); // user (5,5): before the triangle
    expect(px(75, 75)).toEqual(RED); // user (55,55): beyond the (50,50) vertex
    expect(snapshot(path)).toEqual(before);
  });

  it("reuses the parsed SVG path under a scale context with the points still untransformed", () => {
    const path = new Path2D(triangleData);
    const before = snapshot(path);
    const { ctx, px } = redCanvas(120, 120);
    ctx.scale(2, 2);
    ctx.fill(path);
    // scaled triangle spans device (20,20) .. (100,100)
    expect(px(60, 40)).toEqual(GREEN); // user (30,20) * 2
    expect(px(80, 40)).toEqual(GREEN); // user (40,20) * 2
    expect(px(10, 10)).toEqual(RED); // user (5,5) * 2 outside
    expect(snapshot(path)).toEqual(before);
  });
});

describe("Path2D coordinate chain export", () => {
  it("encodes the rendered transformed path to PNG and reads identical pixels back", async () => {
    const image = pureimage.make(80, 60);
    const ctx = image.getContext("2d");
    ctx.fillStyle = "#f00";
    ctx.fillRect(0, 0, 80, 60);

    const path = new Path2D();
    path.rect(0, 0, 10, 10);
    ctx.translate(20, 10);
    ctx.fillStyle = "#0f0";
    ctx.fill(path);
    expect(rgba(image, 25, 15)).toEqual(GREEN);

    const chunks: Buffer[] = [];
    const encoder = new PassThrough();
    encoder.on("data", (chunk: Buffer) => chunks.push(chunk));
    await pureimage.encodePNGToStream(image, encoder);
    const png = Buffer.concat(chunks);
    expect([png[0], png[1], png[2], png[3]]).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const decoded = await pureimage.decodePNGFromStream(Readable.from(png));
    expect(decoded.width).toBe(80);
    expect(decoded.height).toBe(60);
    // PNG is lossless: the exported image carries exactly the in-memory pixels
    expect(Array.from(decoded.data)).toEqual(Array.from(image.data));
  });
});
