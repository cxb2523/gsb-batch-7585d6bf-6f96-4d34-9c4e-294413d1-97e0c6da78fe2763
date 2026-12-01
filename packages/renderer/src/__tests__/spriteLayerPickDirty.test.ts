import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpriteLayer } from '../spriteLayer'
import { frameRect } from '../spritePick'

afterEach(() => vi.restoreAllMocks())

/**
 * A fake canvas atlas whose pixels can be repainted in place. Every mask read goes
 * through `document.createElement('canvas')` (see readAtlasMask), so the mock hands
 * back the current `px` buffer each time; the canvas object itself stays the same one.
 */
function mutableAtlas(w: number, h: number, px: Uint8ClampedArray) {
  const createElement = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const el = createElement(tag)
    if (tag === 'canvas')
      Object.defineProperty(el, 'getContext', {
        configurable: true,
        value: () => ({ drawImage() {}, getImageData: () => ({ data: px }) }),
      })
    return el
  })
  return { width: w, height: h } as unknown as HTMLCanvasElement
}

/** Alpha-only pixels for a 16x16 atlas: paint one 4x4 opaque block at frame-local (lx, ly). */
function blockAtlas(lx: number, ly: number) {
  const w = 16
  const h = 16
  const px = new Uint8ClampedArray(w * h * 4)
  for (let y = ly; y < ly + 4; y++) for (let x = lx; x < lx + 4; x++) px[(y * w + x) * 4 + 3] = 255
  return { w, h, px }
}

describe('SpriteLayer dynamic atlas repaint vs picking', () => {
  it('rebuilds the alpha mask after markAtlasDirty so alpha picks follow the repainted pixels', () => {
    const { w, h, px } = blockAtlas(0, 0)
    const canvas = mutableAtlas(w, h, px)
    const layer = new SpriteLayer({ image: canvas, frameWidth: 16, frameHeight: 16, anchorX: 0, anchorY: 0 })
    layer.add(0, 0, 16, 16, 0)
    // World coords map 1:1 onto texels (quad 16x16 over a 16x16 frame).
    expect(layer.pickIndex(2, 2, { alpha: 10 })).toBe(0) // inside the top-left block
    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(-1) // transparent before repaint

    // Repaint: move the opaque block to the bottom-right without changing the canvas object.
    px.fill(0)
    for (let y = 12; y < 16; y++) for (let x = 12; x < 16; x++) px[(y * w + x) * 4 + 3] = 255

    // Without invalidation the stale mask keeps the old answer (this is the bug being fixed).
    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(-1)
    expect(layer.pickIndex(2, 2, { alpha: 10 })).toBe(0)

    layer.markAtlasDirty()
    // Same world coordinates now follow the new pixels, on both pick entry points.
    expect(layer.pickIndex(2, 2, { alpha: 10 })).toBe(-1)
    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(0)
    expect(layer.pickAllIndices(2, 2, [], { alpha: 10 })).toEqual([])
    expect(layer.pickAllIndices(13, 13, [], { alpha: 10 })).toEqual([0])
  })

  it('rebuilds cached opaque bounds ("hit: opaque") after markAtlasDirty', () => {
    const { w, h, px } = blockAtlas(0, 0)
    const canvas = mutableAtlas(w, h, px)
    const layer = new SpriteLayer({
      image: canvas,
      frameWidth: 16,
      frameHeight: 16,
      hit: 'opaque',
      anchorX: 0,
      anchorY: 0,
    })
    // Scale the 16px frame up to a 32px quad: the top-left 4px block covers quad [0,8) x [0,8).
    layer.add(0, 0, 32, 32, 0)
    expect(layer.pickIndex(4, 4)).toBe(0)
    expect(layer.pickIndex(20, 20)).toBe(-1)

    px.fill(0)
    for (let y = 12; y < 16; y++) for (let x = 12; x < 16; x++) px[(y * w + x) * 4 + 3] = 255
    layer.markAtlasDirty()

    // Opaque bounds now cover the bottom-right quad [24,32) x [24,32).
    expect(layer.pickIndex(4, 4)).toBe(-1)
    expect(layer.pickIndex(28, 28)).toBe(0)
  })

  it('does not cache a missing source: an unloaded atlas becomes pickable once it loads', () => {
    const { w, h, px } = blockAtlas(0, 0)
    const canvas = mutableAtlas(w, h, px)
    // No `image` yet; the resolver stands in for the render system while the atlas loads.
    let source: { width: number; height: number } | undefined
    const layer = new SpriteLayer({ frameWidth: 16, frameHeight: 16, anchorX: 0, anchorY: 0 })
    layer.pixelSource = () => source
    layer.add(0, 0, 16, 16, 0)

    expect(layer.pickIndex(2, 2, { alpha: 10 })).toBe(0) // unreadable pixels: hit can't be ruled out
    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(0)

    // The image arrives; the earlier miss must not have been cached.
    source = canvas
    expect(layer.pickIndex(2, 2, { alpha: 10 })).toBe(0)
    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(-1)
  })

  it('retries a canvas whose pixels were unreadable on first pick instead of caching the failure', () => {
    const { w, h, px } = blockAtlas(0, 0)
    const createElement = document.createElement.bind(document)
    let readable = false
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = createElement(tag)
      if (tag === 'canvas')
        Object.defineProperty(el, 'getContext', {
          configurable: true,
          value: () => (readable ? { drawImage() {}, getImageData: () => ({ data: px }) } : null),
        })
      return el
    })
    const canvas = { width: w, height: h } as unknown as HTMLCanvasElement
    const layer = new SpriteLayer({ image: canvas, frameWidth: 16, frameHeight: 16, anchorX: 0, anchorY: 0 })
    layer.add(0, 0, 16, 16, 0)

    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(0) // unreadable: treated as a hit
    readable = true
    expect(layer.pickIndex(13, 13, { alpha: 10 })).toBe(-1) // now the pixels are actually read
    expect(layer.pickIndex(2, 2, { alpha: 10 })).toBe(0)
  })
})

describe('SpriteLayer grid picking with spacing and margin', () => {
  it('frameRect matches the WebGL grid UV origin/step (margin and spacing included)', () => {
    // Same layout as the "grids honour spacing and margin" GL test: 70x40 atlas,
    // 16px cells, 2px spacing, 3px margin -> 3 columns.
    const atlas = { frameWidth: 16, frameHeight: 16, frameSpacing: 2, frameMargin: 3 }
    const out = { x: 0, y: 0, w: 0, h: 0 }
    const cases: Array<[number, number, number, number, number]> = [
      [0, 3, 3, 16, 16], // margin origin
      [1, 21, 3, 16, 16], // one cell + spacing over
      [4, 21, 21, 16, 16], // second row, column 1
    ]
    for (const [f, x, y, fw, fh] of cases) {
      expect(frameRect(atlas, f, 70, 40, out)).toBe(true)
      expect([out.x, out.y, out.w, out.h]).toEqual([x, y, fw, fh])
      // The GL renderer builds UVs as mg/W + col*(fw+sp)/W, size fw/W (inset 0 here).
      const col = f % 3
      const row = Math.floor(f / 3)
      expect(out.x / 70).toBeCloseTo((3 + col * 18) / 70)
      expect(out.y / 40).toBeCloseTo((3 + row * 18) / 40)
      expect(out.w / 70).toBeCloseTo(16 / 70)
      expect(out.h / 40).toBeCloseTo(16 / 40)
    }
  })

  it('alpha picks land in the offset grid cell, not at a grid computed without margin/spacing', () => {
    // 40x20 atlas: margin 3, spacing 2, 16x16 cells -> 2 columns; cell 1 starts at x=21.
    const w = 40
    const h = 20
    const px = new Uint8ClampedArray(w * h * 4)
    // Opaque 4x4 block at the top-left of cell 1: texels x=21..25, y=3..7.
    for (let y = 3; y < 7; y++) for (let x = 21; x < 25; x++) px[(y * w + x) * 4 + 3] = 255
    const canvas = mutableAtlas(w, h, px)
    const layer = new SpriteLayer({
      image: canvas,
      frameWidth: 16,
      frameHeight: 16,
      frameSpacing: 2,
      frameMargin: 3,
      anchorX: 0,
      anchorY: 0,
    })
    layer.add(0, 0, 16, 16, 1) // frame 1, quad 1:1 with its cell
    // World (1,1) -> texel (22,4): opaque with margin/spacing; a marginless grid would
    // start cell 1 at x=16 and read texel (17,4), which is transparent.
    expect(layer.pickIndex(1, 1, { alpha: 10 })).toBe(0)
    expect(layer.pickIndex(10, 10, { alpha: 10 })).toBe(-1) // texel (31,13): outside the painted block
  })
})
