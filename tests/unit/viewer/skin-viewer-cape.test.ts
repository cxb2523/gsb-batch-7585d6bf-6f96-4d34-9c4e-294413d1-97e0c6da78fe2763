/**
 * Cape texture / back-equipment async interleaving tests.
 *
 * These tests cover the last-intent-wins semantics of setCape():
 * - the latest setCape request wins and stale GPU textures / bitmaps are released
 * - setCape(null) followed by an in-flight setCape(url) never restores the cape
 * - back equipment explicitly chosen while a load is in flight is preserved
 * - auto-enabling the cape display happens only on the first successful load
 * - setSlim() keeps the loaded cape texture and back equipment
 * - async results arriving after dispose() are dropped without touching the renderer
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BufferUsage } from "@/core/renderer/types";
import type {
  DrawParams,
  IBuffer,
  IPipeline,
  IRenderer,
  ITexture,
  PipelineConfig,
  RendererOptions,
  TextureOptions,
} from "@/core/renderer/types";
import type { TextureSource } from "@/texture";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForCondition(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for test condition");
    }
    await flushMicrotasks();
  }
}

/**
 * Shared control surface for the mocked texture module. Every cape/skin load
 * can be parked on a deferred ImageBitmap, and every created GPU texture can
 * be parked on a deferred ITexture, so both async stages are controllable.
 */
const textureMocks = vi.hoisted(() => {
  interface MockBitmap {
    width: number;
    height: number;
    id: number;
    label: string;
    close: ReturnType<typeof vi.fn>;
  }
  interface LoadEntry {
    source: unknown;
    deferred: {
      promise: Promise<ImageBitmap>;
      resolve(value: ImageBitmap): void;
      reject(reason?: unknown): void;
    };
    /** Whether this load has already been resolved or rejected by the test. */
    settled: boolean;
  }
  const capeLoads: LoadEntry[] = [];
  const skinLoads: LoadEntry[] = [];
  const placeholderLoads: LoadEntry[] = [];
  const bitmaps: MockBitmap[] = [];
  let nextBitmapId = 1;

  function makeDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  return {
    capeLoads,
    skinLoads,
    placeholderLoads,
    bitmaps,
    deferred: makeDeferred,
    reset() {
      capeLoads.length = 0;
      skinLoads.length = 0;
      placeholderLoads.length = 0;
      bitmaps.length = 0;
      nextBitmapId = 1;
    },
    makeBitmap(label: string): MockBitmap {
      const bitmap: MockBitmap = {
        width: 64,
        height: 64,
        close: vi.fn(),
        id: nextBitmapId++,
        label,
      };
      bitmaps.push(bitmap);
      return bitmap;
    },
  };
});

vi.mock("@/texture", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/texture")>();
  return {
    ...actual,
    loadCapeTexture: vi.fn((source: TextureSource) => {
      const entry = {
        source,
        deferred: textureMocks.deferred<ImageBitmap>(),
        settled: false,
      };
      textureMocks.capeLoads.push(entry);
      return entry.deferred.promise;
    }),
    loadSkinTexture: vi.fn((source: TextureSource) => {
      const entry = {
        source,
        deferred: textureMocks.deferred<ImageBitmap>(),
        settled: false,
      };
      textureMocks.skinLoads.push(entry);
      return entry.deferred.promise;
    }),
    createPlaceholderTexture: vi.fn(() => {
      const entry = {
        source: "placeholder",
        deferred: textureMocks.deferred<ImageBitmap>(),
        settled: false,
      };
      textureMocks.placeholderLoads.push(entry);
      return entry.deferred.promise;
    }),
  };
});

// Imported dynamically (and only once) so the vi.mock("@/texture") factory is
// guaranteed to be registered before SkinViewer evaluates its texture imports.
let createSkinViewer: (typeof import("@/viewer/SkinViewer"))["createSkinViewer"];
let use: (typeof import("@/core/renderer/registry"))["use"];

beforeAll(async () => {
  ({ createSkinViewer } = await import("@/viewer/SkinViewer"));
  ({ use } = await import("@/core/renderer/registry"));
});

function createReadyImage(width = 64, height = 64): HTMLImageElement {
  const image = document.createElement("img");
  Object.defineProperties(image, {
    complete: { value: true },
    width: { value: width },
    height: { value: height },
  });
  return image;
}

class MockBuffer implements IBuffer {
  readonly id: number;
  readonly size: number;
  readonly usage: BufferUsage;
  readonly dispose = vi.fn();
  readonly update = vi.fn();

  constructor(id: number, usage: BufferUsage, data: ArrayBufferView) {
    this.id = id;
    this.usage = usage;
    this.size = data.byteLength;
  }
}

class MockPipeline implements IPipeline {
  readonly dispose = vi.fn();

  constructor(readonly id: number) {}
}

class MockTexture implements ITexture {
  readonly width = 64;
  readonly height = 64;
  readonly update = vi.fn();
  readonly dispose = vi.fn();

  constructor(
    readonly id: number,
    readonly source: TexImageSource,
  ) {}
}

class MockRenderer implements IRenderer {
  readonly backend = "webgl" as const;
  readonly pixelRatio = 1;
  width = 300;
  height = 150;
  readonly createTextureCalls: TexImageSource[] = [];
  readonly drawCalls: DrawParams[] = [];
  readonly createdTextures: MockTexture[] = [];
  readonly createdBuffers: { buffer: MockBuffer; usage: BufferUsage }[] = [];
  readonly dispose = vi.fn();
  readonly beginFrame = vi.fn();
  readonly clear = vi.fn();
  readonly endFrame = vi.fn();

  private nextResourceId = 1;
  private textureResults: (Deferred<ITexture> | Error)[] = [];

  constructor(readonly canvas: HTMLCanvasElement) {}

  queueTextureResult(result: Deferred<ITexture> | Error): void {
    this.textureResults.push(result);
  }

  createBuffer(usage: BufferUsage, data: ArrayBufferView): IBuffer {
    const buffer = new MockBuffer(this.nextResourceId++, usage, data);
    this.createdBuffers.push({ buffer, usage });
    return buffer;
  }

  async createTexture(source: TexImageSource, _options?: TextureOptions): Promise<ITexture> {
    this.createTextureCalls.push(source);
    const result = this.textureResults.shift();
    if (result instanceof Error) {
      throw result;
    }
    if (result) {
      return result.promise;
    }
    const texture = new MockTexture(this.nextResourceId++, source);
    this.createdTextures.push(texture);
    return texture;
  }

  createPipeline(_config: PipelineConfig): IPipeline {
    return new MockPipeline(this.nextResourceId++);
  }

  draw(params: DrawParams): void {
    this.drawCalls.push(params);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }
}

let lastRenderer: MockRenderer | null = null;

function registerMockRenderer(): void {
  use({
    type: "renderer",
    backend: "webgl",
    createRenderer: (options: RendererOptions) => {
      lastRenderer = new MockRenderer(options.canvas);
      return lastRenderer;
    },
    shaders: {
      vertex: "void main() {}",
      fragment: "void main() {}",
    },
  });
}

function getLastRenderer(): MockRenderer {
  if (!lastRenderer) {
    throw new Error("Mock renderer was not created");
  }
  return lastRenderer;
}

/** Resolve a single mocked bitmap load and mark it as settled. */
function resolveEntry(
  entry: {
    settled: boolean;
    deferred: { resolve(value: ImageBitmap): void };
  },
  bitmap: ImageBitmap,
): void {
  if (entry.settled) return;
  entry.settled = true;
  entry.deferred.resolve(bitmap);
}

/** Reject a single mocked bitmap load and mark it as settled. */
function rejectEntry(
  entry: {
    settled: boolean;
    deferred: { reject(reason?: unknown): void };
  },
  reason: unknown,
): void {
  if (entry.settled) return;
  entry.settled = true;
  entry.deferred.reject(reason);
}

/** Resolve every still-pending mocked skin/cape/placeholder bitmap load. */
function resolveAllBitmapLoads(): void {
  for (const entry of textureMocks.placeholderLoads) {
    resolveEntry(entry, textureMocks.makeBitmap("placeholder") as unknown as ImageBitmap);
  }
  for (const entry of textureMocks.skinLoads) {
    resolveEntry(entry, textureMocks.makeBitmap("skin") as unknown as ImageBitmap);
  }
  for (const entry of textureMocks.capeLoads) {
    resolveEntry(entry, textureMocks.makeBitmap("cape") as unknown as ImageBitmap);
  }
}

beforeEach(() => {
  textureMocks.reset();
  lastRenderer = null;
  registerMockRenderer();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Create a viewer whose initial placeholder skin load is resolved immediately.
 * Cape loads are never auto-resolved here; tests drive them explicitly.
 */
async function createViewer(
  options: {
    cape?: TextureSource;
    backEquipment?: "cape" | "elytra" | "none";
  } = {},
): Promise<{
  viewer: Awaited<ReturnType<typeof createSkinViewer>>;
  renderer: MockRenderer;
}> {
  const viewerPromise = createSkinViewer({
    canvas: document.createElement("canvas"),
    preferredBackend: "webgl",
    ...options,
  });
  await waitForCondition(
    () =>
      textureMocks.skinLoads.length > 0 ||
      textureMocks.placeholderLoads.length > 0 ||
      textureMocks.capeLoads.length > 0,
  );
  resolveAllBitmapLoads();
  const viewer = await viewerPromise;
  const renderer = getLastRenderer();
  return { viewer, renderer };
}

/**
 * Override the renderer's createTexture() after viewer setup so that every
 * subsequent GPU texture creation parks on an independently controllable
 * deferred. Returns the list of stages (one per post-setup createTexture call).
 * This avoids the FIFO queue mismatch of the default mock when several requests
 * interleave.
 */
function installControllableGpuTextures(renderer: MockRenderer): {
  stages: Deferred<ITexture>[];
} {
  const stages: Deferred<ITexture>[] = [];
  // All viewer-setup texture creation has already happened, so every call after
  // this override is installed belongs to a runtime setSkin()/setCape() request.
  renderer.createTexture = vi.fn(async (source: TexImageSource) => {
    const stage = deferred<ITexture>();
    stages.push(stage);
    renderer.createTextureCalls.push(source);
    return stage.promise;
  });
  return { stages };
}

/**
 * Collect the cape/elytra draw calls from the accumulated draw log.
 *
 * Each render issues many part draws (head, body, arms, legs, ...) sharing one
 * bind group, plus at most one cape/elytra draw using a distinct bind group.
 * Identify the skin bind group as the most frequently used one and treat every
 * draw with a different bind group as a back-equipment draw.
 */
function capeDraws(renderer: MockRenderer): DrawParams[] {
  const groupFrequency = new Map<DrawParams["bindGroup"], number>();
  for (const call of renderer.drawCalls) {
    groupFrequency.set(call.bindGroup, (groupFrequency.get(call.bindGroup) ?? 0) + 1);
  }
  let skinGroup: DrawParams["bindGroup"] | null = null;
  let highest = 0;
  for (const [group, count] of groupFrequency) {
    if (count > highest) {
      highest = count;
      skinGroup = group;
    }
  }
  return renderer.drawCalls.filter((call) => call.bindGroup !== skinGroup);
}

describe("setCape normal path", () => {
  it("auto-enables the cape on the first successful runtime load", async () => {
    const { viewer, renderer } = await createViewer();
    expect(viewer.backEquipment).toBe("none");

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await update;

    expect(viewer.backEquipment).toBe("cape");
    const capeTexture = renderer.createdTextures.at(-1)!;
    viewer.render();
    const draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(capeTexture);

    viewer.dispose();
  });

  it("renders the latest texture when several capes are set in sequence", async () => {
    const { viewer, renderer } = await createViewer();

    const first = viewer.setCape(createReadyImage());
    const second = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 2);
    resolveAllBitmapLoads();
    await Promise.all([first, second]);

    const latestTexture = renderer.createdTextures.at(-1)!;
    viewer.render();
    const draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(latestTexture);
    expect(viewer.backEquipment).toBe("cape");

    viewer.dispose();
  });

  it("keeps rendering the newest cape across skin and cape swaps without leaking textures", async () => {
    const { viewer, renderer } = await createViewer();

    const capeA = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await capeA;
    const capeTextureA = renderer.createdTextures.at(-1)!;

    const skinUpdate = viewer.setSkin(createReadyImage());
    const capeB = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.skinLoads.length === 1);
    await waitForCondition(() => textureMocks.capeLoads.length === 2);
    resolveAllBitmapLoads();
    await Promise.all([skinUpdate, capeB]);
    // The most recently created GPU texture is the second cape texture.
    const capeTextures = renderer.createdTextures.filter((t) => t !== capeTextureA);
    const capeTextureB = capeTextures.at(-1)!;

    expect(capeTextureA.dispose).toHaveBeenCalledTimes(1);
    expect(capeTextureB.dispose).not.toHaveBeenCalled();

    viewer.render();
    const draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(capeTextureB);

    viewer.dispose();
  });
});

describe("setCape / back-equipment intent preservation", () => {
  it("keeps elytra explicitly chosen while a cape load is in flight", async () => {
    const { viewer, renderer } = await createViewer();

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    viewer.setBackEquipment("elytra");
    expect(viewer.backEquipment).toBe("elytra");

    resolveAllBitmapLoads();
    await update;

    expect(viewer.backEquipment).toBe("elytra");
    const capeTexture = renderer.createdTextures.at(-1)!;
    viewer.render();
    const draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    // During setup, the last two index buffers are the dedicated cape and
    // elytra index buffers respectively; elytra rendering must use the latter.
    const indexBuffers = renderer.createdBuffers
      .filter((entry) => entry.usage === BufferUsage.Index)
      .map((entry) => entry.buffer);
    const capeIndexBuffer = indexBuffers.at(-2)!;
    const elytraIndexBuffer = indexBuffers.at(-1)!;
    expect(draws[0]!.indexBuffer).toBe(elytraIndexBuffer);
    expect(draws[0]!.indexBuffer).not.toBe(capeIndexBuffer);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(capeTexture);

    viewer.dispose();
  });

  it("keeps an explicit none choice made while a cape load is in flight", async () => {
    const { viewer, renderer } = await createViewer();

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    viewer.setBackEquipment("none");

    resolveAllBitmapLoads();
    await update;

    expect(viewer.backEquipment).toBe("none");
    viewer.render();
    expect(capeDraws(renderer)).toHaveLength(0);

    viewer.dispose();
  });

  it("does not re-enable the cape on later loads once the user picks none", async () => {
    const { viewer, renderer } = await createViewer();

    const first = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await first;
    expect(viewer.backEquipment).toBe("cape");

    viewer.setBackEquipment("none");

    const second = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 2);
    resolveAllBitmapLoads();
    await second;

    expect(viewer.backEquipment).toBe("none");
    viewer.render();
    expect(capeDraws(renderer)).toHaveLength(0);

    viewer.dispose();
  });

  it("respects an explicit backEquipment option when later setCape loads resolve", async () => {
    const { viewer, renderer } = await createViewer({ backEquipment: "none" });
    expect(viewer.backEquipment).toBe("none");

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await update;

    expect(viewer.backEquipment).toBe("none");
    viewer.render();
    expect(capeDraws(renderer)).toHaveLength(0);

    viewer.dispose();
  });
});

describe("setCape stale-request handling", () => {
  it("drops an earlier cape request that resolves after setCape(null) without restoring it", async () => {
    const { viewer, renderer } = await createViewer();
    const { stages } = installControllableGpuTextures(renderer);

    // First cape reaches a controllable GPU texture stage and becomes active.
    const first = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveEntry(
      textureMocks.capeLoads[0]!,
      textureMocks.makeBitmap("first-cape") as unknown as ImageBitmap,
    );
    await waitForCondition(() => stages.length === 1);
    const firstTexture = new MockTexture(
      9001,
      textureMocks.makeBitmap("first-gpu") as unknown as TexImageSource,
    );
    stages[0]!.resolve(firstTexture);
    await first;
    expect(viewer.backEquipment).toBe("cape");

    // A second cape load starts, then the user clears the cape while it is in flight.
    const second = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 2);
    const secondEntry = textureMocks.capeLoads[1]!;
    const secondBitmap = textureMocks.makeBitmap("second-cape");

    await viewer.setCape(null);
    expect(viewer.backEquipment).toBe("none");
    // The active texture is released immediately by setCape(null).
    expect(firstTexture.dispose).toHaveBeenCalledTimes(1);
    const gpuTextureCallsAfterNull = renderer.createTextureCalls.length;

    // The stale second load now resolves. Its request id is no longer current,
    // so it must be dropped at the bitmap stage: bitmap closed, no GPU texture,
    // no restored cape, no back-equipment change.
    resolveEntry(secondEntry, secondBitmap as unknown as ImageBitmap);
    await second;

    expect(secondBitmap.close).toHaveBeenCalledTimes(1);
    expect(renderer.createTextureCalls.length).toBe(gpuTextureCallsAfterNull);
    expect(viewer.backEquipment).toBe("none");

    viewer.render();
    expect(capeDraws(renderer)).toHaveLength(0);

    viewer.dispose();
  });

  it("releases the bitmap of a stale request without ever creating a GPU texture", async () => {
    const { viewer, renderer } = await createViewer();

    const first = viewer.setCape(createReadyImage());
    const second = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 2);

    const textureCountBefore = renderer.createTextureCalls.length;

    // Resolve the older request first; its request id is already stale, so its
    // bitmap must be closed and no GPU texture may ever be created for it.
    const staleEntry = textureMocks.capeLoads[0]!;
    const staleBitmap = textureMocks.makeBitmap("stale-cape");
    resolveEntry(staleEntry, staleBitmap as unknown as ImageBitmap);
    await flushMicrotasks();
    await flushMicrotasks();

    // No new GPU texture may be created for a stale request.
    expect(renderer.createTextureCalls.length).toBe(textureCountBefore);
    expect(staleBitmap.close).toHaveBeenCalledTimes(1);

    // Now let the latest request finish normally.
    resolveAllBitmapLoads();
    await Promise.all([first, second]);

    expect(renderer.createTextureCalls.length).toBe(textureCountBefore + 1);
    // The stale bitmap is closed; the latest request's bitmap is closed too once
    // its GPU texture is created (see the per-bitmap close checks above/below).
    expect(staleBitmap.close).toHaveBeenCalledTimes(1);
    expect(viewer.backEquipment).toBe("cape");

    viewer.dispose();
  });

  it("disposes a GPU texture whose request became stale before the texture resolved", async () => {
    const { viewer, renderer } = await createViewer();

    // Park every post-setup GPU texture on its own controllable deferred.
    const { stages: gpuStages } = installControllableGpuTextures(renderer);

    // Start the first cape and let it reach (but not leave) its GPU stage.
    const first = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveEntry(
      textureMocks.capeLoads[0]!,
      textureMocks.makeBitmap("first-cape") as unknown as ImageBitmap,
    );
    await waitForCondition(() => gpuStages.length === 1);

    // A newer cape request starts and fully completes, replacing the first one.
    const second = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 2);
    resolveEntry(
      textureMocks.capeLoads[1]!,
      textureMocks.makeBitmap("second-cape") as unknown as ImageBitmap,
    );
    await waitForCondition(() => gpuStages.length === 2);
    const secondTexture = new MockTexture(
      1002,
      textureMocks.makeBitmap("gpu-second") as unknown as TexImageSource,
    );
    gpuStages[1]!.resolve(secondTexture);
    await second;

    // Now the older GPU texture resolves late; its request is stale, so it must
    // be disposed instead of replacing the current cape texture.
    const firstTexture = new MockTexture(
      1001,
      textureMocks.makeBitmap("gpu-first") as unknown as TexImageSource,
    );
    gpuStages[0]!.resolve(firstTexture);
    await first;

    expect(firstTexture.dispose).toHaveBeenCalledTimes(1);
    expect(secondTexture.dispose).not.toHaveBeenCalled();

    viewer.render();
    const draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(secondTexture);

    viewer.dispose();
  });
});

describe("setSlim state preservation", () => {
  it("keeps the cape texture and back equipment after rebuilding the skeleton and buffers", async () => {
    const { viewer, renderer } = await createViewer();

    const capeUpdate = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await capeUpdate;
    expect(viewer.backEquipment).toBe("cape");
    const capeTexture = renderer.createdTextures.at(-1)!;

    viewer.setSlim(true);
    expect(capeTexture.dispose).not.toHaveBeenCalled();
    expect(viewer.backEquipment).toBe("cape");

    viewer.render();
    let draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(capeTexture);

    // And switching back to classic must preserve state too.
    viewer.setSlim(false);
    expect(capeTexture.dispose).not.toHaveBeenCalled();
    expect(viewer.backEquipment).toBe("cape");

    viewer.render();
    draws = capeDraws(renderer);
    expect(draws.at(-1)!.bindGroup.textures.u_skinTexture).toBe(capeTexture);

    viewer.dispose();
  });

  it("keeps an elytra choice and its texture through a slim/classic switch", async () => {
    const { viewer, renderer } = await createViewer();

    const capeUpdate = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await capeUpdate;
    viewer.setBackEquipment("elytra");
    const capeTexture = renderer.createdTextures.at(-1)!;

    viewer.setSlim(true);
    expect(viewer.backEquipment).toBe("elytra");
    expect(capeTexture.dispose).not.toHaveBeenCalled();

    viewer.render();
    const draws = capeDraws(renderer);
    expect(draws).toHaveLength(1);
    expect(draws[0]!.bindGroup.textures.u_skinTexture).toBe(capeTexture);

    viewer.dispose();
  });
});

describe("dispose boundary", () => {
  it("safely drops a cape bitmap load that resolves after dispose", async () => {
    const { viewer, renderer } = await createViewer();

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    const pendingEntry = textureMocks.capeLoads[0]!;

    viewer.dispose();
    const bitmap = textureMocks.makeBitmap("after-dispose");
    resolveEntry(pendingEntry, bitmap as unknown as ImageBitmap);
    await expect(update).resolves.toBeUndefined();

    expect(bitmap.close).toHaveBeenCalledTimes(1);
    // Renderer must not receive new textures after disposal.
    const textureCountAfterDispose = renderer.createTextureCalls.length;
    await flushMicrotasks();
    expect(renderer.createTextureCalls.length).toBe(textureCountAfterDispose);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  });

  it("safely drops a GPU texture that resolves after dispose and disposes it", async () => {
    const { viewer, renderer } = await createViewer();

    const gpu = deferred<ITexture>();
    renderer.queueTextureResult(gpu);

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    await waitForCondition(() => renderer.createTextureCalls.length === 2);

    viewer.dispose();

    const lateTexture = new MockTexture(
      2001,
      textureMocks.makeBitmap("late-gpu") as unknown as TexImageSource,
    );
    gpu.resolve(lateTexture);
    await expect(update).resolves.toBeUndefined();

    expect(lateTexture.dispose).toHaveBeenCalledTimes(1);
    expect(viewer.backEquipment).toBe("none");

    viewer.render(); // Must be a no-op on a disposed viewer.
    const drawCountAfterRender = renderer.drawCalls.length;
    await flushMicrotasks();
    expect(renderer.drawCalls.length).toBe(drawCountAfterRender);
  });

  it("swallows a late load rejection after dispose instead of throwing", async () => {
    const { viewer } = await createViewer();

    const update = viewer.setCape(createReadyImage());
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    const pendingEntry = textureMocks.capeLoads[0]!;

    viewer.dispose();
    rejectEntry(pendingEntry, new Error("network gone"));
    await expect(update).resolves.toBeUndefined();
  });
});

describe("constructor cape defaults", () => {
  it("defaults to displaying the cape texture provided via options.cape", async () => {
    const viewerPromise = createSkinViewer({
      canvas: document.createElement("canvas"),
      preferredBackend: "webgl",
      cape: createReadyImage(),
    });
    await waitForCondition(
      () =>
        textureMocks.placeholderLoads.length > 0 ||
        textureMocks.skinLoads.length > 0 ||
        textureMocks.capeLoads.length > 0,
    );
    resolveAllBitmapLoads();
    await waitForCondition(() => textureMocks.capeLoads.length === 1);
    resolveAllBitmapLoads();
    const viewer = await viewerPromise;

    expect(viewer.backEquipment).toBe("cape");
    viewer.render();
    expect(capeDraws(getLastRenderer())).toHaveLength(1);

    viewer.dispose();
  });
});
