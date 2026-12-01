import { afterEach, describe, expect, it, jest } from "bun:test";
import { acquirePlotCanvas, adoptWarmBackend, parkPlotCanvas } from "../../src/render/webgl2/WarmCanvasPool.ts";
import { releaseWarm } from "../../src/render/webgl2/warm.ts";
import type { GpuBackend } from "../../src/render/webgl2/types.ts";

/** A canvas double with just what the pool touches. */
function makeDoc(): Document {
  const doc = {
    createElement: () => {
      const attributes = new Map<string, string>([["width", "300"], ["height", "150"], ["class", "blazeplot-canvas"], ["style", "position:absolute"]]);
      return {
        ownerDocument: doc,
        width: 300,
        height: 150,
        removed: 0,
        getAttributeNames: () => [...attributes.keys()],
        removeAttribute: (name: string) => void attributes.delete(name),
        attributeNames: () => [...attributes.keys()],
        remove() {
          this.removed++;
        },
      };
    },
  };
  return doc as unknown as Document;
}

interface FakeBackend extends GpuBackend {
  destroyed: number;
  releases: number;
  lost: boolean;
  detached: number;
  attached: number;
}

function makeBackend(): FakeBackend {
  const backend: FakeBackend = {
    destroyed: 0,
    releases: 0,
    lost: false,
    detached: 0,
    attached: 0,
    viewport() {},
    clear() {},
    submit() {},
    destroy() {
      backend.destroyed++;
    },
    detachCanvasListeners() {
      backend.detached++;
    },
    attachCanvasListeners() {
      backend.attached++;
      return !backend.lost;
    },
    getContext: () =>
      ({
        isContextLost: () => backend.lost,
        getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => void backend.releases++ } : null),
      }) as unknown as WebGL2RenderingContext,
  };
  return backend;
}

afterEach(() => {
  releaseWarm();
  jest.useRealTimers();
});

describe("WarmCanvasPool", () => {
  it("hands a parked canvas, reset and with its warm backend, to the next chart on the same document", () => {
    const doc = makeDoc();
    const first = acquirePlotCanvas(doc);
    const backend = makeBackend();
    expect(parkPlotCanvas(first, backend)).toBe(true);
    expect((first as unknown as { removed: number }).removed).toBe(1);
    // The drawing buffer is not resized (that reallocates it) while parked or on reuse.
    expect([first.width, first.height]).toEqual([300, 150]);
    // Parking keeps the context: nothing is destroyed or released while the canvas waits.
    expect([backend.destroyed, backend.releases]).toEqual([0, 0]);

    const second = acquirePlotCanvas(doc);
    expect(second).toBe(first);
    expect((second as unknown as { attributeNames(): string[] }).attributeNames()).toEqual(["width", "height"]);
    expect(adoptWarmBackend(second)).toBe(backend);
    // The backend is handed over once.
    expect(adoptWarmBackend(second)).toBeUndefined();
  });

  it("does not hand a canvas to a chart in another document", () => {
    const canvas = acquirePlotCanvas(makeDoc());
    parkPlotCanvas(canvas, makeBackend());
    expect(acquirePlotCanvas(makeDoc())).not.toBe(canvas);
  });

  it("only parks canvases it created, and only healthy ones", () => {
    const doc = makeDoc();
    const foreign = doc.createElement("canvas");
    expect(parkPlotCanvas(foreign, makeBackend())).toBe(false);

    const canvas = acquirePlotCanvas(doc);
    const lost = makeBackend();
    lost.lost = true;
    expect(parkPlotCanvas(canvas, lost)).toBe(false);
  });

  it("drops a parked context that was lost while it waited", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    parkPlotCanvas(canvas, backend);
    backend.lost = true;
    expect(acquirePlotCanvas(doc)).not.toBe(canvas);
    expect(backend.destroyed).toBe(1);
  });

  it("keeps at most two warm canvases and releases the oldest first", () => {
    const doc = makeDoc();
    const backends = [makeBackend(), makeBackend(), makeBackend()];
    // Three charts alive at once, then disposed one after another.
    const canvases = backends.map(() => acquirePlotCanvas(doc));
    canvases.forEach((canvas, index) => parkPlotCanvas(canvas, backends[index]!));
    expect(backends.map((backend) => backend.destroyed)).toEqual([1, 0, 0]);
    expect(backends.map((backend) => backend.releases)).toEqual([1, 0, 0]);
  });

  it("releases a warm canvas after it has waited too long, and releaseWarm does it at once", () => {
    jest.useFakeTimers();
    const doc = makeDoc();
    const idle = makeBackend();
    parkPlotCanvas(acquirePlotCanvas(doc), idle);
    jest.advanceTimersByTime(1_000);
    expect(idle.destroyed).toBe(0);
    jest.advanceTimersByTime(1_500);
    expect([idle.destroyed, idle.releases]).toEqual([1, 1]);

    const flushed = makeBackend();
    parkPlotCanvas(acquirePlotCanvas(doc), flushed);
    releaseWarm();
    expect([flushed.destroyed, flushed.releases]).toEqual([1, 1]);
    // Nothing left to expire later.
    jest.advanceTimersByTime(10_000);
    expect(flushed.destroyed).toBe(1);
  });

  it("never accepts a backend whose context is already lost, so a dead backend cannot reach the next chart", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const lost = makeBackend();
    lost.lost = true;
    expect(parkPlotCanvas(canvas, lost)).toBe(false);
    // The pool did not adopt it and did not destroy it either: the caller owns the dead backend's teardown.
    expect(acquirePlotCanvas(doc)).not.toBe(canvas);
    expect(lost.destroyed).toBe(0);
    expect(lost.releases).toBe(0);
  });

  it("re-checks the context after detaching listeners, rejecting a backend lost during parking itself", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    // The context goes lost when the pool detaches the canvas listeners (an event racing teardown).
    backend.detachCanvasListeners = () => {
      backend.detached++;
      backend.lost = true;
    };
    expect(parkPlotCanvas(canvas, backend)).toBe(false);
    expect(backend.detached).toBe(1);
    // It never entered the pool, so the next chart gets a fresh canvas.
    expect(acquirePlotCanvas(doc)).not.toBe(canvas);
  });

  it("drops a parked canvas whose drawing buffer was resized while it waited, keeping backend and canvas sizes in step", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    expect([canvas.width, canvas.height]).toEqual([300, 150]);
    parkPlotCanvas(canvas, backend);

    // Something resizes the parked canvas: the backend on it still thinks in the old buffer size, so the
    // pair is inconsistent and must not be handed to a new chart.
    (canvas as unknown as { width: number }).width = 640;
    const replacement = acquirePlotCanvas(doc);
    expect(replacement).not.toBe(canvas);
    expect(backend.destroyed).toBe(1);
    expect(backend.releases).toBe(1);
  });

  it("hands a reused canvas over with its backend re-attached and its size unchanged", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    parkPlotCanvas(canvas, backend);
    expect(backend.detached).toBe(1);

    const reused = acquirePlotCanvas(doc);
    expect(reused).toBe(canvas);
    // The backend listens to the canvas again and the drawing buffer kept its parked size.
    expect(backend.attached).toBe(1);
    expect([reused.width, reused.height]).toEqual([300, 150]);
    expect(adoptWarmBackend(reused)).toBe(backend);
  });
});
