import type { PlayerError, PlayerState, Track } from '@vue-player/core'
import type { Ref } from 'vue'
import {
  createNativeAdapter,
  detectSourceType,
  enterFullscreen,
  exitFullscreen,
  getFullscreenElement,
} from '@vue-player/core'
import { onMounted, onUnmounted, reactive, readonly } from 'vue'

export interface PlayerControls {
  play: () => Promise<void>
  pause: () => void
  seek: (seconds: number) => void
  setVolume: (value: number) => void
  toggleMute: () => void
  setSpeed: (rate: number) => void
  setQuality: (value: number | 'auto') => void
  setTrack: (track: Track | null) => void
  toggleFullscreen: () => Promise<void>
  togglePiP: () => Promise<void>
  retry: () => void
}

const ERROR_MESSAGES: Record<number, string> = {
  1: 'Playback was aborted.',
  2: 'Network error — could not load the video.',
  3: 'The video format is not supported by your browser.',
  4: 'Video not found or format not supported.',
}

function makeDefaultState(): PlayerState {
  return {
    isPlaying: false,
    isPaused: true,
    isEnded: false,
    isLoading: false,
    isBuffering: false,
    currentTime: 0,
    duration: 0,
    buffered: 0,
    volume: 1,
    isMuted: false,
    isFullscreen: false,
    isPiP: false,
    isLive: false,
    isHls: false,
    currentQuality: 'auto',
    availableQualities: [],
    playbackRate: 1,
    currentTrack: null,
    availableTracks: [],
    error: null,
  }
}

export function usePlayer(videoRef: Ref<HTMLVideoElement | null>) {
  const state = reactive<PlayerState>(makeDefaultState())

  let nativeAdapter: ReturnType<typeof createNativeAdapter> | null = null
  let hlsInstance: any = null
  let lastSrc = ''
  // Monotonic id of the latest loadSource call — event callbacks use it to
  // reject events from superseded instances.
  let loadToken = 0
  // Serialises the attach step so the last source always lands, even when
  // several switches overlap while the dynamic hls.js import is still pending.
  let loadChain: Promise<void> = Promise.resolve()
  // Cached module promise so hls.js is evaluated at most once.
  let hlsModulePromise: Promise<any> | null = null
  // Latest track list handed to the player — reconciled against on every switch
  let currentTracks: readonly Track[] = []
  // Height the user picked manually in this session, restored on the next HLS source
  let preferredQuality: number | null = null
  // Tracks the user explicitly turned off — must not be re-enabled by default fallbacks
  let trackExplicitlyOff = false

  function clearVideo() {
    const video = videoRef.value
    if (!video) return
    video.pause()
    video.removeAttribute('src')
    video.load()
  }

  function destroyAdapters() {
    nativeAdapter?.destroy()
    nativeAdapter = null
    if (hlsInstance) {
      // Detach/destroy synchronously so late manifest/error events from the old
      // instance can never write back into the state of the new source.
      hlsInstance.destroy()
      hlsInstance = null
    }
    // Always clear video element between source switches
    clearVideo()
  }

  function syncFromVideo(video: HTMLVideoElement) {
    state.isPlaying = !video.paused && !video.ended
    state.isPaused = video.paused
    state.isEnded = video.ended
    state.currentTime = video.currentTime
    state.duration = Number.isFinite(video.duration) ? video.duration : 0
    state.volume = video.volume
    state.isMuted = video.muted
    state.playbackRate = video.playbackRate
    state.isLive = video.duration === Infinity
    if (video.buffered.length > 0) {
      state.buffered = video.buffered.end(video.buffered.length - 1)
    }
  }

  // Keep the <video> element's TextTrack modes in sync with state.currentTrack.
  // Browsers reset every track to 'disabled' on video.load(), so this is also
  // re-applied after a new source finishes loading (see refreshTrackModes).
  function applyTrackModes(video: HTMLVideoElement) {
    const track = state.currentTrack
    Array.from(video.querySelectorAll<HTMLTrackElement>('track')).forEach((el) => {
      const t = el.track
      const isActive = track !== null && t.language === track.language && t.label === track.label
      t.mode = isActive ? 'hidden' : 'disabled'
    })
  }

  // Reconcile the subtitle selection with a (possibly new) track list:
  // keep the current track when it still exists, otherwise fall back to the
  // default track (unless the user turned subtitles off) or disable everything.
  function reconcileTracks(tracks: readonly Track[]) {
    currentTracks = tracks
    state.availableTracks = [...tracks]

    const current = state.currentTrack
    const video = videoRef.value
    if (
      current &&
      tracks.some((t) => t.language === current.language && t.label === current.label)
    ) {
      // The selection survives, but <track> elements may have been replaced by
      // a v-for re-render — re-assert modes on the fresh DOM nodes.
      if (video) applyTrackModes(video)
      return
    }

    if (!trackExplicitlyOff) {
      const fallback = tracks.find((t) => t.default) ?? null
      state.currentTrack = fallback
    } else {
      state.currentTrack = null
    }

    if (video) applyTrackModes(video)
  }

  // Browsers reset TextTrack.mode asynchronously after video.load(); call this
  // once the new source reports canplay to re-assert the converged selection.
  function refreshTrackModes() {
    const video = videoRef.value
    if (video) applyTrackModes(video)
  }

  function loadSource(src: string) {
    const video = videoRef.value
    if (!video) return Promise.resolve()

    const token = ++loadToken
    lastSrc = src

    // ─── Clean convergence at switch start ───
    // Reconcile subtitles before tearing anything down (the old <track>
    // elements are still in the DOM at this point).
    reconcileTracks(currentTracks)
    // Destroy the old HLS instance first so its late manifest/error callbacks
    // can never touch the state being reset below.
    destroyAdapters()

    state.error = null
    state.isLoading = true
    state.isBuffering = false
    state.currentTime = 0
    state.duration = 0
    state.buffered = 0
    state.isLive = false
    // Quality menu state is emptied immediately — no stale levels from the
    // previous stream can remain visible while the new manifest is pending.
    state.availableQualities = []
    state.currentQuality = 'auto'

    const type = detectSourceType(src)
    state.isHls = type === 'hls'

    // The attach step is queued behind any in-flight attach. When this turn
    // runs it again tears down whatever an earlier queued turn attached, so the
    // chain always converges on exactly one live instance for the newest src.
    loadChain = loadChain.then(() => attachSource(token, src, type, video))
    return loadChain
  }

  async function attachSource(
    token: number,
    src: string,
    type: ReturnType<typeof detectSourceType>,
    video: HTMLVideoElement,
  ) {
    if (type !== 'hls') {
      if (token !== loadToken) return
      nativeAdapter = createNativeAdapter(video)
      nativeAdapter.load(src)
      return
    }

    try {
      if (!hlsModulePromise) hlsModulePromise = import('hls.js')
      const { default: Hls } = await hlsModulePromise

      if (!Hls.isSupported()) {
        // Safari — native HLS support (no JS quality menu available)
        if (token !== loadToken) return
        state.isHls = false
        video.src = src
        return
      }

      const hls = new Hls({ enableWorker: true })
      const sourceToken = src

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (token !== loadToken || hlsInstance !== hls || lastSrc !== sourceToken) return

        const seen = new Set<number>()
        const levels = (hls.levels as any[])
          .map((level, i) => ({
            value: level.height as number,
            label: level.height ? `${level.height}p` : `Level ${i}`,
            bitrate: level.bitrate as number,
          }))
          .filter((q) => {
            if (seen.has(q.value)) return false
            seen.add(q.value)
            return true
          })
          .sort((a, b) => b.value - a.value)
        state.availableQualities = levels

        // Restore the user's manual pick when the new stream offers the same
        // height; otherwise honestly fall back to Auto.
        const wanted = preferredQuality
        const match = wanted !== null ? levels.find((q) => q.value === wanted) : undefined
        if (match) {
          const idx = (hls.levels as any[]).findIndex((l) => l.height === match.value)
          if (idx !== -1) {
            hls.nextLevel = idx
            state.currentQuality = match.value
            return
          }
        }
        state.currentQuality = 'auto'
      })

      hls.on(Hls.Events.LEVEL_SWITCHED, (_: unknown, data: any) => {
        if (token !== loadToken || hlsInstance !== hls || lastSrc !== sourceToken) return
        // Only update displayed quality while ABR is driving switches
        if (state.currentQuality === 'auto') return
        const level = (hls.levels as any[])[data.level]
        if (level && level.height !== state.currentQuality) {
          // nextLevel has fully applied — confirm it
          state.currentQuality = level.height
        }
      })

      hls.on(Hls.Events.ERROR, (_: unknown, data: any) => {
        if (token !== loadToken || hlsInstance !== hls || lastSrc !== sourceToken) return
        if (!data.fatal) return
        const code = (data as any).response?.code ?? 0
        const isNotFound = code === 404
        state.error = {
          code,
          message: isNotFound
            ? 'Stream not found (404).'
            : 'Failed to load the stream. Check the URL or try again.',
          type: 'network',
        }
        state.isLoading = false
        state.isBuffering = false
        if (hlsInstance === hls) {
          hls.destroy()
          hlsInstance = null
        }
      })

      hls.loadSource(src)
      hls.attachMedia(video)

      // A newer queued turn may already have superseded this one. Its chain
      // continuation runs after this returns and will destroyAdapters() again;
      // destroy here as well so a superseded instance is never the live one.
      if (token !== loadToken) {
        hls.destroy()
        return
      }
      hlsInstance = hls
    } catch {
      if (token !== loadToken) return
      state.error = { code: 0, message: 'Failed to initialize HLS player.', type: 'source' }
      state.isLoading = false
    }
  }

  function onFullscreenChange() {
    state.isFullscreen = !!document.fullscreenElement
  }

  function attachListeners(video: HTMLVideoElement) {
    video.addEventListener('loadstart', () => {
      state.isLoading = true
      state.error = null
    })
    video.addEventListener('loadedmetadata', () => {
      syncFromVideo(video)
    })
    video.addEventListener('canplay', () => {
      state.isLoading = false
      // Re-assert TextTrack modes the browser reset during video.load()
      refreshTrackModes()
    })
    video.addEventListener('waiting', () => {
      state.isBuffering = true
    })
    video.addEventListener('playing', () => {
      state.isBuffering = false
      syncFromVideo(video)
    })
    video.addEventListener('play', () => syncFromVideo(video))
    video.addEventListener('pause', () => {
      state.isBuffering = false
      syncFromVideo(video)
    })
    video.addEventListener('ended', () => syncFromVideo(video))
    video.addEventListener('timeupdate', () => syncFromVideo(video))
    video.addEventListener('volumechange', () => syncFromVideo(video))
    video.addEventListener('durationchange', () => syncFromVideo(video))
    video.addEventListener('progress', () => syncFromVideo(video))
    video.addEventListener('ratechange', () => {
      state.playbackRate = video.playbackRate
    })
    video.addEventListener('error', () => {
      const err = video.error
      if (!err) return
      const typeMap: Record<number, PlayerError['type']> = {
        [MediaError.MEDIA_ERR_NETWORK]: 'network',
        [MediaError.MEDIA_ERR_DECODE]: 'decode',
        [MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED]: 'source',
      }
      state.error = {
        code: err.code,
        message: ERROR_MESSAGES[err.code] ?? err.message ?? 'Unknown playback error.',
        type: typeMap[err.code] ?? 'unknown',
      }
      state.isLoading = false
      state.isBuffering = false
    })

    video.addEventListener('enterpictureinpicture', () => {
      state.isPiP = true
    })
    video.addEventListener('leavepictureinpicture', () => {
      state.isPiP = false
    })

    // Fullscreen must be observed on document — the player element is not <video>
    document.addEventListener('fullscreenchange', onFullscreenChange)
  }

  const controls: PlayerControls = {
    async play() {
      await videoRef.value?.play()
    },
    pause() {
      videoRef.value?.pause()
    },
    seek(seconds) {
      const video = videoRef.value
      if (!video || !state.duration) return
      video.currentTime = Math.max(0, Math.min(state.duration, seconds))
    },
    setVolume(value) {
      const video = videoRef.value
      if (!video) return
      video.volume = Math.max(0, Math.min(1, value))
      if (video.muted && value > 0) video.muted = false
    },
    toggleMute() {
      if (videoRef.value) videoRef.value.muted = !videoRef.value.muted
    },
    setSpeed(rate) {
      if (videoRef.value) videoRef.value.playbackRate = rate
    },
    setQuality(value) {
      if (!hlsInstance) return
      if (value === 'auto') {
        hlsInstance.currentLevel = -1 // -1 re-enables ABR
        preferredQuality = null
        state.currentQuality = 'auto'
        return
      }
      const idx = (hlsInstance.levels as any[]).findIndex((l) => l.height === value)
      // nextLevel switches at the next segment boundary — no buffer flush, no freeze
      if (idx === -1) return
      hlsInstance.nextLevel = idx
      // Remember the manual pick so the next HLS source can restore it
      preferredQuality = value
      state.currentQuality = value
    },
    setTrack(track) {
      state.currentTrack = track
      trackExplicitlyOff = track === null
      const video = videoRef.value
      if (video) applyTrackModes(video)
    },
    async toggleFullscreen() {
      const video = videoRef.value
      const el = video?.closest<HTMLElement>('.vp-player')
      if (!el) return
      if (getFullscreenElement()) {
        await exitFullscreen()
      } else if ('requestFullscreen' in el || 'webkitRequestFullscreen' in el) {
        await enterFullscreen(el)
      } else {
        // iOS Safari: only supports fullscreen on the video element itself
        const iosVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }
        iosVideo.webkitEnterFullscreen?.()
      }
    },
    async togglePiP() {
      const video = videoRef.value
      if (!video) return
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await video.requestPictureInPicture()
    },
    retry() {
      if (lastSrc) loadSource(lastSrc)
    },
  }

  onMounted(() => {
    const video = videoRef.value
    if (!video) return
    attachListeners(video)
    syncFromVideo(video)
  })

  onUnmounted(() => {
    destroyAdapters()
    document.removeEventListener('fullscreenchange', onFullscreenChange)
  })

  return {
    state: readonly(state),
    controls,
    loadSource,
    reconcileTracks,
    refreshTrackModes,
  }
}
