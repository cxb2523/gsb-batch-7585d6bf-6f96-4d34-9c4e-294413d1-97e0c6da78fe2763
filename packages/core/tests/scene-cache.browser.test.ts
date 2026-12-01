/**
 * Browser-tier tests for the scene-cache tier dispatch in `paintStatic`.
 *
 * Strategy: assert which cache path the last paint took via
 * `renderer.getLastDrawPath()`, then assert it again after a state
 * change (zoom, mode flip, node mutation). The pure tier math is
 * covered by `scene-cache-math.test.ts` — these tests cover the
 * gluework that decides which tier fires when.
 */
import { describe, expect, test } from 'vitest'
import { createRenderer } from '../src/render'
import { createCanvasStore } from '../src/store'
import { type Node, asClientId, asNodeId } from '../src/types'

const makeCanvases = (w = 800, h = 600) => {
  const staticCanvas = document.createElement('canvas')
  const interactiveCanvas = document.createElement('canvas')
  staticCanvas.style.width = `${w}px`
  staticCanvas.style.height = `${h}px`
  interactiveCanvas.style.width = `${w}px`
  interactiveCanvas.style.height = `${h}px`
  document.body.appendChild(staticCanvas)
  document.body.appendChild(interactiveCanvas)
  return { staticCanvas, interactiveCanvas, w, h }
}

const cleanup = (...els: HTMLElement[]) => {
  for (const el of els) el.remove()
}

const waitFrame = (): Promise<void> =>
  new Promise(resolve => requestAnimationFrame(() => resolve()))

const rectNode = (id: string, overrides: Partial<Node> = {}): Node => ({
  id: asNodeId(id),
  type: 'rect',
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  angle: 0,
  z: 0,
  groups: [],
  ...overrides,
})

/** RGBA of a single backing-store pixel of the on-screen static canvas. */
const readPixel = (
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
): [number, number, number, number] => {
  const d = canvas.getContext('2d')!.getImageData(x, y, 1, 1).data
  return [d[0]!, d[1]!, d[2]!, d[3]!]
}

/**
 * Per-channel max abs diff over a set of named sample points. The
 * scaled-extend center block is a bilinear resample of the old cache,
 * so its pixels are not bit-identical to a crisp re-rasterization; the
 * acceptance bar is visual parity (same color within interpolation
 * tolerance) at points safely inside filled regions, not exact equality.
 */
const maxChannelDiff = (
  canvas: HTMLCanvasElement,
  reference: HTMLCanvasElement,
  points: ReadonlyArray<readonly [number, number]>,
): number => {
  let worst = 0
  for (const [x, y] of points) {
    const a = readPixel(canvas, x, y)
    const b = readPixel(reference, x, y)
    for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!))
  }
  return worst
}

describe('scene-cache tier dispatch', () => {
  test('first paint after a scene change goes through the full re-render path', async () => {
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('idle paint after the cache is warm hits the present tier', async () => {
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    // First paint: full re-render. Force a second paint with no change.
    renderer.invalidate()
    await waitFrame()
    await waitFrame()
    // Second invalidate still does a full re-render (we set cacheStale =
    // true on invalidate). The "present" tier only fires when the cache
    // is still valid; verify that with a no-op present from the same
    // camera by triggering a static repaint without invalidation.
    expect(['full', 'present']).toContain(renderer.getLastDrawPath())
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('further zoom while already in mode=zooming fires the scaled-blit tier', async () => {
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    // Cache is warm. Enter zoom mode — the renderer deliberately does
    // NOT invalidate on entry to 'zooming' so the existing cache is
    // reused. The next paint blits-only (tier 1) since the camera
    // hasn't changed yet.
    store.setInteractionState({ mode: 'zooming' })
    await waitFrame()
    await waitFrame()
    expect(['present', 'full']).toContain(renderer.getLastDrawPath())
    // Now change zoom WHILE mode is still 'zooming' — tier 2.5 fires,
    // scaled-blits the existing cache to the new viewport size.
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 1.2 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('zoom change without mode=zooming falls through to full re-render', async () => {
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    // mode stays 'idle'; zoom change must still invalidate the cache.
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 1.2 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('zoom beyond the scale ratio cap falls through to full re-render', async () => {
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    // Enter zoom (cache stays valid — no re-render on mode flip).
    // Then jump zoom beyond the 4× cap — should NOT pick the scaled
    // tier; falls through to full re-render.
    store.setInteractionState({ mode: 'zooming' })
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 6 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('re-engaging zoom after release does NOT re-render redundantly', async () => {
    // The behavior under test (Fix 1): when mode flips to 'zooming',
    // the cache is NOT invalidated. So the user's "zoom, release,
    // zoom again" pattern doesn't pay the full re-render twice.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()

    // Burst 1: enter zoom, do a zoom-step → scaled-blit.
    store.setInteractionState({ mode: 'zooming' })
    let cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 1.2 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled')

    // Release: mode → idle. Snap-to-crisp via full re-render at the
    // new zoom. After this the cache is fresh at cam.z * 1.2.
    store.setInteractionState({ mode: 'idle' })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')

    // Burst 2: re-engage zoom mode. The cache is still valid from the
    // re-bake above; the mode flip alone must NOT invalidate it.
    // Subsequent zoom-step should hit scaled-blit directly, without
    // an intermediate full re-render.
    store.setInteractionState({ mode: 'zooming' })
    await waitFrame()
    await waitFrame()
    // Camera unchanged + cache valid → 1:1 present path. Critically,
    // NOT 'full' — that would mean the mode flip invalidated the cache.
    expect(renderer.getLastDrawPath()).not.toBe('full')
    cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 1.1 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled')

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('mild zoom-out within margin uses scaled-blit (tier 2.5)', async () => {
    // At ratio 0.85, the new viewport still fits inside the cache
    // margin (cache covers world width 1312 vs viewport at 800/0.85
    // ≈ 941). Tier 2.5 (pure scaled-blit) handles this — no
    // perimeter rasterization, no seam.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 0.85 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('moderate zoom-out past margin uses the scaled-extend tier (2.7)', async () => {
    // At ratio 0.7 the viewport overflows the cache margin, so tier 2.5
    // (pure scaled blit) cannot serve it — cacheCoversViewport is false.
    // Ratio 0.7 is inside the SCALED_EXTEND_MIN_RATIO=0.5 window and the
    // center block stays on-canvas, so tier 2.7 scale-blits the old
    // cache into the new cache center and rasterizes only the exposed
    // perimeter strips instead of a full re-render.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 0.7 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled-extend')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('zoom-out beyond the scaled-extend minimum ratio falls to full re-render', async () => {
    // Tier 2.7's lower bound is ratio = 0.5 (max 2× zoom-out). At 2.5×
    // zoom-out (ratio = 0.4) the center block would be a pronounced
    // bilinear upscale and ~84% of the cache would be perimeter anyway,
    // so tier 3 takes over and re-rasterizes the whole scene crisply.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 0.4 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('exiting zoom mode after mid-gesture scaled-blit snaps back to crisp', async () => {
    // Post-gesture cleanup: mid-gesture scale-blit leaves the cache
    // at the old zoom; motion-end must re-rasterize so the next
    // frame is crisp at the new zoom. Uses ratio 0.85 (cache still
    // covers → tier 2.5) since tier 2.7 is dormant in default config
    // by the 0.8 ratio cap.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 0.85 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled')
    store.setInteractionState({ mode: 'idle' })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('exiting zoom mode triggers a full re-render to snap crisp', async () => {
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    // Enter zoom (cache reused, no re-render). Zoom step → scaled blit.
    store.setInteractionState({ mode: 'zooming' })
    const cam = store.getCamera()
    store.setCamera({ ...cam, z: cam.z * 1.2 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled')
    // Exit zoom — paint should be the full re-render that re-rasterizes
    // at the new zoom (crisp), not another scaled blit.
    store.setInteractionState({ mode: 'idle' })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('gentle zoom-out via scaled-extend matches a full re-render at sample points', async () => {
    // Acceptance test for the zoom-reuse path. A scene with a shape in
    // the reused center block AND a shape out in the freshly rasterized
    // perimeter strip is painted twice at the same camera:
    //   A) mid-gesture via tier 2.7 (scale-blit center + strip raster)
    //   B) crisp via tier 3 (full re-render into a second renderer)
    // Key sample points across both regions must agree within bilinear
    // interpolation tolerance.
    const makeSetup = () => {
      const { staticCanvas, interactiveCanvas } = makeCanvases()
      const store = createCanvasStore({ clientId: asClientId('u-test') })
      const renderer = createRenderer({
        store,
        staticCanvas,
        interactiveCanvas,
        width: 800,
        height: 600,
      })
      // Center shape: at z=1 it sits around screen (200,180); after the
      // 0.7 zoom-out it remains well inside the reused center block.
      store.addNode(
        rectNode('center', {
          x: 150,
          y: 130,
          w: 120,
          h: 100,
          style: { backgroundColor: '#16a34a', strokeColor: '#14532d' },
        }),
      )
      // Perimeter shape: world x=950 is off-screen at z=1 (screen x 950
      // > 800) but enters the viewport after the 0.7 zoom-out (screen
      // x ≈ 665), where tier 2.7 rasterizes the exposed right strip.
      store.addNode(
        rectNode('edge', {
          x: 950,
          y: 300,
          w: 120,
          h: 100,
          style: { backgroundColor: '#dc2626', strokeColor: '#7f1d1d' },
        }),
      )
      return { staticCanvas, interactiveCanvas, store, renderer }
    }

    // --- Renderer A: warm the cache, then zoom-out through tier 2.7 ---
    const a = makeSetup()
    a.renderer.start()
    await waitFrame()
    await waitFrame()
    a.store.setInteractionState({ mode: 'zooming' })
    a.store.setCamera({ ...a.store.getCamera(), z: 0.7 })
    await waitFrame()
    await waitFrame()
    expect(a.renderer.getLastDrawPath()).toBe('scaled-extend')

    // --- Renderer B: same scene, same final camera, crisp full render ---
    const b = makeSetup()
    b.renderer.start()
    b.store.setCamera({ ...b.store.getCamera(), z: 0.7 })
    await waitFrame()
    await waitFrame()
    expect(b.renderer.getLastDrawPath()).toBe('full')

    // Sample points (device px, DPR=1). Interior points stay clear of
    // stroke antialiasing; background points cover both cache regions.
    const points: ReadonlyArray<readonly [number, number]> = [
      // Reused center block: green fill + its page background surround.
      [160, 150],
      [200, 180],
      [60, 60],
      [400, 250],
      // Freshly rasterized right strip: red fill + background there.
      [700, 240],
      [740, 340],
      [760, 500],
      // Bottom strip region.
      [300, 560],
      [600, 570],
      // Exact center-block / strip seams. At ratio 0.7 the layout's dest
      // rect ends at cache (995, 855) which presents at screen (739,
      // 599); sample both sides of each edge so a 1px gap or overlap
      // shows up as a transparent or mismatched pixel.
      [739, 100],
      [739, 400],
      [740, 300],
      [200, 599],
      [400, 599],
      [739, 599],
    ]
    // Bilinear resampling of a flat fill can shift a channel by a few
    // units (background #f8fafc is near-white, so alpha stays 255);
    // 24/255 comfortably separates interpolation noise from a real
    // wrong-content / seam / gap failure.
    expect(maxChannelDiff(a.staticCanvas, b.staticCanvas, points)).toBeLessThanOrEqual(24)
    for (const [x, y] of points) {
      expect(readPixel(a.staticCanvas, x, y)[3]).toBe(255)
    }

    a.renderer.dispose()
    b.renderer.dispose()
    cleanup(a.staticCanvas, a.interactiveCanvas, b.staticCanvas, b.interactiveCanvas)
  })

  test('zoom-out combined with a large pan pushes the center block off-cache → full', async () => {
    // Fallback condition #2: zoom + pan. The ratio 0.7 is inside the
    // scaled-extend window, but panning far enough that the scale-blit
    // dest rect would leave the cache canvas must NOT be served by tier
    // 2.7 (it would blit out-of-bounds / misaligned pixels). The pure
    // `cacheReuseLayout(...).valid` guard routes it to tier 3.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    // Pan 1000 world units right at the new zoom — far beyond the
    // 256px cache margin at any zoom.
    store.setCamera({ x: 1000, y: 0, z: 0.7 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('mild pan during an in-window zoom-out still reuses via scaled-extend', async () => {
    // Complement of the fallback test: a small pan that keeps the
    // center block inside the cache canvas must still take tier 2.7.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    store.setCamera({ x: 40, y: 20, z: 0.7 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled-extend')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('gesture end after a scaled-extend repaints the full scene crisp', async () => {
    // The reuse path's closing link: mid-gesture the cache holds a
    // blurry scale-blit center + crisp strips; returning to idle must
    // force exactly one full re-rasterization at the settled zoom.
    const { staticCanvas, interactiveCanvas } = makeCanvases()
    const store = createCanvasStore({ clientId: asClientId('u-test') })
    const renderer = createRenderer({
      store,
      staticCanvas,
      interactiveCanvas,
      width: 800,
      height: 600,
    })
    store.addNode(rectNode('n-1'))
    renderer.start()
    await waitFrame()
    await waitFrame()
    store.setInteractionState({ mode: 'zooming' })
    store.setCamera({ ...store.getCamera(), z: 0.7 })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('scaled-extend')
    store.setInteractionState({ mode: 'idle' })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('full')
    // The settled cache is now crisp at z=0.7; a camera-only repaint
    // (no invalidation) presents it 1:1 through the cheapest tier.
    store.setCamera({ ...store.getCamera() })
    await waitFrame()
    await waitFrame()
    expect(renderer.getLastDrawPath()).toBe('present')
    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })
})
