import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorkerRendererService, type WorkerRendererServiceScope } from '../../../../../src/platform/gpu/worker/service';
import { createWorkerMessage, WorkerMessageType, WorkerResponseType } from '../../../../../src/platform/gpu/worker/protocol';
import type { RenderPreset } from '../../../../../src/platform/gpu/domain/types';

const defaultPreset = {
  id: 'vibrant',
  name: 'Vibrant',
  description: 'Brightened color and contrast',
  upscale: { enabled: true },
  unsharp: {
    enabled: false,
    strength: 0,
    radius: 1.0,
    threshold: 0.2
  },
  color: {
    enabled: true,
    gamma: 1.0,
    saturation: 1.0,
    greenBias: 0,
    brightness: 1.4,
    contrast: 1.0
  },
  crt: {
    enabled: false,
    scanlineStrength: 0,
    pixelMaskStrength: 0,
    bloomStrength: 0,
    curvature: 0,
    vignetteStrength: 0
  }
} as unknown as RenderPreset;

const { mockCreateGpuRenderer, mockResolvePreset } = vi.hoisted(() => {
  return {
    mockCreateGpuRenderer: vi.fn(),
    mockResolvePreset: vi.fn()
  };
});

vi.mock('../../../../../src/platform/gpu/application/renderer.service', () => ({
  createGpuRenderer: mockCreateGpuRenderer
}));

vi.mock('../../../../../src/platform/gpu/application/catalog', () => ({
  resolvePreset: mockResolvePreset
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type FakeRenderer = {
  backend: 'webgpu';
  renderFrame: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  captureFrame: ReturnType<typeof vi.fn>;
  getStats: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  setPreset: ReturnType<typeof vi.fn>;
  setBrightness: ReturnType<typeof vi.fn>;
  disposeDeferred: Deferred<void>;
};

function createFakeRenderer(captureBitmaps: ImageBitmap[] = [], holdDispose = false): FakeRenderer {
  const disposeDeferred = createDeferred<void>();
  if (!holdDispose) {
    // Default behavior matches a healthy pipeline: disposal settles on its own.
    Promise.resolve().then(() => disposeDeferred.resolve());
  }
  let captureIndex = 0;
  return {
    backend: 'webgpu',
    renderFrame: vi.fn(),
    resize: vi.fn(),
    captureFrame: vi.fn(async () => {
      const bitmap = captureBitmaps[captureIndex] ?? createBitmap(`capture-${captureIndex}`);
      captureIndex += 1;
      return bitmap;
    }),
    getStats: vi.fn(() => ({
      fps: 0,
      frameTime: 1,
      framesRendered: 0,
      framesDropped: 0
    })),
    dispose: vi.fn(() => disposeDeferred.promise),
    setPreset: vi.fn(),
    setBrightness: vi.fn(),
    disposeDeferred
  };
}

function createBitmap(id = 'frame'): ImageBitmap {
  return {
    id,
    close: vi.fn()
  } as unknown as ImageBitmap;
}

function configPayload() {
  return {
    nativeWidth: 160,
    nativeHeight: 144,
    targetWidth: 640,
    targetHeight: 576,
    scaleFactor: 4,
    backend: 'webgpu' as const,
    presetId: 'vibrant'
  };
}

function createCanvasFixture() {
  return {
    width: 1,
    height: 1,
    getContext: vi.fn()
  } as unknown as OffscreenCanvas;
}

function createWorkerScopeHarness() {
  const postedMessages: Array<{ message: unknown; transfer: Transferable[] | undefined }> = [];
  const scope: WorkerRendererServiceScope = {
    onmessage: null,
    postMessage: vi.fn((message: unknown, transfer?: Transferable[]) => {
      postedMessages.push({ message, transfer });
    }),
    close: vi.fn()
  };

  startWorkerRendererService(scope);

  return {
    scope,
    postedMessages,
    closeMock: scope.close as ReturnType<typeof vi.fn>
  };
}

// Awaits full settlement of the dispatched job (and anything queued ahead).
async function dispatch(scope: WorkerRendererServiceScope, message: unknown): Promise<void> {
  const result = scope.onmessage?.({ data: message } as MessageEvent<unknown>);
  if (result && typeof result.then === 'function') {
    await result;
  }
}

// Dispatches without awaiting: used to interleave messages while an async
// lifecycle operation (init/release/destroy) is still in flight.
function dispatchNow(scope: WorkerRendererServiceScope, message: unknown): void {
  void scope.onmessage?.({ data: message } as MessageEvent<unknown>);
}

function initMessage(canvas: OffscreenCanvas) {
  return createWorkerMessage(WorkerMessageType.INIT, {
    canvas,
    config: configPayload()
  });
}

function responseTypes(harness: ReturnType<typeof createWorkerScopeHarness>): string[] {
  return harness.postedMessages.map((entry) => (entry.message as { type: string }).type);
}

describe('worker renderer service state machine', () => {
  beforeEach(() => {
    mockResolvePreset.mockReturnValue(defaultPreset);
  });

  it('returns to uninitialized after a failed initialization and a retry initializes successfully', async () => {
    const harness = createWorkerScopeHarness();
    const firstRenderer = createFakeRenderer();
    const retryRenderer = createFakeRenderer();

    // First initialization fails while creating the pipeline.
    mockCreateGpuRenderer.mockRejectedValueOnce(new Error('gpu unavailable'));
    await dispatch(harness.scope, initMessage(createCanvasFixture()));

    expect(responseTypes(harness)).toEqual([
      WorkerResponseType.ERROR
    ]);
    expect(harness.postedMessages[0].message).toMatchObject({
      type: WorkerResponseType.ERROR,
      payload: { code: 'INIT_FAILED', message: 'gpu unavailable' }
    });

    // The failed initialization leaves no half-initialized renderer behind.
    // Capture requests get a deterministic NO_RENDERER error instead of stale data.
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE));

    expect(harness.postedMessages.slice(1)).toHaveLength(2);
    for (const entry of harness.postedMessages.slice(1)) {
      expect(entry.message).toMatchObject({
        type: WorkerResponseType.ERROR,
        payload: { code: 'NO_RENDERER' }
      });
    }

    // Retry on the same retained canvas succeeds and yields a usable renderer.
    mockCreateGpuRenderer.mockResolvedValueOnce(retryRenderer);
    await dispatch(harness.scope, initMessage(createCanvasFixture()));

    expect(mockCreateGpuRenderer).toHaveBeenCalledTimes(2);
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.READY,
      payload: { backend: 'webgpu' }
    });

    // The retried renderer really renders.
    const frame = createBitmap();
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: frame })
    );
    expect(retryRenderer.renderFrame).toHaveBeenCalledWith(frame);
    expect(firstRenderer.dispose).not.toHaveBeenCalled();
    expect(frame.close).toHaveBeenCalled();
  });

  it('answers capture and release deterministically while initialization is in progress', async () => {
    const harness = createWorkerScopeHarness();
    const initDeferred = createDeferred<FakeRenderer>();
    mockCreateGpuRenderer.mockImplementationOnce(() => initDeferred.promise);
    const renderer = createFakeRenderer();

    // A frame sent before any initialization is dropped with its bitmap closed.
    const droppedFrame = createBitmap('dropped-before-ready');
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: droppedFrame })
    );
    expect(droppedFrame.close).toHaveBeenCalledTimes(1);
    expect(renderer.renderFrame).not.toHaveBeenCalled();

    // Start initialization but do not settle it yet.
    const initSettlement = dispatch(harness.scope, initMessage(createCanvasFixture()));

    // Interleave capture-related messages and a release during the init.
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE));
    const releaseDuringInit = (async () => {
      const pending = harness.scope.onmessage?.({
        data: createWorkerMessage(WorkerMessageType.RELEASE)
      } as MessageEvent<unknown>);
      if (pending && typeof pending.then === 'function') {
        await pending;
      }
    })();

    // Now let the initialization complete.
    initDeferred.resolve(renderer);
    await initSettlement;
    await releaseDuringInit;

    // Both capture requests answered with NO_RENDERER while init was running.
    const captureErrors = harness.postedMessages.filter(
      (entry) =>
        (entry.message as { type: string }).type === WorkerResponseType.ERROR &&
        (entry.message as { payload?: { code?: string } }).payload?.code === 'NO_RENDERER'
    );
    expect(captureErrors).toHaveLength(2);

    // The release serialized behind the init tore the new renderer down.
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).toContain(WorkerResponseType.RELEASED);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.CAPTURE_READY);

    // After release the service is uninitialized again: no stale capture data.
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.ERROR,
      payload: { code: 'NO_RENDERER' }
    });
  });

  it('closes queued capture bitmaps when the renderer is released', async () => {
    const harness = createWorkerScopeHarness();
    const queuedBitmap = createBitmap('queued-capture');
    const renderer = createFakeRenderer([queuedBitmap]);
    mockCreateGpuRenderer.mockResolvedValueOnce(renderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE));
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: createBitmap('frame-1') })
    );

    // The frame produced a queued capture bitmap that has not been consumed yet.
    expect(renderer.captureFrame).toHaveBeenCalledTimes(1);
    expect(queuedBitmap.close).not.toHaveBeenCalled();

    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.RELEASE));

    expect(queuedBitmap.close).toHaveBeenCalledTimes(1);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).toContain(WorkerResponseType.RELEASED);

    // A capture after release cannot return the previous generation's bitmap.
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.ERROR,
      payload: { code: 'NO_RENDERER' }
    });
  });

  it('closes queued capture bitmaps when the renderer is re-initialized', async () => {
    const harness = createWorkerScopeHarness();
    const firstBitmap = createBitmap('first-generation');
    const secondBitmap = createBitmap('second-generation');
    const firstRenderer = createFakeRenderer([firstBitmap]);
    const secondRenderer = createFakeRenderer([secondBitmap]);
    mockCreateGpuRenderer
      .mockResolvedValueOnce(firstRenderer)
      .mockResolvedValueOnce(secondRenderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE));
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: createBitmap('frame-a') })
    );
    expect(firstBitmap.close).not.toHaveBeenCalled();

    // Re-initialization must dispose the old renderer and close its queued bitmap.
    await dispatch(harness.scope, initMessage(createCanvasFixture()));

    expect(firstRenderer.dispose).toHaveBeenCalledTimes(1);
    expect(firstBitmap.close).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness).filter((type) => type === WorkerResponseType.READY)).toHaveLength(2);

    // A capture on the new generation returns only the new bitmap, never the old.
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    const captureReady = harness.postedMessages.find(
      (entry) => (entry.message as { type: string }).type === WorkerResponseType.CAPTURE_READY
    );
    expect(captureReady?.message).toMatchObject({
      type: WorkerResponseType.CAPTURE_READY,
      payload: { bitmap: secondBitmap }
    });
    expect(firstBitmap.close).toHaveBeenCalledTimes(1);
  });

  it('does not keep a disposed renderer registered when re-initialization fails, and allows retrying', async () => {
    const harness = createWorkerScopeHarness();
    const firstRenderer = createFakeRenderer();
    const retryRenderer = createFakeRenderer();
    mockCreateGpuRenderer
      .mockResolvedValueOnce(firstRenderer)
      .mockRejectedValueOnce(new Error('device lost'))
      .mockResolvedValueOnce(retryRenderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    expect(responseTypes(harness)).toEqual([WorkerResponseType.READY]);

    // Re-initialization fails: the previous renderer must have been disposed
    // and must no longer be treated as usable.
    await dispatch(harness.scope, initMessage(createCanvasFixture()));

    expect(firstRenderer.dispose).toHaveBeenCalledTimes(1);
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.ERROR,
      payload: { code: 'INIT_FAILED' }
    });

    // Frames after the failed re-init are dropped instead of reaching the
    // disposed renderer, and captures get a deterministic error.
    const droppedFrame = createBitmap('after-failed-reinit');
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: droppedFrame })
    );
    expect(firstRenderer.renderFrame).not.toHaveBeenCalled();
    expect(droppedFrame.close).toHaveBeenCalledTimes(1);

    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.ERROR,
      payload: { code: 'NO_RENDERER' }
    });

    // Retrying initialization recovers a usable renderer.
    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.READY
    });

    const frame = createBitmap('recovered-frame');
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: frame })
    );
    expect(retryRenderer.renderFrame).toHaveBeenCalledWith(frame);
    expect(firstRenderer.renderFrame).not.toHaveBeenCalled();
  });

  it('treats a second release while uninitialized as idempotent and remains retryable', async () => {
    const harness = createWorkerScopeHarness();
    const renderer = createFakeRenderer();
    mockCreateGpuRenderer.mockResolvedValueOnce(renderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.RELEASE));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.RELEASE));

    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness).filter((type) => type === WorkerResponseType.RELEASED)).toHaveLength(2);

    // Still uninitialized: captures keep returning the deterministic error.
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.ERROR,
      payload: { code: 'NO_RENDERER' }
    });
  });

  it('stops rendering and responding to any messages after destroy', async () => {
    const harness = createWorkerScopeHarness();
    const renderer = createFakeRenderer();
    mockCreateGpuRenderer.mockResolvedValueOnce(renderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.DESTROY));

    expect(harness.postedMessages.at(-1)?.message).toMatchObject({
      type: WorkerResponseType.DESTROYED
    });
    expect(harness.closeMock).toHaveBeenCalledTimes(1);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);

    const messageCountAfterDestroy = harness.postedMessages.length;
    const lateFrame = createBitmap('late-frame');

    dispatchNow(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: lateFrame })
    );
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE));
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.RELEASE));
    dispatchNow(harness.scope, initMessage(createCanvasFixture()));
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.RESIZE, {
      width: 10,
      height: 10,
      scaleFactor: 1
    }));

    // Let every queued microtask settle.
    await Promise.resolve();
    await Promise.resolve();

    expect(renderer.renderFrame).not.toHaveBeenCalled();
    expect(harness.postedMessages).toHaveLength(messageCountAfterDestroy);
    expect(harness.closeMock).toHaveBeenCalledTimes(1);
    // Even dropped frames have their bitmaps closed deterministically.
    expect(lateFrame.close).toHaveBeenCalled();
  });

  it('renders no frames and sends no responses for messages queued while destroy is in flight', async () => {
    const harness = createWorkerScopeHarness();
    const renderer = createFakeRenderer([], true);
    mockCreateGpuRenderer.mockResolvedValueOnce(renderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));

    // Hold the destroy's renderer disposal open.
    const destroySettlement = dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.DESTROY)
    );

    const queuedFrame = createBitmap('queued-before-destroy-finished');
    dispatchNow(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: queuedFrame })
    );
    dispatchNow(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));

    renderer.disposeDeferred.resolve();
    await destroySettlement;

    expect(renderer.renderFrame).not.toHaveBeenCalled();
    expect(responseTypes(harness)).toEqual([
      WorkerResponseType.READY,
      WorkerResponseType.DESTROYED
    ]);
    expect(queuedFrame.close).toHaveBeenCalled();
    expect(harness.closeMock).toHaveBeenCalledTimes(1);
  });

  it('serializes a release arriving during an in-flight frame without rendering or answering afterwards', async () => {
    const harness = createWorkerScopeHarness();
    const queuedBitmap = createBitmap('queued-before-release');
    const renderer = createFakeRenderer([queuedBitmap]);
    mockCreateGpuRenderer.mockResolvedValueOnce(renderer);

    await dispatch(harness.scope, initMessage(createCanvasFixture()));
    await dispatch(harness.scope, createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE));

    // Produce and queue a capture bitmap on the first rendered frame.
    await dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: createBitmap('first-frame') })
    );
    expect(renderer.captureFrame).toHaveBeenCalledTimes(1);

    // Hold a second frame open and queue a release behind it; the queued
    // capture bitmap must survive the frame but be closed by the release.
    const frameDeferred = createDeferred<void>();
    renderer.renderFrame.mockImplementationOnce(() => {
      return frameDeferred.promise;
    });

    const frameSettlement = dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: createBitmap('held-frame') })
    );
    const releaseSettlement = dispatch(
      harness.scope,
      createWorkerMessage(WorkerMessageType.RELEASE)
    );

    // A capture queued behind the release resolves against the uninitialized
    // service, never against the renderer being torn down.
    let lateCaptureCode: string | undefined;
    const lateCapture = dispatch(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE))
      .then(() => {
        lateCaptureCode = (harness.postedMessages.at(-1)?.message as { payload?: { code?: string } })
          ?.payload?.code;
      });

    frameDeferred.resolve();
    await frameSettlement;
    await releaseSettlement;
    await lateCapture;

    // The renderer was disposed exactly once by the serialized release and the
    // queued capture bitmap was closed rather than leaked or returned late.
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(queuedBitmap.close).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).toContain(WorkerResponseType.RELEASED);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.CAPTURE_READY);
    expect(lateCaptureCode).toBe('NO_RENDERER');
  });
});
