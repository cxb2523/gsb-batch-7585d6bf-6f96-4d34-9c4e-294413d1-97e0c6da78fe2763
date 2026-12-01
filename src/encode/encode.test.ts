import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Minimal OffscreenCanvas stand-in: encode.ts only needs getContext('2d').
class FakeOffscreenCanvas {
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext(): { fillRect: () => void } {
    return { fillRect: () => {} };
  }
}

// Controllable fake of the slice of the Mediabunny API used by encode.ts.
// Supports blocking source.add() (encoder backpressure) and injected failures,
// and records every output so tests can assert cancellation and resource release.
const mb = vi.hoisted(() => {
  const state = {
    outputs: [] as Array<{
      state: 'pending' | 'started' | 'canceled' | 'finalized';
      frames: number;
      addedAfterCancel: number;
      startedAt: number;
      canceledAt: number | null;
      finalizedAt: number | null;
      addBlocker: (() => void) | null;
      addWaiting: boolean;
      addFailure: Error | null;
      finalizeFailure: Error | null;
      startFailure: Error | null;
      /** Test gate: awaited after each delivered frame, letting tests park this encode loop. */
      frameGate: null | ((frames: number) => Promise<void> | void);
    }>,
    failNextStart: null as Error | null,
    /** Test hook: called with each newly created output info so tests can install frame gates. */
    onOutput: null as null | ((info: unknown) => void),
  };

  class BufferTarget {
    buffer: Uint8Array | null = null;
  }
  class Mp4OutputFormat {
    constructor(public opts: unknown) {}
  }
  class FakeOutput {
    target = new BufferTarget();
    source: FakeCanvasSource | null = null;
    info = (() => {
      const info = {
        state: 'pending' as 'pending' | 'started' | 'canceled' | 'finalized',
        frames: 0,
        addedAfterCancel: 0,
        startedAt: 0,
        canceledAt: null as number | null,
        finalizedAt: null as number | null,
        addBlocker: null as (() => void) | null,
        addWaiting: false,
        addFailure: null as Error | null,
        finalizeFailure: null as Error | null,
        startFailure: null as Error | null,
        frameGate: null as null | ((frames: number) => Promise<void> | void),
      };
      state.outputs.push(info);
      state.onOutput?.(info);
      return info;
    })();

    addVideoTrack(source: FakeCanvasSource): void {
      this.source = source;
      source.attach(this);
    }

    async start(): Promise<void> {
      if (this.info.startFailure ?? state.failNextStart) {
        await this.cancel();
        throw (this.info.startFailure ?? state.failNextStart)!;
      }
      if (this.info.state === 'canceled') throw new Error('Output has been canceled.');
      this.info.state = 'started';
      this.info.startedAt = state.outputs.length;
    }

    async cancel(): Promise<void> {
      if (this.info.state === 'canceled') return; // idempotent, like the real Output
      if (this.info.state === 'finalized') return;
      this.info.state = 'canceled';
      this.info.canceledAt = state.outputs.length;
      this.info.addBlocker?.(); // release any backpressure wait so the loop observes the abort
      this.info.addBlocker = null;
    }

    async finalize(): Promise<void> {
      if (this.info.state === 'canceled') throw new Error('Cannot finalize after canceling.');
      if (this.info.finalizeFailure) throw this.info.finalizeFailure;
      this.info.state = 'finalized';
      this.info.finalizedAt = state.outputs.length;
      this.target.buffer = new Uint8Array([1, 2, 3, 4]);
    }
  }

  class FakeCanvasSource {
    private output: FakeOutput | null = null;
    constructor(public canvas: unknown, public config: unknown) {
      if (!(canvas instanceof FakeOffscreenCanvas)) throw new TypeError('canvas must be a canvas');
    }
    attach(output: FakeOutput): void {
      this.output = output;
    }
    async add(): Promise<void> {
      const info = this.output!.info;
      // Guard at entry: calling add() on a canceled output means a frame was sent
      // to a canceled encoder — the code under test must never do this.
      if (info.state === 'canceled') {
        info.addedAfterCancel++;
        throw new Error('Output has been canceled.');
      }
      if (info.addFailure) throw info.addFailure;
      if (info.addBlocker) {
        info.addWaiting = true;
        await new Promise<void>((resolve) => (info.addBlocker = resolve));
        info.addWaiting = false;
      }
      // The output may have been canceled while this add() was parked on backpressure.
      // Rejecting here mirrors the real encoder wrapper; the add had already started.
      const stateAfterWait: string = info.state;
      if (stateAfterWait === 'canceled') throw new Error('Output has been canceled.');
      info.frames++;
      await info.frameGate?.(info.frames);
    }
  }

  const canEncodeVideo = vi.fn(async () => true);
  const QUALITY_MEDIUM = 'medium';

  return { state, BufferTarget, Mp4OutputFormat, FakeOutput, FakeCanvasSource, canEncodeVideo, QUALITY_MEDIUM };
});

vi.mock('mediabunny', () => ({
  BufferTarget: mb.BufferTarget,
  Mp4OutputFormat: mb.Mp4OutputFormat,
  Output: mb.FakeOutput,
  CanvasSource: mb.FakeCanvasSource,
  canEncodeVideo: mb.canEncodeVideo,
  QUALITY_MEDIUM: mb.QUALITY_MEDIUM,
}));

// renderFrame draws into the fake canvas; we only need it to not crash.
vi.mock('../render/renderFrame', () => ({ renderFrame: vi.fn(() => {}) }));

import { generateTimeline } from '../timeline';
import { UnsupportedError } from './errors';
import { encodeMp4 } from './encode';

const timeline = generateTimeline({ text: 'hello there', mode: 'normal', seed: 1, lang: 'en' });
const baseOpts = { width: 720, height: 720, fps: 30, watermark: 'test' };

let realOffscreenCanvas: typeof OffscreenCanvas | undefined;
let realVideoEncoder: typeof VideoEncoder | undefined;

beforeAll(() => {
  realOffscreenCanvas = globalThis.OffscreenCanvas;
  realVideoEncoder = globalThis.VideoEncoder;
  // @ts-expect-error test polyfill
  globalThis.OffscreenCanvas = FakeOffscreenCanvas;
  // @ts-expect-error presence is all canEncodeMp4 checks before canEncodeVideo()
  globalThis.VideoEncoder = class {};
});

afterAll(() => {
  if (realOffscreenCanvas) globalThis.OffscreenCanvas = realOffscreenCanvas;
  else delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
  if (realVideoEncoder) globalThis.VideoEncoder = realVideoEncoder;
  else delete (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
});

beforeEach(() => {
  mb.state.outputs.length = 0;
  mb.state.failNextStart = null;
  mb.state.onOutput = null;
  mb.canEncodeVideo.mockClear();
});

/**
 * Parks the encode loop of the next created output right after `frames` frames have been
 * delivered. Resolves once the loop has reached the gate; it stays blocked until `release()`.
 */
function parkAfterFrames(frames: number): { parked: Promise<void>; release: () => void } {
  let release: () => void = () => {};
  const parked = new Promise<void>((resolve) => {
    mb.state.onOutput = (raw) => {
      const info = raw as (typeof mb.state.outputs)[number];
      info.frameGate = (delivered) => {
        if (delivered !== frames) return;
        resolve();
        return new Promise<void>((r) => (release = r));
      };
    };
  });
  return { parked, release: () => release() };
}

describe('encodeMp4 normal path', () => {
  it('encodes every frame, reports monotonic progress to 100% and returns an MP4 blob', async () => {
    const progress: number[] = [];
    const blob = await encodeMp4(timeline, { ...baseOpts, onProgress: (p) => progress.push(p) });

    expect(blob.type).toBe('video/mp4');
    expect(blob.size).toBeGreaterThan(0);
    const frameCount = Math.ceil(timeline.duration * baseOpts.fps);
    expect(mb.state.outputs).toHaveLength(1);
    expect(mb.state.outputs[0]!.frames).toBe(frameCount);
    expect(mb.state.outputs[0]!.state).toBe('finalized');
    expect(progress).toHaveLength(frameCount);
    expect(progress.every((p, i) => i === 0 || p >= progress[i - 1]!)).toBe(true);
    expect(progress.at(-1)).toBe(1);
  });
});

describe('encodeMp4 cancellation', () => {
  it('rejects with AbortError before starting when already aborted, without creating an output', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(encodeMp4(timeline, { ...baseOpts, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(mb.state.outputs).toHaveLength(0);
  });

  it('cancels and releases the output mid-run and never sends another frame', async () => {
    const controller = new AbortController();
    const gate = parkAfterFrames(3);
    const promise = encodeMp4(timeline, { ...baseOpts, signal: controller.signal });
    await gate.parked;

    // Abort while the loop is parked after frame 3; the signal listener cancels the
    // output even though the encode loop itself is blocked.
    controller.abort();
    gate.release();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    const info = mb.state.outputs[0]!;
    expect(info.state).toBe('canceled');
    expect(info.canceledAt).not.toBeNull();
    expect(info.frames).toBe(3); // the loop was parked; no further frame went in
    expect(info.addedAfterCancel).toBe(0);
    expect(info.finalizedAt).toBeNull();
  });

  it('aborts while awaiting encoder backpressure: output is canceled and the wait is released', async () => {
    const controller = new AbortController();
    const gate = parkAfterFrames(2);
    const promise = encodeMp4(timeline, { ...baseOpts, signal: controller.signal });
    await gate.parked;
    // The next add() blocks on encoder backpressure.
    mb.state.outputs[0]!.addBlocker = () => {};
    gate.release();

    // Wait until the loop is parked inside the blocked add(), then abort.
    await vi.waitFor(() => expect(mb.state.outputs[0]!.addWaiting).toBe(true));
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(mb.state.outputs[0]!.state).toBe('canceled');
    expect(mb.state.outputs[0]!.addedAfterCancel).toBe(0);
  });

  it('a run whose abort lands in the finalization window never resolves with a blob', async () => {
    const controller = new AbortController();
    // The abort fires with the last progress event, right around/after finalize() settles.
    const promise = encodeMp4(timeline, {
      ...baseOpts,
      signal: controller.signal,
      onProgress: (p) => {
        if (p === 1) controller.abort();
      },
    });
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('encodeMp4 failures release resources', () => {
  it('cancels the output when a frame add rejects (encoder error)', async () => {
    const boom = new Error('encoder exploded');
    const gate = parkAfterFrames(2);
    const promise = encodeMp4(timeline, baseOpts);
    await gate.parked;
    mb.state.outputs[0]!.addFailure = boom;
    gate.release();
    await expect(promise).rejects.toBe(boom);
    expect(mb.state.outputs[0]!.state).toBe('canceled');
  });

  it('cancels the output when finalization fails and rethrows the error', async () => {
    const boom = new Error('muxer failed');
    const gate = parkAfterFrames(Math.ceil(timeline.duration * baseOpts.fps) - 1);
    const promise = encodeMp4(timeline, baseOpts);
    await gate.parked;
    mb.state.outputs[0]!.finalizeFailure = boom;
    gate.release();
    await expect(promise).rejects.toBe(boom);
    expect(mb.state.outputs[0]!.state).toBe('canceled');
  });

  it('start failure surfaces and leaves no live output', async () => {
    mb.state.failNextStart = new Error('start failed');
    await expect(encodeMp4(timeline, baseOpts)).rejects.toThrow('start failed');
    expect(mb.state.outputs[0]!.state).toBe('canceled');
  });

  it('throws UnsupportedError without an output when the device has no H.264 encoder', async () => {
    mb.canEncodeVideo.mockImplementationOnce(async () => false);
    await expect(encodeMp4(timeline, baseOpts)).rejects.toBeInstanceOf(UnsupportedError);
    expect(mb.state.outputs).toHaveLength(0);
  });
});

describe('concurrent encode runs', () => {
  it('a canceled run cannot poison a second run started while it is still in flight', async () => {
    const frameCount = Math.ceil(timeline.duration * baseOpts.fps);
    const firstController = new AbortController();
    const firstProgress = vi.fn();
    const firstGate = parkAfterFrames(3);
    const first = encodeMp4(timeline, { ...baseOpts, onProgress: firstProgress, signal: firstController.signal });
    await firstGate.parked;

    // Second run starts before the first one has settled; give it its own frame gate.
    const secondGate = parkAfterFrames(2);
    const secondProgress: number[] = [];
    const second = encodeMp4(timeline, { ...baseOpts, onProgress: (p) => secondProgress.push(p) });
    await secondGate.parked;
    expect(mb.state.outputs).toHaveLength(2);
    firstController.abort();
    firstGate.release();
    secondGate.release();

    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const blob = await second;

    expect(mb.state.outputs[0]!.state).toBe('canceled');
    expect(mb.state.outputs[1]!.state).toBe('finalized');
    expect(blob.type).toBe('video/mp4');
    expect(secondProgress.at(-1)).toBe(1);
    // First run's output stopped taking frames; the second has its own full frame set.
    expect(mb.state.outputs[0]!.frames).toBe(3);
    expect(mb.state.outputs[0]!.addedAfterCancel).toBe(0);
    expect(mb.state.outputs[1]!.frames).toBe(frameCount);
  });
});
