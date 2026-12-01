import type { App } from 'vue'
import { VideoPlayer } from './components/VideoPlayer'

export { VideoPlayer }
export { default as VpSettingsButton } from './components/controls/VpSettingsButton.vue'
export { usePlayer } from './composables/usePlayer'
export type { PlayerControls } from './composables/usePlayer'

// Re-export the public media types consumers need to type tracks/state.
export type {
  Track,
  Quality,
  VideoSource,
  Chapter,
  ThumbnailCue,
  PlayerState,
  PlayerError,
} from '@vue-player/core'

export default {
  install(app: App) {
    app.component('VideoPlayer', VideoPlayer)
  },
}
