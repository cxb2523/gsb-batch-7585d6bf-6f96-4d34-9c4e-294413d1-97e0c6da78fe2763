import type { MountedPlayer } from '../helpers'

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountPlayer } from '../helpers'

// vi.mock factories are hoisted above imports, so the fake class and instance
// registry are created inside vi.hoisted and referenced through the returned
// object (destructured bindings can land in a TDZ under hoisting).
const hlsMock = vi.hoisted(() => {
  const instances: any[] = []

  class FakeHls {
    static Events = {
      MANIFEST_PARSED: 'hlsManifestParsed',
      LEVEL_SWITCHED: 'hlsLevelSwitched',
      ERROR: 'hlsError',
    }

    static isSupported() {
      return true
    }

    levels: any[] = []
    currentLevel = -1
    nextLevel = -1
    destroyed = false
    attached: HTMLVideoElement | null = null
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

    attachMedia(video: HTMLVideoElement) {
      this.attached = video
    }

    destroy() {
      this.destroyed = true
      this.handlers.clear()
    }
  }

  return { FakeHls, instances }
})

vi.mock('hls.js', () => ({ default: hlsMock.FakeHls }))

const { FakeHls } = hlsMock
const hlsInstances = hlsMock.instances

function manifest(player: MountedPlayer, heights: number[]) {
  const hls = hlsInstances[hlsInstances.length - 1]
  hls.levels = heights.map((height) => ({ height, bitrate: height * 1000 }))
  hls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: hls.levels })
  return hls
}

function levelSwitched(hls: FakeHls, level: number) {
  hls.emit(FakeHls.Events.LEVEL_SWITCHED, { level })
}

function fatalError(hls: FakeHls, code = 0) {
  hls.emit(FakeHls.Events.ERROR, { fatal: true, response: { code } })
}

describe('usePlayer quality convergence across source switches', () => {
  let player: MountedPlayer

  beforeEach(() => {
    hlsInstances.length = 0
    player = mountPlayer()
  })

  it('clears qualities immediately when a switch starts, before the new manifest parses', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    manifest(player, [720, 480, 360])
    expect(player.state.availableQualities.map((q: { value: number }) => q.value)).toEqual([
      720, 480, 360,
    ])
    expect(player.state.currentQuality).toBe('auto')
    expect(player.state.isHls).toBe(true)

    const switching = player.loadSource('https://example.com/b/index.m3u8')
    // Synchronous part of loadSource has already run: state must be clean.
    expect(player.state.availableQualities).toEqual([])
    expect(player.state.currentQuality).toBe('auto')
    await switching
    // Still clean until the new manifest arrives
    expect(player.state.availableQualities).toEqual([])

    manifest(player, [1080, 720, 480])
    expect(player.state.availableQualities.map((q: { value: number }) => q.value)).toEqual([
      1080, 720, 480,
    ])
  })

  it('destroys the previous HLS instance so its late events cannot write back', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    const first = manifest(player, [720, 480])
    expect(hlsInstances).toHaveLength(1)
    expect(first.destroyed).toBe(false)

    await player.loadSource('https://example.com/b/index.m3u8')
    expect(first.destroyed).toBe(true)
    expect(hlsInstances).toHaveLength(2)

    // The composable's event handlers were torn down with the instance: any
    // manifest/error event still delivered to it must not touch new state.
    first.levels = [{ height: 999, bitrate: 1 }]
    first.emit(FakeHls.Events.MANIFEST_PARSED, {})
    expect(player.state.availableQualities).toEqual([])
    expect(player.state.currentQuality).toBe('auto')
    fatalError(first, 404)
    expect(player.state.error).toBeNull()

    // New instance parses normally and populates fresh state
    const second = manifest(player, [1080, 360])
    expect(player.state.availableQualities.map((q: { value: number }) => q.value)).toEqual([
      1080, 360,
    ])
    expect(second.destroyed).toBe(false)
  })

  it('restores a manually selected height on the next HLS source when the same height exists', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    const first = manifest(player, [720, 480, 360])

    player.controls.setQuality(480)
    expect(first.nextLevel).toBe(1)
    expect(player.state.currentQuality).toBe(480)
    levelSwitched(first, 1)
    expect(player.state.currentQuality).toBe(480)

    await player.loadSource('https://example.com/b/index.m3u8')
    expect(player.state.currentQuality).toBe('auto')
    const second = manifest(player, [1080, 720, 480, 360])
    // Same height (480) present → auto-restored and applied via nextLevel
    expect(player.state.currentQuality).toBe(480)
    expect(second.nextLevel).toBe(
      second.levels.findIndex((l: { height: number }) => l.height === 480),
    )
  })

  it('falls back to Auto and reflects it in state when the new stream lacks the picked height', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    manifest(player, [720, 480])
    player.controls.setQuality(480)

    await player.loadSource('https://example.com/b/index.m3u8')
    const second = manifest(player, [1080, 720, 240])
    expect(player.state.currentQuality).toBe('auto')
    expect(second.nextLevel).toBe(-1)
    // Auto remains the selection even after ABR level switches
    levelSwitched(second, 0)
    expect(player.state.currentQuality).toBe('auto')
  })

  it('keeps the manual preference across several HLS switches and forgets it after Auto is chosen', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    manifest(player, [720, 480])
    player.controls.setQuality(720)

    await player.loadSource('https://example.com/b/index.m3u8')
    manifest(player, [720, 360])
    expect(player.state.currentQuality).toBe(720)

    await player.loadSource('https://example.com/c/index.m3u8')
    manifest(player, [720, 480, 360])
    expect(player.state.currentQuality).toBe(720)

    player.controls.setQuality('auto')
    expect(player.state.currentQuality).toBe('auto')

    await player.loadSource('https://example.com/d/index.m3u8')
    manifest(player, [720, 480])
    expect(player.state.currentQuality).toBe('auto')
  })

  it('hides the quality menu on non-HLS sources and keeps it hidden while manifest is pending', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    manifest(player, [720, 480])
    expect(player.state.isHls).toBe(true)

    // Switch to mp4: no qualities, flag flips off synchronously
    await player.loadSource('https://example.com/movie.mp4')
    expect(player.state.isHls).toBe(false)
    expect(player.state.availableQualities).toEqual([])
    expect(player.state.currentQuality).toBe('auto')
    expect(player.video.getAttribute('src')).toBe('https://example.com/movie.mp4')

    // Back to HLS: flag on but the quality entry stays absent until parse
    const switching = player.loadSource('https://example.com/b/index.m3u8')
    expect(player.state.isHls).toBe(true)
    expect(player.state.availableQualities).toEqual([])
    await switching
    manifest(player, [540, 360])
    expect(player.state.availableQualities).toHaveLength(2)
  })

  it('surfaces fatal errors only from the live HLS instance', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    const first = manifest(player, [720])

    await player.loadSource('https://example.com/b/index.m3u8')
    // Old instance is detached: its (already removed) handlers can't fire, and
    // the identity/token guard would reject them anyway.
    fatalError(first, 404)
    expect(player.state.error).toBeNull()
    expect(player.state.isLoading).toBe(true)

    const second = manifest(player, [480])
    fatalError(second, 404)
    expect(player.state.error).toMatchObject({ code: 404, type: 'network' })
    expect(second.destroyed).toBe(true)
  })

  it('deduplicates equal heights and sorts levels high to low', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    const hls = manifest(player, [360, 720, 720, 480, 360])
    expect(hls.levels).toHaveLength(5) // mock keeps raw levels untouched
    expect(player.state.availableQualities.map((q: { value: number }) => q.value)).toEqual([
      720, 480, 360,
    ])
  })

  it('ignores setQuality calls when no HLS instance is active', async () => {
    await player.loadSource('https://example.com/movie.mp4')
    expect(() => player.controls.setQuality(720)).not.toThrow()
    expect(player.state.currentQuality).toBe('auto')
  })

  it('keeps only the latest source alive across rapid sequential switches', async () => {
    await player.loadSource('https://example.com/a/index.m3u8')
    expect(hlsInstances).toHaveLength(1)
    expect(hlsInstances[0].destroyed).toBe(false)

    await player.loadSource('https://example.com/b/index.m3u8')
    expect(hlsInstances).toHaveLength(2)
    expect(hlsInstances[0].destroyed).toBe(true)
    await player.loadSource('https://example.com/c/index.m3u8')
    expect(hlsInstances).toHaveLength(3)

    const live = hlsInstances.at(-1)!
    expect(live.destroyed).toBe(false)
    manifest(player, [720])
    expect(player.state.availableQualities).toHaveLength(1)
    expect(player.state.availableQualities[0].value).toBe(720)
  })
})
