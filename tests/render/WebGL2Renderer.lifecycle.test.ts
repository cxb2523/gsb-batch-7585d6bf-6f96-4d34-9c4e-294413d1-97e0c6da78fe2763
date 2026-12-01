import { describe, expect, it, jest, spyOn } from "bun:test";
import { WebGL2Renderer } from "../../src/render/webgl2/WebGL2Renderer.ts";
import type { GpuBackend } from "../../src/render/webgl2/types.ts";

/** Recording backend with a controllable `isContextLost` flag and a release counter. */
class MockBackend implements GpuBackend {
  destroyed = 0;
  /** Times `WEBGL_lose_context.loseContext()` was called: releasing the context, not just deleting GPU objects. */
  contextReleases = 0;
  lost = false;
  private readonly gl = {
    isContextLost: () => this.lost,
    getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => void this.contextReleases++ } : null),
  } as unknown as WebGL2RenderingContext;
  getContext(): WebGL2RenderingContext {
    return this.gl;
  }
  viewport(): void {}
  clear(): void {}
  submit(): void {}
  destroy(): void {
    this.destroyed++;
  }
}

function makeCanvas(): EventTarget {
  return new EventTarget();
}

function makeRenderer(options: { ownsContext?: boolean } = {}): {
  renderer: WebGL2Renderer;
  canvas: EventTarget;
  backends: MockBackend[];
  creates: { count: number };
} {
  const canvas = makeCanvas();
  const backends: MockBackend[] = [];
  const creates = { count: 0 };
  const renderer = new WebGL2Renderer(canvas as unknown as HTMLCanvasElement, {
    createBackend: () => {
      creates.count++;
      const backend = new MockBackend();
      backends.push(backend);
      return backend;
    },
    ...(options.ownsContext === undefined ? {} : { ownsContext: options.ownsContext }),
  });
  return { renderer, canvas, backends, creates };
}

const lose = (canvas: EventTarget): void => void canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
const restore = (canvas: EventTarget): void => void canvas.dispatchEvent(new Event("webglcontextrestored"));

describe("WebGL2Renderer context ownership on dispose", () => {
  it("frees GPU objects but never releases a context it does not own (the shared renderer case)", () => {
    const { renderer, backends } = makeRenderer({ ownsContext: false });
    const backend = backends[0]!;
    renderer.dispose();
    // Its own GPU objects are released exactly once ...
    expect(backend.destroyed).toBe(1);
    // ... but the shared context survives for the other charts attached to it.
    expect(backend.contextReleases).toBe(0);

    // Idempotent: a second disposal neither re-destroys nor releases anything.
    renderer.dispose();
    expect(backend.destroyed).toBe(1);
    expect(backend.contextReleases).toBe(0);
  });

  it("releases an exclusively owned context on dispose, once", () => {
    const { renderer, backends } = makeRenderer({ ownsContext: true });
    const backend = backends[0]!;
    renderer.dispose();
    renderer.dispose();
    expect(backend.destroyed).toBe(1);
    expect(backend.contextReleases).toBe(1);
  });

  it("defaults to owning its context, so an injected-backend renderer keeps the existing semantics", () => {
    const canvas = makeCanvas() as unknown as HTMLCanvasElement;
    const backend = new MockBackend();
    const renderer = new WebGL2Renderer(canvas, { createBackend: () => backend });
    renderer.dispose();
    expect(backend.destroyed).toBe(1);
    expect(backend.contextReleases).toBe(1);
  });
});

describe("WebGL2Renderer disposal while the context is lost", () => {
  it("destroys the dead backend and never puts it back in the warm pool", () => {
    const { renderer, canvas, backends } = makeRenderer({ ownsContext: true });
    const backend = backends[0]!;
    lose(canvas);
    expect(renderer.isLost).toBe(true);

    renderer.dispose();
    // The lost backend's GPU objects are dropped and the dead context released (it owned it).
    expect(backend.destroyed).toBe(1);
    expect(backend.contextReleases).toBe(1);
    // A disposed renderer is no longer lost-visible: nothing must rebuild on a later restore event.
    restore(canvas);
    expect(backends).toHaveLength(1);
  });

  it("does not schedule or run a restore retry after it was disposed during loss", () => {
    jest.useFakeTimers();
    try {
      let failures = 0;
      const canvas = makeCanvas();
      const renderer = new WebGL2Renderer(canvas as unknown as HTMLCanvasElement, {
        createBackend: () => {
          // Every rebuild after the first backend fails, forcing the retry path.
          if (failures++ > 0) throw new Error("no WebGL2");
          return new MockBackend();
        },
      });
      const errors = spyOn(console, "error").mockImplementation(() => {});
      lose(canvas);
      restore(canvas);
      const attemptsAfterFailure = failures;
      expect(renderer.isLost).toBe(true);

      renderer.dispose();
      errors.mockRestore();
      // Far past the longest back-off (250, 1000, 4000 ms): no retry may fire after disposal.
      jest.advanceTimersByTime(60_000);
      expect(failures).toBe(attemptsAfterFailure);
    } finally {
      jest.useRealTimers();
    }
  });

  it("ignores a restore event that arrives after disposal instead of rebuilding a backend", () => {
    const { renderer, canvas, backends, creates } = makeRenderer();
    lose(canvas);
    renderer.dispose();
    restore(canvas);
    expect(creates.count).toBe(1);
    expect(backends).toHaveLength(1);
    expect(backends[0]!.destroyed).toBe(1);
  });

  it("a non-owning renderer disposed while lost frees only its backend, leaving the shared context alone", () => {
    const { renderer, canvas, backends } = makeRenderer({ ownsContext: false });
    const backend = backends[0]!;
    backend.lost = true;
    lose(canvas);
    renderer.dispose();
    expect(backend.destroyed).toBe(1);
    expect(backend.contextReleases).toBe(0);
    // A late restore must not rebuild a backend for a renderer that is gone.
    restore(canvas);
    expect(backends).toHaveLength(1);
  });
});

describe("WebGL2Renderer disposal idempotency across loss and restore", () => {
  it("survives dispose, then loss and restore events, with a single teardown", () => {
    const { renderer, canvas, backends } = makeRenderer();
    const backend = backends[0]!;
    renderer.dispose();
    expect(backend.destroyed).toBe(1);
    // Events after disposal are no-ops and must not create another backend.
    lose(canvas);
    restore(canvas);
    renderer.dispose();
    expect(backends).toHaveLength(1);
    expect(backend.destroyed).toBe(1);
    expect(backend.contextReleases).toBe(1);
  });
});
