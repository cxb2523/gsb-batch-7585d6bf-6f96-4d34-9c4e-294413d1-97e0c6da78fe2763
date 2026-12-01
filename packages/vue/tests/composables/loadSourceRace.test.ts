// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

import { flush, mountPlayer } from '../helpers'

// Dedicated race-condition suite: the dynamic `import('hls.js')` is made
// controllable so continuations resume at precise moments, like a real
// network-bound module load (the default mock resolves on the microtask queue
// and cannot reproduce interleaving across two synchronous loadSource calls).
const raceMock = vi.hoisted(() => {
  const instances: any[] = []
  let resolveModule: (() => void) | null = null
  // The mocked module namespace resolves only when the test calls resolve().
  const modulePromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveModule = () => resolve({ default: DeferredHls })
  })

  class DeferredHls {
    static Events = {
      MANIFEST_PARSED: 'hlsManifestParsed',
      LEVEL_SWITCHED: 'hlsLevelSwitched',
      ERROR: 'hlsError',
    }

    static isSupported() {
      return true
    }

    levels: any[] = []
    nextLevel = -1
    destroyed = false
    loadedSrc: string | null = null
    private handlers = new Map<string, ((event: string, data: unknown) => void)[]>()

    constructor() {
      instances.push(this)
    }

    on(event: string, handler: (event: string, data: unknown) => void) {
      const list = this.handlers.get(event) ?? []
      list.push(handler)
      this.handlers.set(event, list)
    }

    emit(event: string, data: unknown = {}) {
      for (const handler of this.handlers.get(event) ?? []) handler(event, data)
    }

    loadSource(src: string) {
      this.loadedSrc = src
    }

    attachMedia() {}

    destroy() {
      this.destroyed = true
      this.handlers.clear()
    }
  }

  return { instances, modulePromise, resolve: () => resolveModule?.() }
})

// The factory awaits the controllable promise, so the composable's continuation
// after `await import('hls.js')` stays suspended until the test resolves it.
vi.mock('hls.js', async () => raceMock.modulePromise)

describe('usePlayer loadSource race conditions', () => {
  it('converges overlapping cold-import loads on the newest source with one live instance', async () => {
    raceMock.instances.length = 0
    const player = mountPlayer()

    // Two switches start while the (single, shared) dynamic import is pending.
    const first = player.loadSource('https://example.com/a/index.m3u8')
    const second = player.loadSource('https://example.com/b/index.m3u8')
    expect(raceMock.instances).toHaveLength(0)

    raceMock.resolve()
    await Promise.all([first, second])
    await flush()

    // Each queued attach runs in order: A goes live, then B tears it down and
    // becomes the single surviving instance. No source is left without a player.
    expect(raceMock.instances).toHaveLength(2)
    const [instanceA, instanceB] = raceMock.instances
    expect(instanceA.destroyed).toBe(true)
    expect(instanceA.loadedSrc).toBe('https://example.com/a/index.m3u8')
    expect(instanceB.destroyed).toBe(false)
    expect(instanceB.loadedSrc).toBe('https://example.com/b/index.m3u8')
    expect(player.state.isHls).toBe(true)

    // A further (now warm) switch adds one more and destroys the previous live.
    const third = player.loadSource('https://example.com/c/index.m3u8')
    await third
    await flush()
    expect(raceMock.instances).toHaveLength(3)
    expect(instanceB.destroyed).toBe(true)
    expect(raceMock.instances.at(-1).loadedSrc).toBe('https://example.com/c/index.m3u8')
    expect(raceMock.instances.at(-1).destroyed).toBe(false)
  })

  it('destroys the live instance of the previous source before a new one attaches', async () => {
    raceMock.instances.length = 0
    const player = mountPlayer()

    const firstLoad = player.loadSource('https://example.com/a/index.m3u8')
    raceMock.resolve()
    await firstLoad
    await flush()
    expect(raceMock.instances).toHaveLength(1)
    expect(raceMock.instances[0].destroyed).toBe(false)

    // Module is already cached, so this continuation runs on the microtask
    // queue; the start of the switch still tears down the old instance first.
    const next = player.loadSource('https://example.com/b/index.m3u8')
    await next
    await flush()

    const live = raceMock.instances.at(-1)
    expect(live.destroyed).toBe(false)
    expect(live.loadedSrc).toBe('https://example.com/b/index.m3u8')
    expect(raceMock.instances.slice(0, -1).every((h) => h.destroyed)).toBe(true)
  })

  it('does not apply manifest events from an instance that was superseded mid-flight', async () => {
    raceMock.instances.length = 0
    const player = mountPlayer()
    const load = player.loadSource('https://example.com/a/index.m3u8')
    raceMock.resolve()
    await load
    await flush()

    const only = raceMock.instances[0]
    only.levels = [{ height: 720, bitrate: 1 }]
    only.emit('hlsManifestParsed', {})
    expect(player.state.availableQualities).toHaveLength(1)

    // Switch away, then simulate a late manifest event on the destroyed instance.
    const next = player.loadSource('https://example.com/b/index.m3u8')
    await next
    await flush()
    expect(only.destroyed).toBe(true)

    only.emit('hlsManifestParsed', {})
    // The stale event's handlers were removed by destroy(); even a re-registered
    // late listener would be rejected by the token/identity guard.
    expect(player.state.availableQualities).toEqual([])
    expect(player.state.currentQuality).toBe('auto')
  })
})
