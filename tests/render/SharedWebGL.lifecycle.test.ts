import { afterEach, describe, expect, it } from "bun:test";
import type { ChartRenderer } from "../../src/render/ChartRenderer.ts";
import { SharedWebGLContext } from "../../src/render/webgl2/SharedWebGL.ts";
import type { GpuBackend } from "../../src/render/webgl2/types.ts";
import { releaseWarm } from "../../src/render/webgl2/warm.ts";
import { FakeContext2D, fakeCanvas2d } from "./fake2d.ts";

/** Backend recording destruction and context release, with a controllable loss flag. */
class MockBackend implements GpuBackend {
  destroyed = 0;
  contextReleases = 0;
  lost = false;
  maxDrawingBufferPixels = 1024;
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

interface Harness {
  context: SharedWebGLContext;
  hidden: EventTarget;
  backends: MockBackend[];
  attach(): ChartRenderer;
}

function setup(): Harness {
  const hidden = new EventTarget();
  const backends: MockBackend[] = [];
  const doc = { createElement: () => hidden } as unknown as Document;
  const context = new SharedWebGLContext(doc, () => {
    const backend = new MockBackend();
    backends.push(backend);
    return backend;
  });
  return {
    context,
    hidden,
    backends,
    attach: () => context.renderer()({ canvas: fakeCanvas2d(new FakeContext2D()) }) as ChartRenderer,
  };
}

const lose = (target: EventTarget): void => void target.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
const restore = (target: EventTarget): void => void target.dispatchEvent(new Event("webglcontextrestored"));

afterEach(() => releaseWarm());

describe("SharedWebGLContext disposal lifecycle", () => {
  it("disposing one chart frees only its attachment and never the shared context or backend", () => {
    const { context, backends, attach } = setup();
    const r1 = attach();
    const r2 = attach();
    expect(backends).toHaveLength(1);
    const sharedBackend = backends[0]!;

    r1.dispose();
    r1.dispose(); // idempotent
    expect(context.chartCount).toBe(1);
    // The shared backend and its context are untouched while another chart remains.
    expect(sharedBackend.destroyed).toBe(0);
    expect(sharedBackend.contextReleases).toBe(0);

    r2.dispose();
    expect(context.chartCount).toBe(0);
    // Even with no clients the context only idles warm: still not released yet.
    expect(sharedBackend.destroyed).toBe(0);
    expect(sharedBackend.contextReleases).toBe(0);

    releaseWarm();
    // The context, not any client, performs the one and only release.
    expect(sharedBackend.destroyed).toBe(1);
    expect(sharedBackend.contextReleases).toBe(1);
  });

  it("a chart disposed while the shared context is lost triggers no rebuild and no context release", () => {
    const { context, hidden, backends, attach } = setup();
    const r1 = attach();
    const r2 = attach();
    const sharedBackend = backends[0]!;

    lose(hidden);
    expect(context.isLost).toBe(true);
    r1.dispose();
    // Disposing during loss must not rebuild a backend, and must not release the shared context.
    expect(backends).toHaveLength(1);
    expect(sharedBackend.contextReleases).toBe(0);
    expect(context.chartCount).toBe(1);

    // The surviving chart still receives the restore and the shared backend rebuilds once.
    restore(hidden);
    expect(backends).toHaveLength(2);
    expect(context.isLost).toBe(false);
    r2.dispose();
    releaseWarm();
    expect(backends.at(-1)!.contextReleases).toBe(1);
  });

  it("tears down cleanly while the context is lost, releasing exactly once without retrying", () => {
    const { context, hidden, backends, attach } = setup();
    const r = attach();
    const original = backends[0]!;
    lose(hidden);
    r.dispose();
    expect(context.chartCount).toBe(0);
    // Idle teardown while lost: the dead backend is dropped and the (already lost) context released once.
    releaseWarm();
    expect(original.destroyed).toBe(1);
    expect(original.contextReleases).toBe(1);

    // A late restore has nothing to rebuild: the shared renderer is gone.
    restore(hidden);
    expect(backends).toHaveLength(1);
  });
});
