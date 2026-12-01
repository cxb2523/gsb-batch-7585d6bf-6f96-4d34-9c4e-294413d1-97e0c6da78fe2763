import { resolvePreset } from '../application/catalog';
import { createGpuRenderer } from '../application/renderer.service';
import { detectWorkerGpuCapabilities } from '../infrastructure/capabilities.worker';
import type { RenderCanvas, RenderPipeline, RenderPreset, RenderStats } from '../domain/types';
import {
  WorkerMessageType,
  WorkerResponseType,
  createWorkerResponse,
  isValidWorkerMessage,
  isWorkerRenderBackend,
  type FramePayload,
  type InitPayload,
  type PresetPayload,
  type ResizePayload,
  type WorkerErrorPayload,
  type WorkerRenderBackend,
  type WorkerRendererConfig
} from './protocol';

export type WorkerRendererServiceScope = {
  onmessage: ((event: MessageEvent<unknown>) => void | Promise<void>) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  close(): void;
};

type WorkerServiceState =
  | 'uninitialized'
  | 'initializing'
  | 'ready'
  | 'releasing'
  | 'destroyed';

type WorkerRendererPipelineOptions = {
  canvas: RenderCanvas;
  backend?: WorkerRenderBackend;
  nativeSize: readonly [number, number];
  outputSize: readonly [number, number];
  preset?: RenderPreset;
};

type WorkerRendererPipeline = {
  backend: WorkerRenderBackend;
  render: (source: TexImageSource) => void;
  resize: (width: number, height: number) => void;
  captureFrame: () => Promise<ImageBitmap>;
  getStats: () => RenderStats;
  dispose: () => Promise<void>;
  setPreset: (preset: RenderPreset) => void;
  setBrightness: (value: number) => void;
};

type WorkerRenderer = {
  config: WorkerRendererConfig;
  pipeline: WorkerRendererPipeline;
  render(imageBitmap: ImageBitmap): void;
  setPreset(preset: RenderPreset): void;
  resize(width: number, height: number, scaleFactor: number): void;
  captureFrame(): Promise<ImageBitmap>;
  getStats(): {
    fps: number;
    frameTime: number;
    gpuTime?: number;
    uploadTime?: number;
  };
  release(): Promise<void>;
};

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function createWorkerRendererPipeline(
  options: WorkerRendererPipelineOptions
): Promise<WorkerRendererPipeline> {
  const [nativeWidth, nativeHeight] = options.nativeSize;
  const [outputWidth, outputHeight] = options.outputSize;

  options.canvas.width = outputWidth;
  options.canvas.height = outputHeight;

  const renderer = await createGpuRenderer({
    canvas: options.canvas,
    nativeWidth,
    nativeHeight,
    preferredBackend: options.backend,
    capabilities: detectWorkerGpuCapabilities(options.canvas, options.backend),
    allowCanvas2D: false,
    preset: options.preset
  }) as RenderPipeline;

  if (!isWorkerRenderBackend(renderer.backend)) {
    throw new Error(`Worker renderer resolved unsupported backend '${renderer.backend}'`);
  }

  return {
    backend: renderer.backend,
    render: (source: TexImageSource): void => {
      renderer.renderFrame(source);
    },
    resize: (width: number, height: number): void => {
      renderer.resize(width, height);
    },
    captureFrame: async (): Promise<ImageBitmap> => {
      return renderer.captureFrame();
    },
    getStats: (): RenderStats => {
      return renderer.getStats();
    },
    dispose: async (): Promise<void> => {
      await renderer.dispose();
    },
    setPreset: (preset: RenderPreset): void => {
      renderer.setPreset(preset);
    },
    setBrightness: (value: number): void => {
      renderer.setBrightness(value);
    }
  };
}

export function startWorkerRendererService(workerScope: WorkerRendererServiceScope): void {
  // Single source of truth for the renderer lifecycle. At any moment either a
  // usable renderer exists ('ready') or the service is explicitly in one of the
  // non-renderer states — never a half-initialized/disposed-but-registered one.
  let state: WorkerServiceState = 'uninitialized';
  let renderer: WorkerRenderer | null = null;
  let canvas: OffscreenCanvas | null = null;
  let frameCount = 0;
  let totalFrameTime = 0;
  let lastStatsTime = performance.now();
  let captureRequested = false;
  let captureFrame: ImageBitmap | null = null;
  let activePreset: RenderPreset | null = null;

  // Set synchronously when a DESTROY message is dispatched. Gates every further
  // message and every non-terminal response while queued jobs finish.
  let destroyRequested = false;

  // Serializes every message so initialization, frame rendering, capture,
  // release and destroy can never interleave. Each queued job runs only after
  // the previous one has fully settled.
  let messageQueue: Promise<void> = Promise.resolve();

  function isReady(): boolean {
    return state === 'ready' && renderer !== null && !destroyRequested;
  }

  // Responses posted after a destroy has been requested must never reach the
  // caller; the DESTROYED response itself is posted directly by handleDestroy.
  function postResponse(message: unknown, transfer?: Transferable[]): void {
    if (destroyRequested) {
      return;
    }
    workerScope.postMessage(message, transfer);
  }

  function postWorkerError(payload: WorkerErrorPayload): void {
    postResponse(createWorkerResponse(WorkerResponseType.ERROR, payload));
  }

  function enqueue(job: () => Promise<void> | void): Promise<void> {
    messageQueue = messageQueue
      .then(() => Promise.resolve().then(job))
      .catch(() => {
        // A failing job must never break the serialization chain; individual
        // handlers are responsible for their own error responses.
      });
    return messageQueue;
  }

  // Closes every queued-but-unconsumed capture bitmap and clears any pending
  // capture flag. Safe to call on release, destroy and re-initialization.
  function clearCaptureState(): void {
    captureRequested = false;
    if (captureFrame) {
      captureFrame.close();
      captureFrame = null;
    }
  }

  function resetStatsCounters(): void {
    frameCount = 0;
    totalFrameTime = 0;
    lastStatsTime = performance.now();
  }

  async function createRenderer(
    canvasToUse: OffscreenCanvas,
    config: WorkerRendererConfig,
    preset: RenderPreset
  ): Promise<WorkerRenderer> {
    const pipeline = await createWorkerRendererPipeline({
      canvas: canvasToUse,
      backend: config.backend,
      nativeSize: [config.nativeWidth, config.nativeHeight],
      outputSize: [config.targetWidth, config.targetHeight],
      preset
    });

    const workerRenderer: WorkerRenderer = {
      config,
      pipeline,
      render: (imageBitmap) => {
        workerRenderer.pipeline.render(imageBitmap);
      },
      setPreset: (nextPreset) => {
        activePreset = nextPreset;
        workerRenderer.pipeline.setPreset(nextPreset);
      },
      resize: (width, height, scaleFactor) => {
        workerRenderer.config.scaleFactor = scaleFactor;
        workerRenderer.pipeline.resize(width, height);
      },
      captureFrame: () => workerRenderer.pipeline.captureFrame(),
      getStats: () => workerRenderer.pipeline.getStats(),
      release: async () => {
        await workerRenderer.pipeline.dispose();
      }
    };

    return workerRenderer;
  }

  async function handleInit(payload: InitPayload): Promise<void> {
    if (destroyRequested) {
      return;
    }

    state = 'initializing';

    // Detach the previous renderer first so a failure can never leave a
    // disposed renderer registered as usable.
    const previousRenderer = renderer;
    renderer = null;
    // No frame from a previous generation may survive a re-initialization.
    clearCaptureState();

    try {
      const { canvas: offscreenCanvas, config } = payload;
      const canvasToUse = offscreenCanvas || canvas;
      if (!canvasToUse) {
        throw new Error('No canvas available for initialization');
      }
      if (offscreenCanvas) {
        canvas = offscreenCanvas;
      }

      if (previousRenderer) {
        await previousRenderer.release();
      }

      activePreset = null;
      const preset = resolvePreset(config.presetId);

      const nextRenderer = await createRenderer(canvasToUse, config, preset);

      // A destroy can be queued while the asynchronous initialization was in
      // flight. The freshly created renderer must be torn down and no READY
      // response may be sent.
      if (destroyRequested) {
        await nextRenderer.release().catch(() => undefined);
        renderer = null;
        return;
      }

      activePreset = preset;
      renderer = nextRenderer;
      resetStatsCounters();
      state = 'ready';

      postResponse(createWorkerResponse(WorkerResponseType.READY, {
        backend: nextRenderer.pipeline.backend
      }));
    } catch (error) {
      // Initialization failure always returns to a clean uninitialized state
      // with a retry path: the canvas is retained for a subsequent INIT and no
      // half-initialized renderer is left registered.
      renderer = null;
      state = destroyRequested ? 'destroyed' : 'uninitialized';
      postWorkerError({
        message: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
        code: 'INIT_FAILED'
      });
    }
  }

  async function handleFrame(payload: FramePayload): Promise<void> {
    const { imageBitmap } = payload;
    try {
      // Frames arriving while no usable renderer exists (uninitialized,
      // initializing, releasing) are safely ignored but their bitmap must
      // still be closed to avoid a resource leak.
      if (!isReady()) {
        return;
      }

      const activeRenderer = renderer;
      if (!activeRenderer) {
        return;
      }

      const frameStart = performance.now();
      activeRenderer.render(imageBitmap);

      if (captureRequested) {
        captureFrame = await activeRenderer.captureFrame();
        captureRequested = false;
      }

      const frameTime = performance.now() - frameStart;
      frameCount++;
      totalFrameTime += frameTime;
      maybePostStats();

      postResponse(createWorkerResponse(WorkerResponseType.FRAME_RENDERED));
    } catch (error) {
      postWorkerError({
        message: getErrorMessage(error),
        code: 'RENDER_FAILED'
      });
    } finally {
      imageBitmap?.close();
    }
  }

  function maybePostStats(): void {
    const activeRenderer = renderer;
    if (!activeRenderer || state !== 'ready') {
      return;
    }

    const now = performance.now();
    if (now - lastStatsTime < 1000) {
      return;
    }

    const stats = activeRenderer.getStats();
    const averageFrameTime = frameCount > 0
      ? totalFrameTime / frameCount
      : stats.frameTime;
    postResponse(createWorkerResponse(WorkerResponseType.STATS, {
      fps: frameCount,
      frameTime: Number(averageFrameTime.toFixed(2)),
      gpuTime: stats.gpuTime,
      uploadTime: stats.uploadTime
    }));
    frameCount = 0;
    totalFrameTime = 0;
    lastStatsTime = now;
  }

  function handleResize(payload: ResizePayload): void {
    if (!isReady()) return;
    const activeRenderer = renderer;
    if (!activeRenderer) {
      return;
    }

    try {
      const { width, height, scaleFactor } = payload;
      activeRenderer.resize(width, height, scaleFactor);

      if (canvas) {
        canvas.width = width;
        canvas.height = height;
      }
    } catch (error) {
      postWorkerError({
        message: getErrorMessage(error),
        code: 'RESIZE_FAILED'
      });
    }
  }

  function handleSetPreset(payload: PresetPayload): void {
    if (!isReady()) return;
    const activeRenderer = renderer;
    if (!activeRenderer) {
      return;
    }

    try {
      activeRenderer.setPreset(payload.preset);
      if (!activePreset) {
        activePreset = payload.preset;
      }
    } catch (error) {
      postWorkerError({
        message: getErrorMessage(error),
        code: 'PRESET_UPDATE_FAILED'
      });
    }
  }

  function handleSetBrightness(payload: { brightness: number }): void {
    if (!isReady()) return;
    const activeRenderer = renderer;
    if (!activeRenderer) {
      return;
    }

    try {
      activeRenderer.pipeline.setBrightness(payload.brightness);
    } catch (error) {
      postWorkerError({
        message: getErrorMessage(error),
        code: 'BRIGHTNESS_UPDATE_FAILED'
      });
    }
  }

  // Deterministic capture responses whenever there is no usable renderer:
  // uninitialized, initializing or releasing all report NO_RENDERER instead of
  // ever returning a frame belonging to a previous renderer generation.
  function noRendererCaptureError(): void {
    postWorkerError({
      message: 'Capture renderer not initialized',
      code: 'NO_RENDERER'
    });
  }

  function handleRequestCapture(): void {
    if (!isReady()) {
      noRendererCaptureError();
      return;
    }

    captureRequested = true;
    postResponse(createWorkerResponse(WorkerResponseType.CAPTURE_REQUESTED));
  }

  async function handleCapture(): Promise<void> {
    if (!isReady()) {
      noRendererCaptureError();
      return;
    }
    const activeRenderer = renderer;
    if (!activeRenderer) {
      noRendererCaptureError();
      return;
    }

    try {
      // A queued bitmap can only belong to the current renderer generation:
      // release, destroy and re-initialization close it via clearCaptureState.
      const queuedFrame = captureFrame;
      const frameToSend = queuedFrame ?? await activeRenderer.captureFrame();
      if (queuedFrame) {
        captureFrame = null;
      }

      postResponse(
        createWorkerResponse(WorkerResponseType.CAPTURE_READY, {
          bitmap: frameToSend
        }),
        [frameToSend]
      );
    } catch (error) {
      postWorkerError({
        message: `Failed to capture frame: ${getErrorMessage(error)}`,
        code: 'CAPTURE_FAILED'
      });
    }
  }

  async function handleRelease(): Promise<void> {
    if (destroyRequested) {
      return;
    }
    // When serialized behind an in-flight initialization, that initialization
    // has settled by the time this job starts.
    state = 'releasing';
    clearCaptureState();
    resetStatsCounters();

    const rendererToRelease = renderer;
    renderer = null;

    if (rendererToRelease) {
      try {
        await rendererToRelease.release();
      } catch (error) {
        postWorkerError({
          message: getErrorMessage(error),
          code: 'RELEASE_FAILED'
        });
      }
    }

    // A destroy may have been queued behind this release: the terminal job
    // owns the final response in that case.
    if (destroyRequested) {
      return;
    }
    state = 'uninitialized';
    postResponse(createWorkerResponse(WorkerResponseType.RELEASED));
  }

  async function handleDestroy(): Promise<void> {
    clearCaptureState();
    resetStatsCounters();

    const rendererToRelease = renderer;
    renderer = null;

    if (rendererToRelease) {
      try {
        await rendererToRelease.release();
      } catch (error) {
        workerScope.postMessage(createWorkerResponse(WorkerResponseType.ERROR, {
          message: getErrorMessage(error),
          code: 'DESTROY_FAILED'
        }));
      }
    }

    activePreset = null;
    canvas = null;
    state = 'destroyed';

    // The terminal response and close are posted directly: postResponse would
    // suppress them because destroyRequested is already set.
    workerScope.postMessage(createWorkerResponse(WorkerResponseType.DESTROYED));
    workerScope.close();
  }

  workerScope.onmessage = (event): Promise<void> | void => {
    // Once a destroy has been requested the worker is permanently silent:
    // later messages are neither rendered nor answered. Transferred frame
    // bitmaps are still closed deterministically.
    if (destroyRequested) {
      const lateMessage = event.data;
      if (
        isValidWorkerMessage(lateMessage) &&
        lateMessage.type === WorkerMessageType.FRAME
      ) {
        (lateMessage.payload as FramePayload).imageBitmap?.close();
      }
      return;
    }

    const message = event.data;
    if (!isValidWorkerMessage(message)) {
      return enqueue(() => {
        postWorkerError({
          message: 'Invalid message format',
          code: 'INVALID_MESSAGE'
        });
      });
    }

    const { type, payload } = message;
    switch (type) {
      case WorkerMessageType.INIT:
        return enqueue(() => handleInit(payload));
      case WorkerMessageType.FRAME:
        return enqueue(() => handleFrame(payload));
      case WorkerMessageType.RESIZE:
        return enqueue(() => handleResize(payload));
      case WorkerMessageType.SET_PRESET:
        return enqueue(() => handleSetPreset(payload));
      case WorkerMessageType.SET_BRIGHTNESS:
        return enqueue(() => handleSetBrightness(payload));
      case WorkerMessageType.REQUEST_CAPTURE:
        // Deterministic response at dispatch time when there is no usable
        // renderer, including while initialization is still in progress.
        if (!isReady()) {
          return enqueue(noRendererCaptureError);
        }
        return enqueue(handleRequestCapture);
      case WorkerMessageType.CAPTURE:
        if (!isReady()) {
          return enqueue(noRendererCaptureError);
        }
        return enqueue(handleCapture);
      case WorkerMessageType.RELEASE:
        return enqueue(handleRelease);
      case WorkerMessageType.DESTROY:
        // Mark the service terminal synchronously so any message arriving
        // after this one (while the destroy job is queued/in flight) is
        // dropped immediately; the destroy job itself still runs.
        destroyRequested = true;
        return enqueue(handleDestroy);
    }
  };
}
