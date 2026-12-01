import type { Track } from '@vue-player/core'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { usePlayer } from '../src/composables/usePlayer'

export interface MountedPlayer {
  video: HTMLVideoElement
  state: any
  controls: any
  player: any
  loadSource: (src: string) => Promise<void>
  reconcileTracks: (tracks: readonly Track[]) => void
  refreshTrackModes: () => void
}

// happy-dom returns a brand-new TextTrack wrapper on every `el.track` access,
// each with a no-op `mode` setter defaulting to 'showing'. Real browsers hand
// back one stable TextTrack per <track> element, created in 'disabled' mode
// with a working setter. Cache the wrapper per element and patch its mode.
export function patchTextTrackModePrototype() {
  const element = HTMLTrackElement.prototype as HTMLTrackElement & {
    __nativeTrack?: TextTrack
  }
  const descriptor = Object.getOwnPropertyDescriptor(element, 'track')
  if (!descriptor?.get || element.__nativeTrack !== undefined) return

  const nativeGet = descriptor.get
  Object.defineProperty(element, 'track', {
    configurable: true,
    enumerable: true,
    get(this: HTMLTrackElement & { __vpCachedTrack?: TextTrack }) {
      if (!this.__vpCachedTrack) {
        const track = nativeGet.call(this) as TextTrack & { __vpMode?: TextTrackMode }
        let mode: TextTrackMode = 'disabled'
        Object.defineProperty(track, 'mode', {
          configurable: true,
          enumerable: true,
          get: () => mode,
          set: (value: TextTrackMode) => {
            mode = value
          },
        })
        this.__vpCachedTrack = track
      }
      return this.__vpCachedTrack
    },
  })
  element.__nativeTrack = nativeGet
}

export function enableTrackMode(video: HTMLVideoElement) {
  patchTextTrackModePrototype()
  // Touch each track once so the cached wrapper exists in 'disabled' mode.
  for (const el of Array.from(video.querySelectorAll<HTMLTrackElement>('track'))) {
    void el.track
  }
}

export function addTrack(video: HTMLVideoElement, track: Track) {
  const el = document.createElement('track')
  el.setAttribute('src', track.src)
  el.setAttribute('label', track.label)
  el.setAttribute('srclang', track.language)
  el.setAttribute('kind', track.kind ?? 'subtitles')
  if (track.default) el.default = true
  video.appendChild(el)
  enableTrackMode(video)
  return el
}

// Mimic Vue's v-for replacement when the `tracks` prop changes: every old
// <track> element leaves the DOM and the new list is rendered fresh.
export function replaceTracks(video: HTMLVideoElement, tracks: readonly Track[]) {
  for (const el of Array.from(video.querySelectorAll<HTMLTrackElement>('track'))) {
    el.remove()
  }
  for (const track of tracks) addTrack(video, track)
}

/**
 * Mount the real usePlayer composable inside a tiny host component so its
 * onMounted/onUnmounted lifecycle hooks run normally.
 */
export function mountPlayer(): MountedPlayer {
  const holder = {} as MountedPlayer

  const Host = defineComponent({
    setup() {
      const videoRef = ref<HTMLVideoElement | null>(null)
      const player = usePlayer(videoRef)
      Object.defineProperty(holder, 'video', {
        configurable: true,
        enumerable: true,
        get: () => videoRef.value,
      })
      holder.state = player.state
      holder.controls = player.controls
      holder.loadSource = player.loadSource
      holder.reconcileTracks = player.reconcileTracks
      holder.refreshTrackModes = player.refreshTrackModes
      holder.player = player
      return () => h('video', { ref: videoRef })
    },
  })

  mount(Host)
  return holder
}

export function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
