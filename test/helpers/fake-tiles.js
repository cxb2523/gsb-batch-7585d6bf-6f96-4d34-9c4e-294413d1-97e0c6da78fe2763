// Controllable, offline test doubles for the terrain/tile lifecycle tests.
//
// - FakeRegl records every GPU resource it creates and whether/when it was destroyed,
//   so a test can assert "no texture was created after teardown" and "every created
//   resource was freed".
// - FakeImage lets a test decide exactly when (and whether) an image "load" completes,
//   reproducing loads that resolve after eviction or destruction.
// - controllableFetch / controllableCogs give the same control for fetch() and the
//   COG raster path.
//
// Nothing here touches the network or a real WebGL context.

class FakeResource {
  constructor(kind) { this.kind = kind; this.destroyed = false }
  destroy() { this.destroyed = true }
}

export class FakeRegl {
  constructor() {
    this.limits = { maxTextureSize: 4096 }
    this.created = []          // every FakeResource, in creation order
    this.textureCalls = 0
    this.bufferCalls = 0
  }

  texture(_opts) { const r = new FakeResource('texture'); this.created.push(r); this.textureCalls++; return r }
  buffer(_opts)   { const r = new FakeResource('buffer');  this.created.push(r); this.bufferCalls++;  return r }

  // Convenience assertions.
  live()  { return this.created.filter(r => !r.destroyed) }
  aliveTextures() { return this.created.filter(r => r.kind === 'texture' && !r.destroyed) }
  aliveBuffers()  { return this.created.filter(r => r.kind === 'buffer' && !r.destroyed) }
  snapshotCounts() { return { textures: this.textureCalls, buffers: this.bufferCalls } }
}

// ─── Controllable Image loads ─────────────────────────────────────────────────

// Tracks every FakeImage created. Tests call pending(idx).resolve()/reject() to
// complete a specific load on demand, or resolveAll()/rejectAll().
export class ImageDirectory {
  constructor() { this.images = [] }
  setImageClass(Ctor) { this._Ctor = Ctor }
  note(img) { this.images.push(img); return img }
  pending() { return this.images.filter(i => i.pending) }
  byUrl(url) { return this.images.find(i => i.src === url) }
  resolveAll() { for (const i of this.pending()) i.resolve() }
}

export function installFakeImage(directory) {
  const NativeImage = globalThis.Image
  class FakeImage {
    constructor() { this._src = ''; this.pending = false; this.onload = null; this.onerror = null; directory.note(this) }
    get src() { return this._src }
    set src(v) { this._src = v; this.pending = true }
    // Cross-origin assignment is a no-op for the fake.
    set crossOrigin(_v) {}
    get crossOrigin() { return 'anonymous' }
    resolve() {
      if (!this.pending) return
      this.pending = false
      const cb = this.onload
      if (cb) cb({ target: this })
    }
    reject(reason = new Error('image load failed')) {
      if (!this.pending) return
      this.pending = false
      const cb = this.onerror
      if (cb) cb(reason)
    }
    // Mimic a decoded image's dimensions so callers that read width/height work.
    get naturalWidth() { return 1 }
    get naturalHeight() { return 1 }
    get width() { return 1 }
    get height() { return 1 }
  }
  const prev = globalThis.Image
  globalThis.Image = FakeImage
  return () => { globalThis.Image = prev }
}

// ─── Controllable fetch ──────────────────────────────────────────────────────

// A fetch double that never resolves until the test drives it. Each call records
// {url, resolve(payload), reject(err)}. Payload may be an ArrayBuffer or a Body-like
// object with .arrayBuffer().
export function installControllableFetch() {
  const calls = []
  const prev = globalThis.fetch
  globalThis.fetch = (url, _opts) => {
    let resolve, reject
    const p = new Promise((res, rej) => { resolve = res; reject = rej })
    calls.push({
      url: String(url),
      resolve: (body) => resolve({
        ok: true,
        status: 200,
        arrayBuffer: async () => (body instanceof ArrayBuffer ? body : body.buffer ?? body),
      }),
      reject: (err = new Error('network error')) => reject(err),
    })
    return p
  }
  globalThis.__fakeFetchCalls = calls
  return {
    calls,
    byUrl(url) { return calls.filter(c => c.url === url) },
    restore() { globalThis.fetch = prev; delete globalThis.__fakeFetchCalls },
  }
}

// A fetch double that resolves immediately with a fake non-OK response.
export function installFailingFetch(status = 500) {
  const calls = []
  const prev = globalThis.fetch
  globalThis.fetch = (url) => {
    calls.push(String(url))
    return Promise.resolve({ ok: false, status, arrayBuffer: async () => new ArrayBuffer(0) })
  }
  return { calls, restore() { globalThis.fetch = prev } }
}
