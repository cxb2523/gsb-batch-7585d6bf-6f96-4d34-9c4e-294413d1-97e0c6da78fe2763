import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoordinateTransformer, type ICamera, type ImageItem, type Rect } from "@canvas-tile-engine/core";
import {
    CanvasDraw,
    type Canvas2DContextLike,
    type OffscreenCanvasFactory,
} from "@canvas-tile-engine/renderer-shared/canvas2d";
import { DrawContext, Layer } from "@canvas-tile-engine/renderer-shared/scene";

// Static cache registration, replacement, release and pixel-ratio re-record
// lifecycle. The shared Canvas2D pipeline is driven directly with a recording
// fake context and a controllable offscreen factory, so a re-record can be
// forced to fail without a real canvas implementation.

type Call = { name: string; args: unknown[] };

/** A 2D context that records every method call and keeps assigned properties. */
function recordingContext() {
    const calls: Call[] = [];
    const props = new Map<PropertyKey, unknown>();
    const ctx = new Proxy({} as Record<PropertyKey, unknown>, {
        get(_target, key) {
            if (key === "calls") {
                return calls;
            }
            if (props.has(key)) {
                return props.get(key);
            }
            // Leave optional members absent, like a minimal platform context.
            if (key === "roundRect" || key === "measureText" || key === "canvas" || key === "then") {
                return undefined;
            }
            return (...args: unknown[]) => {
                calls.push({ name: String(key), args });
            };
        },
        set(_target, key, value) {
            props.set(key, value);
            return true;
        },
    });
    return ctx as unknown as FakeCtx & { calls: Call[] };
}

class FakeOffscreen {
    static created: FakeOffscreen[] = [];
    readonly ctx = recordingContext();
    constructor(
        public width: number,
        public height: number,
    ) {
        FakeOffscreen.created.push(this);
    }
}

class FakeImage {
    constructor(
        public width: number,
        public height: number,
    ) {}
}

type FakeCtx = Canvas2DContextLike<FakeImage | FakeOffscreen>;
type Draw = CanvasDraw<FakeCtx, FakeImage, FakeOffscreen>;
type Kind = "rect" | "circle" | "image";

// 10 world units at scale 10: a 100 CSS px shape covering world [-4.5, 5.5].
const baseRect: Rect = { x: 0, y: 0, size: 10, style: { fillStyle: "#ff0000" } };

function item(kind: Kind): Rect | ImageItem<FakeImage> {
    if (kind === "image") {
        return { x: 0, y: 0, size: 10, img: new FakeImage(10, 10) };
    }
    return { ...baseRect };
}

function registerStatic(
    draw: Draw,
    kind: Kind,
    cacheKey: string,
    layer = 1,
): NonNullable<ReturnType<Draw["drawStaticRect"]>> {
    switch (kind) {
        case "rect":
            return draw.drawStaticRect([item(kind) as Rect], cacheKey, layer);
        case "circle":
            return draw.drawStaticCircle([item(kind) as Rect], cacheKey, layer);
        case "image":
            return draw.drawStaticImage([item(kind) as ImageItem<FakeImage>], cacheKey, layer);
    }
}

/** Read the cache entry the pipeline still holds (or has released). */
function heldCanvas(draw: Draw, cacheKey: string): FakeOffscreen | undefined {
    const caches = (draw as unknown as { staticCaches: Map<string, { canvas: FakeOffscreen }> }).staticCaches;
    return caches.get(cacheKey)?.canvas;
}

function layersOf(draw: Draw): Map<string, unknown> {
    return (draw as unknown as { staticLayers: Map<string, unknown> }).staticLayers;
}

function setup(pixelRatio: () => number = () => 1) {
    const camera = { x: 0, y: 0, scale: 10 } as unknown as ICamera;
    const transformer = new CoordinateTransformer(camera);
    const layers = new Layer<DrawContext<FakeCtx>>();
    const factory = vi.fn<OffscreenCanvasFactory<FakeCtx, FakeOffscreen>>((width, height) => {
        if (offscreenFails()) {
            return null;
        }
        const canvas = new FakeOffscreen(width, height);
        return { canvas, ctx: canvas.ctx };
    });
    const draw = new CanvasDraw<FakeCtx, FakeImage, FakeOffscreen>(layers, transformer, camera, factory, pixelRatio);
    const config = { size: { width: 100, height: 100 }, scale: 10 } as never;
    const render = (topLeft = { x: -4.5, y: -4.5 }) => {
        const ctx = recordingContext();
        layers.drawAll({ ctx, camera, transformer, config, topLeft });
        return ctx.calls.filter((call) => call.name === "drawImage");
    };
    return { draw, layers, factory, render };
}

let offscreenFails = () => false;

beforeEach(() => {
    FakeOffscreen.created = [];
    offscreenFails = () => false;
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("static cache replacement on the same cacheKey", () => {
    it.each<Kind>(["rect", "circle", "image"])(
        "removes the old %s layer callback and replaces the cache without stacking two layers",
        (kind) => {
            const { draw, render } = setup();
            registerStatic(draw, kind, "k");
            const firstCanvas = FakeOffscreen.created[0];

            // Re-register with the same key without removing the first handle.
            registerStatic(draw, kind, "k");
            const secondCanvas = FakeOffscreen.created[1];

            expect(FakeOffscreen.created).toHaveLength(2);
            expect(heldCanvas(draw, "k")).toBe(secondCanvas);
            expect(layersOf(draw).size).toBe(1);

            // One blit per frame, from the new bitmap: the old callback is gone.
            const blits = render();
            expect(blits).toHaveLength(1);
            expect(blits[0].args[0]).toBe(secondCanvas);
            expect(blits[0].args[0]).not.toBe(firstCanvas);
        },
    );

    it("replaces a registration on a different layer while keeping layer order", () => {
        const { draw, render } = setup();
        registerStatic(draw, "rect", "k", 2);
        registerStatic(draw, "rect", "other", 1);
        expect(layersOf(draw).size).toBe(2);

        // Same key moves to layer 0: the layer-2 callback must be evicted.
        registerStatic(draw, "rect", "k", 0);
        expect(layersOf(draw).size).toBe(2);

        const blits = render();
        expect(blits).toHaveLength(2);
        // Layer 0 (the replacement) draws before layer 1.
        expect(blits[0].args[0]).toBe(FakeOffscreen.created[2]);
        expect(blits[1].args[0]).toBe(FakeOffscreen.created[1]);
    });

    it("does not treat a stale, already-removed handle as a live registration", () => {
        const { draw } = setup();
        const handle = registerStatic(draw, "rect", "k");
        draw.removeDrawHandle(handle);
        expect(layersOf(draw).has("k")).toBe(false);

        // A fresh registration under the reused key is a plain first insert.
        registerStatic(draw, "rect", "k");
        expect(layersOf(draw).size).toBe(1);
        expect(FakeOffscreen.created).toHaveLength(2);
    });
});

describe("static cache release on removal", () => {
    it("releases the offscreen bitmap on removeDrawHandle but keeps other cacheKeys", () => {
        const { draw } = setup();
        const handle = registerStatic(draw, "rect", "a");
        registerStatic(draw, "circle", "b");
        const kept = heldCanvas(draw, "b");

        draw.removeDrawHandle(handle);

        expect(heldCanvas(draw, "a")).toBeUndefined();
        expect(layersOf(draw).has("a")).toBe(false);
        expect(heldCanvas(draw, "b")).toBe(kept);
        expect(layersOf(draw).has("b")).toBe(true);

        // Removing twice is a safe no-op.
        expect(() => draw.removeDrawHandle(handle)).not.toThrow();
        expect(heldCanvas(draw, "b")).toBe(kept);
    });

    it("releases only the caches of the cleared layer", () => {
        const { draw } = setup();
        registerStatic(draw, "rect", "a", 1);
        registerStatic(draw, "rect", "b", 1);
        registerStatic(draw, "rect", "c", 2);
        const kept = heldCanvas(draw, "c");

        draw.clearLayer(1);

        expect(heldCanvas(draw, "a")).toBeUndefined();
        expect(heldCanvas(draw, "b")).toBeUndefined();
        expect(layersOf(draw).has("a")).toBe(false);
        expect(layersOf(draw).has("b")).toBe(false);
        expect(heldCanvas(draw, "c")).toBe(kept);
        expect(layersOf(draw).has("c")).toBe(true);
    });

    it("releases every offscreen bitmap on clearAll", () => {
        const { draw, render } = setup();
        registerStatic(draw, "rect", "a", 0);
        registerStatic(draw, "rect", "b", 1);

        draw.clearAll();

        expect(layersOf(draw).size).toBe(0);
        expect(heldCanvas(draw, "a")).toBeUndefined();
        expect(heldCanvas(draw, "b")).toBeUndefined();
        // No layer callbacks remain, so nothing blits.
        expect(render()).toHaveLength(0);
    });

    it("releases every offscreen bitmap on destroy", () => {
        const { draw } = setup();
        registerStatic(draw, "rect", "a");
        registerStatic(draw, "circle", "b");

        draw.destroy();

        expect(layersOf(draw).size).toBe(0);
        expect(heldCanvas(draw, "a")).toBeUndefined();
        expect(heldCanvas(draw, "b")).toBeUndefined();
    });
});

describe("pixel-ratio change re-record", () => {
    it("re-records once at the new ratio and blits the new bitmap thereafter", () => {
        let dpr = 1;
        const { draw, render } = setup(() => dpr);
        registerStatic(draw, "rect", "k");
        const first = FakeOffscreen.created[0];
        expect(first.width).toBe(102);

        dpr = 2;
        const blit = render();
        const second = FakeOffscreen.created[1];
        expect(FakeOffscreen.created).toHaveLength(2);
        expect(second.width).toBe(202);
        expect(heldCanvas(draw, "k")).toBe(second);
        expect(blit[0].args[0]).toBe(second);

        // No further re-records while the ratio stays at 2.
        render();
        expect(FakeOffscreen.created).toHaveLength(2);
    });

    it("keeps the old bitmap and does not retry after a failed re-record until the ratio changes", () => {
        let dpr = 1;
        const { draw, factory, render } = setup(() => dpr);
        registerStatic(draw, "rect", "k");
        const first = FakeOffscreen.created[0];
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

        // The ratio change re-record fails (no offscreen surface available).
        dpr = 2;
        offscreenFails = () => true;
        let blit = render();

        expect(factory).toHaveBeenCalledTimes(2);
        expect(heldCanvas(draw, "k")).toBe(first);
        expect(blit).toHaveLength(1);
        expect(blit[0].args[0]).toBe(first);

        // The failure is remembered: subsequent frames at the same ratio keep
        // blitting the old bitmap without calling the factory again.
        render();
        render();
        expect(factory).toHaveBeenCalledTimes(2);
        expect(render()[0].args[0]).toBe(first);
        warn.mockClear();

        // Another ratio change arms one more attempt, which now succeeds and
        // replaces the stale bitmap.
        dpr = 3;
        offscreenFails = () => false;
        blit = render();
        expect(factory).toHaveBeenCalledTimes(3);
        const replacement = FakeOffscreen.created[1];
        expect(heldCanvas(draw, "k")).toBe(replacement);
        expect(blit[0].args[0]).toBe(replacement);
        expect(render()[0].args[0]).toBe(replacement);
        expect(factory).toHaveBeenCalledTimes(3);
    });
});

describe("cacheKey isolation and dynamic draws", () => {
    it("keeps different cacheKeys independent across replacement and removal", () => {
        const { draw, render } = setup();
        registerStatic(draw, "rect", "a");
        registerStatic(draw, "circle", "b");
        const aCanvas = FakeOffscreen.created[0];
        const bCanvas = FakeOffscreen.created[1];

        // Replacing "a" must not touch "b".
        registerStatic(draw, "rect", "a");
        expect(FakeOffscreen.created[2]).toBeDefined();
        expect(heldCanvas(draw, "b")).toBe(bCanvas);
        expect(heldCanvas(draw, "a")).toBe(FakeOffscreen.created[2]);

        // Removing "a" leaves "b" alone and still blitting.
        draw.clearStaticCache("a");
        const blits = render();
        expect(blits).toHaveLength(2);
        expect(blits.map((call) => call.args[0])).toContain(bCanvas);
        expect(blits.map((call) => call.args[0])).not.toContain(aCanvas);
        expect(heldCanvas(draw, "b")).toBe(bCanvas);
    });

    it("leaves dynamic draws, clipping and layer order untouched by static lifecycle", () => {
        const { draw, render } = setup();
        registerStatic(draw, "rect", "static", 0);
        // A dynamic rect on a higher layer keeps painting every frame.
        const dynamicHandle = draw.drawRect([{ ...baseRect }], 1);
        expect(render()).toHaveLength(1); // only the static layer blits; the dynamic fill is not a drawImage

        draw.clearLayer(0);
        const afterClear = render();
        expect(afterClear).toHaveLength(0); // static blit gone
        expect(() => draw.removeDrawHandle(dynamicHandle)).not.toThrow();

        // A fresh dynamic registration still works after the static teardown.
        const handle = draw.drawRect([{ ...baseRect, style: { fillStyle: "#0000ff" } }], 1);
        expect(handle.layer).toBe(1);
        expect(() => render()).not.toThrow();
    });
});
