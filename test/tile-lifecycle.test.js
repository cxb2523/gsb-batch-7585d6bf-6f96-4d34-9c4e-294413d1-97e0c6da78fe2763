import { assert } from '@esm-bundle/chai'
import {
  FakeRegl, ImageDirectory, installFakeImage, installControllableFetch,
} from './helpers/fake-tiles.js'
import { DtmTileManager, SatTileCache } from '../src/layers/gis/ImageTerrainImpl.js'
import { QmTileManager } from '../src/layers/gis/QmTerrainImpl.js'
import { TileManager } from '../src/layers/gis/TileLayer.js'

// ─── Fixtures ─────────────────────────────────────────────────────────────────

// A minimal valid quantized-mesh buffer: 3 vertices, 1 triangle.
// Header (88 bytes) + vertexCount + 3×uint16 encoded arrays + align + triangleCount + indices.
function makeQmBuffer() {
  const encodedVertices = 3
  const headerBytes = 88
  const vertexBytes = encodedVertices * 2 * 3          // u, v, h (uint16 each)
  const beforeCount = headerBytes + 4 + vertexBytes
  const aligned = (beforeCount + 3) & ~3               // 4-byte align
  const indexBytes = 4 + 3 * 3                         // triangleCount + 3 indices (uint16)
  const buffer = new ArrayBuffer(aligned + indexBytes)
  const view = new DataView(buffer)

  // Vertex data starts at 88 + 4 = 92.
  let off = headerBytes
  view.setUint32(off, encodedVertices, true); off += 4
  // Zigzag+delta-encoded u, v, h — all zero means "next new vertex", giving 0,0,0.
  const u16 = new Uint16Array(buffer, off, encodedVertices); off += vertexBytes
  // All zeros already; positions decode to 0 along each axis.
  void u16
  off = aligned
  view.setUint32(off, 1, true); off += 4               // triangleCount = 1
  const idx = new Uint16Array(buffer, off, 3)
  idx[0] = 0; idx[1] = 0; idx[2] = 0                  // high-watermark decode → 0,1,2
  return buffer
}

function makeDtmManager(regl, satCacheRef, fns = {}) {
  const arrs = {
    xTexFns: [], zTexFns: [], dtmTexFns: [], satTexFns: [],
    satUvXTexFns: [], satUvYTexFns: [], dtmUvRangeFns: [],
  }
  return new DtmTileManager({
    regl,
    source: { type: 'xyz', url: 'https://tiles/{z}/{x}/{y}.png', maxZoom: 4 },
    dtmTileCrs: 'EPSG:3857',
    plotCrs: 'EPSG:3857',
    satTileCrs: 'EPSG:3857',
    tessellation: 2,
    ...arrs, ...fns,
    satCacheRef,
    onLoad: () => {},
  })
}

function makeSatCache(regl, onLoad = () => {}) {
  return new SatTileCache({
    regl,
    source: { type: 'xyz', url: 'https://sat/{z}/{x}/{y}.png', maxZoom: 4 },
    satTileCrs: 'EPSG:3857',
    onLoad,
  })
}

// A DTM spec the manager can load from a URL (XYZ image path).
function xyzSpec(key = '0/0/0') {
  return {
    key, url: `https://tiles/${key}.png`, type: 'xyz', z: 0, x: 0, y: 0,
    bbox: { minX: -10, maxX: 10, minY: -10, maxY: 10 },
  }
}

function qmSpec(key = 'qm:0/0/0') {
  return {
    key, url: `https://qm/${key}.terrain`, z: 0, x: 0, y: 0,
    bbox: { west: -10, east: 10, south: -10, north: 10 },
  }
}

// ─── Shared setup/teardown ───────────────────────────────────────────────────

let restoreImage = null
let restoreFetch = null
let images

beforeEach(() => {
  images = new ImageDirectory()
  restoreImage = installFakeImage(images)
})

afterEach(() => {
  restoreImage?.()
  restoreFetch?.()
  restoreImage = restoreFetch = null
})

// ─── DtmTileManager: evicted while loading ───────────────────────────────────

describe('DtmTileManager — tile evicted while its image is in flight', () => {
  it('does not re-register the tile and allocates no GPU resources', async () => {
    const regl = new FakeRegl()
    const satCacheRef = { cache: null }
    const mgr = makeDtmManager(regl, satCacheRef)

    const spec = xyzSpec()
    mgr._loadTile(spec)
    // The image request is pending.
    assert.equal(images.pending().length, 1)
    assert.equal(mgr.tiles.get(spec.key).status, 'loading')

    // Evict while the image is still loading.
    mgr._evictTile(spec.key)
    assert.isFalse(mgr.tiles.has(spec.key))

    images.resolveAll()
    await Promise.resolve()
    await Promise.resolve()

    // No texture/buffer was created, and the tile did not reappear.
    assert.isFalse(mgr.tiles.has(spec.key))
    assert.equal(regl.textureCalls, 0)
    assert.equal(regl.bufferCalls, 0)
    assert.lengthOf(regl.created, 0)
  })

  it('a superseded request for the same key does not overwrite the newer one', async () => {
    const regl = new FakeRegl()
    const satCacheRef = { cache: null }
    const mgr = makeDtmManager(regl, satCacheRef)

    const spec = xyzSpec()
    mgr._loadTile(spec)            // request A
    const a = images.pending()[0]

    // Simulate eviction + a fresh load for the same key (request B).
    mgr._evictTile(spec.key)
    mgr._loadTile(spec)            // request B
    const pending = images.pending()
    const bImg = pending[pending.length - 1]

    // Complete A first (stale) — must be ignored.
    a.resolve()
    await Promise.resolve(); await Promise.resolve()
    assert.isFalse(mgr.tiles.get(spec.key)?.status === 'loaded', 'stale A must not load the tile')

    // Complete B — became the current tile.
    bImg.resolve()
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    assert.equal(mgr.tiles.get(spec.key).status, 'loaded')
    assert.equal(regl.aliveTextures().length > 0, true)
  })
})

// ─── DtmTileManager: destroyed while loading ─────────────────────────────────

describe('DtmTileManager — layer destroyed while its image is in flight', () => {
  it('discards the late result and frees what it already held', async () => {
    const regl = new FakeRegl()
    const satCacheRef = { cache: null }
    const mgr = makeDtmManager(regl, satCacheRef)

    const spec = xyzSpec()
    mgr._loadTile(spec)
    assert.equal(images.pending().length, 1)

    mgr.destroy()
    assert.isTrue(mgr.destroyed)
    assert.equal(mgr.tiles.size, 0)

    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()

    // Destroyed manager must create nothing new.
    assert.equal(regl.textureCalls, 0, 'no texture must be created after destroy')
    assert.equal(regl.bufferCalls, 0, 'no buffer must be created after destroy')
    assert.equal(mgr.tiles.size, 0)
  })

  it('refuses new load requests after destroy (later frames cannot fetch)', async () => {
    const regl = new FakeRegl()
    const satCacheRef = { cache: null }
    const mgr = makeDtmManager(regl, satCacheRef)
    mgr.destroy()

    const spec = xyzSpec('1/0/1')
    const before = images.images.length
    await mgr._loadTile(spec)
    assert.equal(images.images.length, before, 'no image should be requested after destroy')
    assert.isFalse(mgr.tiles.has(spec.key))
  })
})

// ─── DtmTileManager: normal load still works ───────────────────────────────

describe('DtmTileManager — normal load', () => {
  it('registers the tile and uploads resources once the image resolves', async () => {
    const regl = new FakeRegl()
    const satCacheRef = { cache: null }
    const mgr = makeDtmManager(regl, satCacheRef)

    const spec = xyzSpec()
    mgr._loadTile(spec)
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()

    assert.equal(mgr.tiles.get(spec.key).status, 'loaded')
    assert.isAbove(regl.aliveTextures().length, 0)
    // Destroy frees everything the manager created.
    mgr.destroy()
    assert.equal(regl.live().length, 0, 'destroy must free every texture/buffer')
  })

  it('destroy clears the live render-item arrays (no dead texture is referenced)', async () => {
    const regl = new FakeRegl()
    const fns = {
      xTexFns: [], zTexFns: [], dtmTexFns: [], satTexFns: [],
      satUvXTexFns: [], satUvYTexFns: [], dtmUvRangeFns: [],
    }
    const mgr = makeDtmManager(regl, { cache: null }, fns)
    mgr._neededKeys = new Set(['0/0/0'])
    mgr._neededSpecs = [xyzSpec('0/0/0')]
    mgr._loadTile(xyzSpec('0/0/0'))
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()

    // Stub a sat tile so the rebuild produces a render item referencing GPU textures.
    mgr._satCacheRef.cache = {
      getBestAvailable: () => ({ texture: new FakeTexture(), bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 }, key: 'a' }),
      requestForBbox: () => {},
    }
    mgr._rebuildArrays()
    assert.lengthOf(fns.xTexFns, 1)
    assert.isNotNull(fns.xTexFns[0]())

    mgr.destroy()
    // Every array the draw command closure reads must be empty, so nothing draws a
    // texture that destroy() just freed.
    for (const arr of Object.values(fns)) assert.lengthOf(arr, 0)
    assert.equal(regl.live().length, 0)
  })
})

// ─── SatTileCache ────────────────────────────────────────────────────────────

describe('SatTileCache — imagery lifecycle', () => {
  it('drops a sat tile load that resolves after the cache was destroyed', async () => {
    const regl = new FakeRegl()
    const cache = makeSatCache(regl)

    cache._loadTile({ key: '0/0/0', url: 'https://sat/0/0/0.png', bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 } })
    assert.equal(images.pending().length, 1)

    cache.destroy()
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()

    assert.equal(regl.textureCalls, 0, 'no sat texture after destroy')
    assert.equal(cache.tiles.size, 0)
  })

    it('drops a sat tile load that resolves after the tile was evicted', async () => {
    const regl = new FakeRegl()
    const cache = makeSatCache(regl)

    const key = '0/0/0'
    cache._loadTile({ key, url: 'https://sat/0/0/0.png', bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 } })
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()
    assert.equal(cache.tiles.get(key).status, 'loaded')
    assert.isAbove(regl.aliveTextures().length, 0)

    cache._evictTile(key)
    assert.equal(regl.live().length, 0, 'eviction must destroy the sat texture')
    assert.isFalse(cache.tiles.has(key))
  })
})

// ─── QmTileManager ───────────────────────────────────────────────────────────

describe('QmTileManager — quantized-mesh lifecycle', () => {
  beforeEach(() => { restoreFetch = installControllableFetch().restore })

  function makeQm(regl) {
    return new QmTileManager({
      regl,
      source: { type: 'quantizedMesh', url: 'https://qm/{z}/{x}/{y}.terrain', maxZoom: 4 },
      plotCrs: 'EPSG:3857',
      satTileCrs: 'EPSG:3857',
      satCacheRef: { cache: null },
      onLoad: () => {},
    })
  }

  it('drops a fetch that resolves after the tile was evicted — no buffers allocated', async () => {
    const regl = new FakeRegl()
    const mgr = makeQm(regl)

    const spec = qmSpec()
    mgr._loadTile(spec)
    assert.equal(fetchCalls().length, 1)
    assert.equal(mgr.tiles.get(spec.key).status, 'loading')

    mgr._evictTile(spec.key)
    fetchCalls()[0].resolve(makeQmBuffer())
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()

    assert.isFalse(mgr.tiles.has(spec.key))
    assert.equal(regl.bufferCalls, 0, 'no GPU buffer may be created for an evicted tile')
  })

  it('drops a fetch that resolves after the layer was destroyed', async () => {
    const regl = new FakeRegl()
    const mgr = makeQm(regl)

    const spec = qmSpec()
    mgr._loadTile(spec)
    mgr.destroy()
    fetchCalls()[0].resolve(makeQmBuffer())
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()

    assert.equal(regl.bufferCalls, 0, 'no GPU buffer may be created after destroy')
    assert.equal(mgr.tiles.size, 0)
  })

  it('normal load registers the tile and destroy frees its buffers', async () => {
    const regl = new FakeRegl()
    const mgr = makeQm(regl)

    const spec = qmSpec()
    mgr._loadTile(spec)
    fetchCalls()[0].resolve(makeQmBuffer())
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()

    assert.equal(mgr.tiles.get(spec.key).status, 'loaded')
    assert.equal(regl.aliveBuffers().length, 3)  // x, z, elevation
    mgr.destroy()
    assert.equal(regl.live().length, 0, 'destroy must free every buffer')
  })

  it('a failing fetch removes the placeholder without allocating', async () => {
    const regl = new FakeRegl()
    const mgr = makeQm(regl)
    const spec = qmSpec()
    mgr._loadTile(spec)
    fetchCalls()[0].reject(new Error('boom'))
    await Promise.resolve(); await Promise.resolve()
    assert.isFalse(mgr.tiles.has(spec.key))
    assert.equal(regl.created.length, 0)
  })
})

// ─── QmTileManager: sat UV consistency ─────────────────────────────────────

describe('QmTileManager — sat UV rebuild / stale texture', () => {
  beforeEach(() => { restoreFetch = installControllableFetch().restore })

  // A stub sat cache with scripted answers to getBestAvailable, so the UV logic is
  // tested without depending on tile-coordinate math.
  function stubSatCache() {
    let next = null
    return {
      getBestAvailable: () => next,
      set: (v) => { next = v },
      requestForBbox: () => {},
    }
  }

  async function loadedQmTile(regl, satCache) {
    const mgr = new QmTileManager({
      regl,
      source: { type: 'quantizedMesh', url: 'https://qm/{z}/{x}/{y}.terrain' },
      plotCrs: 'EPSG:3857', satTileCrs: 'EPSG:3857',
      satCacheRef: { cache: satCache }, onLoad: () => {},
    })
    const spec = qmSpec()
    mgr._loadTile(spec)
    fetchCalls()[0].resolve(makeQmBuffer())
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    assert.equal(mgr.tiles.get(spec.key).status, 'loaded')
    return { mgr, spec }
  }

  it('rebuilds UV buffers when the best sat tile changes and frees the old ones', async () => {
    const regl = new FakeRegl()
    const satCache = stubSatCache()
    const { mgr, spec } = await loadedQmTile(regl, satCache)

    // No sat tile yet -> no UV buffers, tile not drawable.
    satCache.set(null)
    mgr.updateSatUvs()
    assert.isNull(mgr.tiles.get(spec.key).satUvXBuf)
    assert.lengthOf(mgr.getLoadedTiles(), 0)

    const boundsA = { minX: -10, maxX: 10, minY: -10, maxY: 10 }
    satCache.set({ texture: new FakeTexture(), bounds: boundsA, key: 'a' })
    mgr.updateSatUvs()
    const tile = mgr.tiles.get(spec.key)
    assert.isNotNull(tile.satUvXBuf)
    assert.isNotNull(tile.satTex)
    assert.equal(tile.lastSatKey, 'a')
    assert.equal(regl.aliveBuffers().length, 5)  // geometry x3 + UV x2

    // A new best sat tile (different key) -> rebuild, old UV pair freed, count unchanged.
    satCache.set({ texture: new FakeTexture(), bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 }, key: 'b' })
    mgr.updateSatUvs()
    assert.equal(mgr.tiles.get(spec.key).lastSatKey, 'b')
    assert.equal(regl.aliveBuffers().length, 5, 'old UV buffers must be freed on rebuild')
  })

  it('drops the UV/texture binding when the sat tile disappears (never draws stale tex)', async () => {
    const regl = new FakeRegl()
    const satCache = stubSatCache()
    const { mgr, spec } = await loadedQmTile(regl, satCache)

    const bounds = { minX: -10, maxX: 10, minY: -10, maxY: 10 }
    const tex = new FakeTexture()
    satCache.set({ texture: tex, bounds, key: 'a' })
    mgr.updateSatUvs()
    assert.lengthOf(mgr.getLoadedTiles(), 1)

    // The imagery vanished (evicted/destroyed): its texture is gone.
    tex.destroy()
    satCache.set(null)

    // Next frame: the tile must not stay drawable with the freed texture.
    mgr.updateSatUvs()
    const tile = mgr.tiles.get(spec.key)
    assert.isNull(tile.satUvXBuf)
    assert.isNull(tile.satTex)
    assert.lengthOf(mgr.getLoadedTiles(), 0, 'no tile may be drawn while its imagery is gone')
    assert.equal(regl.aliveBuffers().length, 3, 'UV buffers must be freed when imagery vanishes')
  })
})

// A fake texture that the task can destroy like a regl texture.
class FakeTexture { constructor() { this.destroyed = false } destroy() { this.destroyed = true } }

// ─── Impl teardown: later frames issue no new requests ───────────────────────

describe('DtmTileManager — teardown stops future requests', () => {
  it('a destroyed manager refuses new loads and frees every GPU object', async () => {
    const regl = new FakeRegl()
    const mgr = makeDtmManager(regl, { cache: null })
    mgr._loadTile(xyzSpec('0/0/0'))
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()
    assert.equal(mgr.tiles.get('0/0/0').status, 'loaded')

    mgr.destroy()
    assert.equal(regl.live().length, 0, 'teardown must free every texture/buffer')

    // A subsequent frame (or a stray call) must not request anything new.
    const requestsBefore = images.images.length
    const createdBefore = regl.created.length
    await mgr._loadTile(xyzSpec('1/1/1'))
    assert.equal(images.images.length, requestsBefore, 'destroyed manager must not request images')
    assert.equal(regl.created.length, createdBefore, 'no GPU object may be created after destroy')
  })
})

// ─── Impl createLayer teardown hook ─────────────────────────────────────────

describe('ImageTerrainImpl — _onDestroy wiring', () => {
  it('after _onDestroy, a frame refresh issues no new tile requests', async () => {
    const regl = new FakeRegl()
    const implMod = await import('../src/layers/gis/ImageTerrainImpl.js')
    const instance = new implMod.ImageTerrainImpl()

    const scale = { domain: () => [0, 1] }
    const plotStub = {
      width: 64, height: 64, scheduleRender() {},
      axisRegistry: { getScale: () => scale },
    }

    const [cfg] = instance.createLayer(regl, {
      dtmSource: { xyz: { url: 'https://d/{z}/{x}/{y}.png', crs: 'EPSG:3857' } },
      satSource: { xyz: { url: 'https://s/{z}/{x}/{y}.png', crs: 'EPSG:3857' } },
      plotCrs: 'EPSG:3857', tessellation: 2,
    }, {}, plotStub)

    assert.isFunction(cfg._onDestroy)

    // Let the async CRS setup (EPSG:3857 is built in) create the managers.
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    await Promise.resolve(); await Promise.resolve()

    // One render frame's worth of tile syncing requests images.
    const col = cfg.attributes.x_pos
    await col.refresh(plotStub)
    const requestedBeforeDestroy = images.images.length
    assert.isAbove(requestedBeforeDestroy, 0, 'the first sync must request terrain tiles')

    cfg._onDestroy()

    // A later frame must not request anything (the layer is torn down).
    const before = images.images.length
    await col.refresh(plotStub)
    assert.equal(images.images.length, before, 'no new tile request may be issued after teardown')

    // All GPU objects created so far are freed by teardown.
    assert.equal(regl.live().length, 0, 'teardown must free every texture/buffer it created')
  })
})




// ─── TileManager (generic tile layer) ───────────────────────────────────────

describe('TileManager — generic tile layer lifecycle', () => {
  it('drops an image load that resolves after eviction', async () => {
    const regl = new FakeRegl()
    const xFns = [], yFns = [], iFns = []
    const mgr = new TileManager({
      regl,
      source: { type: 'xyz', url: 'https://t/{z}/{x}/{y}.png', maxZoom: 4 },
      tileCrs: 'EPSG:3857', plotCrs: 'EPSG:3857', tessellation: 2,
      xTexFns: xFns, yTexFns: yFns, imageTexFns: iFns, onLoad: () => {},
    })
    const spec = { key: '0/0/0', url: 'https://t/0/0/0.png', type: 'xyz', bbox: { minX: -10, maxX: 10, minY: -10, maxY: 10 } }
    mgr._loadTile(spec)
    assert.equal(images.pending().length, 1)

    mgr._evictTile(spec.key)
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()

    assert.isFalse(mgr.tiles.has(spec.key))
    assert.equal(regl.textureCalls, 0)
  })

  it('destroy frees all tile textures and stops new loads', async () => {
    const regl = new FakeRegl()
    const xFns = [], yFns = [], iFns = []
    const mgr = new TileManager({
      regl,
      source: { type: 'xyz', url: 'https://t/{z}/{x}/{y}.png', maxZoom: 4 },
      tileCrs: 'EPSG:3857', plotCrs: 'EPSG:3857', tessellation: 2,
      xTexFns: xFns, yTexFns: yFns, imageTexFns: iFns, onLoad: () => {},
    })
    const spec = { key: '0/0/0', url: 'https://t/0/0/0.png', type: 'xyz', bbox: { minX: -10, maxX: 10, minY: -10, maxY: 10 } }
    mgr._loadTile(spec)
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()
    assert.equal(mgr.tiles.get(spec.key).status, 'loaded')
    assert.equal(regl.aliveTextures().length, 3)  // img + x + y

    mgr.destroy()
    assert.equal(regl.live().length, 0, 'destroy must free every tile texture')
    assert.equal(xFns.length, 0, 'render arrays must be cleared on destroy')
    assert.isFalse(mgr.tiles.has(spec.key))
  })
})

// Small helper to reach the controllable-fetch calls currently installed.
function fetchCalls() { return globalThis.__fakeFetchCalls ?? [] }

// ─── DtmTileManager: UV buffer rebuild on sat-tile replacement ──────────────

describe('DtmTileManager — UV buffers follow the best imagery tile', () => {
  // The managers are loaded with a stub sat cache that the test can steer, so we can
  // force "best sat tile changed" without depending on XYZ tile math.
  function makeDtmWithStubSat(regl) {
    let best = null
    const satCache = { getBestAvailable: () => best, requestForBbox: () => {} }
    const fns = {
      xTexFns: [], zTexFns: [], dtmTexFns: [], satTexFns: [],
      satUvXTexFns: [], satUvYTexFns: [], dtmUvRangeFns: [],
    }
    const mgr = new DtmTileManager({
      regl,
      source: { type: 'xyz', url: 'https://tiles/{z}/{x}/{y}.png', maxZoom: 4 },
      dtmTileCrs: 'EPSG:3857', plotCrs: 'EPSG:3857', satTileCrs: 'EPSG:3857',
      tessellation: 2, ...fns, satCacheRef: { cache: satCache }, onLoad: () => {},
    })
    return { mgr, setBest: (v) => { best = v }, fns }
  }

  it('rebuilds UV textures when imagery changes, destroying the old pair first', async () => {
    const regl = new FakeRegl()
    const { mgr, setBest, fns } = makeDtmWithStubSat(regl)

    // Load a DTM tile (it registers, then _rebuildArrays runs with no sat -> nulls).
    const spec = xyzSpec('7/1/1')
    mgr._loadTile(spec)
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()
    assert.equal(mgr.tiles.get(spec.key).status, 'loaded')

    const satBounds = { minX: -10, maxX: 10, minY: -10, maxY: 10 }
    const texA = new FakeTexture()
    setBest({ texture: texA, bounds: satBounds, key: 'a' })
    mgr._neededKeys = new Set([spec.key])
    mgr._neededSpecs = [spec]
    mgr._rebuildArrays()
    let slot = mgr.tiles.get(spec.key).slot
    assert.isNotNull(slot.satUvXTex)
    assert.equal(fns.satTexFns.length, 1)
    assert.equal(fns.satTexFns[0](), texA, 'the render item must point at the current sat texture')
    assert.equal(regl.aliveTextures().length, 3 + 2)  // x, z, dtm + uvX, uvY (sat texture is external)

    // Replace the imagery with a different tile → old UV pair freed, new pair allocated.
    const texB = new FakeTexture()
    setBest({ texture: texB, bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 }, key: 'b' })
    mgr._rebuildArrays()
    slot = mgr.tiles.get(spec.key).slot
    assert.equal(regl.aliveTextures().length, 3 + 2, 'old UV textures must be freed on rebuild')
    assert.equal(fns.satTexFns[0](), texB, 'render item must follow the new imagery')

    // Destroy frees everything, including the current UV pair.
    mgr.destroy()
    assert.equal(regl.live().length, 0)
  })

  it('does not draw a render item while its imagery is missing (nulls, not stale tex)', async () => {
    const regl = new FakeRegl()
    const { mgr, setBest, fns } = makeDtmWithStubSat(regl)
    const spec = xyzSpec('7/2/2')
    mgr._loadTile(spec)
    images.resolveAll()
    await Promise.resolve(); await Promise.resolve()

    // Tile is loaded but no imagery yet: the render item arrays are primed with nulls so
    // the tile loop skips it rather than drawing with an absent/stale texture.
    setBest(null)
    mgr._neededKeys = new Set([spec.key])
    mgr._neededSpecs = [spec]
    mgr._rebuildArrays()
    assert.equal(fns.satTexFns.length, 1)
    assert.isNull(fns.satTexFns[0](), 'no sat texture -> the render item must be a null skip')

    mgr.destroy()
  })
})

// ─── Layer / Plot wiring ─────────────────────────────────────────────────────
// A layer type may return a `_onDestroy` per gpu-config; LayerType.createLayer
// must forward it onto the Layer, and Plot must call layer.destroy() when it
// rebuilds and when it is torn down.

import { Layer } from '../src/core/Layer.js'
import { LayerType } from '../src/core/LayerType.js'
import { Plot } from '../src/index.js'

describe('Layer — onDestroy propagation', () => {
  it('Layer.destroy() invokes the onDestroy hook exactly once', () => {
    let calls = 0
    const layer = new Layer({
      type: { name: 'x' }, attributes: {}, uniforms: {},
      onDestroy: () => { calls++ },
    })
    layer.destroy()
    layer.destroy()
    assert.equal(calls, 1, 'destroy must be idempotent')
  })

  it('LayerType.createLayer forwards _onDestroy from the gpu config', async () => {
    let calls = 0
    const type = new LayerType({
      name: 'hooky',
      vert: '#version 300 es\nvoid main(){}',
      frag: '#version 300 es\nout vec4 fragColor;\nvoid main(){fragColor=vec4(0);}',
      createLayer: () => [{
        attributes: { x: new Float32Array([0]) }, uniforms: {},
        _onDestroy: () => { calls++ },
      }],
    })
    const [layer] = await type.createLayer({}, {}, {}, {})
    assert.isFunction(layer.destroy)
    layer.destroy()
    assert.equal(calls, 1)
  })
})

describe('Plot — layer teardown frees terrain resources', () => {
  const WIDTH = 200, HEIGHT = 200
  let container

  function makeContainer() {
    const el = document.createElement('div')
    el.style.width = `${WIDTH}px`
    el.style.height = `${HEIGHT}px`
    el.style.position = 'absolute'
    el.style.left = '-9999px'
    document.body.appendChild(el)
    return el
  }

  beforeEach(() => { container = makeContainer() })
  afterEach(() => { document.body.removeChild(container) })

  // A layer type whose each created gpu-layer carries its own onDestroy hook. We count
  // creations and destructions and assert the strong invariant: on plot.destroy(), every
  // layer ever built has had its hook run (nothing leaks). Absolute per-update counts are
  // avoided because a ResizeObserver can trigger an extra rebuild in this environment.
  it('runs every built layer\'s onDestroy hook by plot.destroy()', async () => {
    let created = 0
    let destroyed = 0
    const type = new LayerType({
      name: 'counting_layer',
      xAxis: 'xaxis_bottom', xAxisQuantityKind: 'cx',
      yAxis: 'yaxis_left',   yAxisQuantityKind: 'cy',
      vert: `#version 300 es
precision mediump float;
in float x; in float y;
void main(){ gl_Position = plot_pos(vec2(x,y)); }`,
      frag: `#version 300 es
precision mediump float;
void main(){ fragColor = gladly_apply_color(vec4(0.1,0.2,0.3,1.0)); }`,
      schema: () => ({ type: 'object', properties: {} }),
      createLayer: (regl) => {
        created++
        // Stand-ins for the GPU textures this layer would own. FakeRegl records them.
        const tex = regl.texture()
        return [{
          attributes: { x: new Float32Array([0, 1, 0]), y: new Float32Array([0, 0, 1]) },
          uniforms: {},
          domains: { cx: [0, 1], cy: [0, 1] },
          primitive: 'triangles',
          vertexCount: 3,
          _onDestroy: () => { destroyed++; tex.destroy() },
        }]
      },
    })

    const { registerLayerType } = await import('../src/index.js')
    const typeName = `counting_layer_${Date.now()}`
    registerLayerType(typeName, type)

    const plot = new Plot(container)
    await plot.update({ data: {}, config: { layers: [{ [typeName]: {} }] } })
    assert.isAbove(created, 0, 'the first update must build a layer')

    // A structural change forces a rebuild; the previous layer(s) are torn down.
    await plot.update({ data: {}, config: { layers: [{ [typeName]: {} }, { [typeName]: {} }] } })
    assert.isAtLeast(destroyed, 1, 'a structural rebuild must tear down the previous layer')

    assert.isAbove(created, destroyed, 'the current layer set must still be live before destroy')
    plot.destroy()
    assert.equal(destroyed, created, 'plot.destroy() must tear down every layer ever built')
    assert.lengthOf(plot._layers, 0, 'no layers remain renderable after destroy')
  })

  // The terrain/tile types override createLayer on the instance and return a raw
  // gpu-config (not a Layer instance), carrying teardown as `_onDestroy`. Plot.destroy()
  // must run it. We place such a raw config directly in the live layer set to exercise
  // the raw branch of Plot's teardown (building a real terrain layer needs network).
  it('raw gpu-config _onDestroy hooks are invoked on plot.destroy()', async () => {
    let destroyed = 0
    const plot = new Plot(container)
    plot._layers = [{
      // A raw config as returned by an impl that overrides createLayer: no destroy().
      attributes: {}, uniforms: {},
      _onDestroy: () => { destroyed++ },
    }]
    assert.isUndefined(plot._layers[0].destroy, 'layer must be a raw config, not a Layer')

    plot.destroy()
    assert.isAtLeast(destroyed, 1, 'plot.destroy() must run the raw config _onDestroy')
    assert.lengthOf(plot._layers, 0)
  })
})


