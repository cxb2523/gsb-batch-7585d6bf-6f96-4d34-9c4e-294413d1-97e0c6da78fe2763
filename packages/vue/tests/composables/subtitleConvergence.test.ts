import type { Track } from '@vue-player/core'
import type { MountedPlayer } from '../helpers'
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { addTrack, mountPlayer, replaceTracks } from '../helpers'

const EN: Track = {
  src: '/en.vtt',
  label: 'English',
  language: 'en',
  kind: 'subtitles',
  default: true,
}
const RU: Track = { src: '/ru.vtt', label: 'Русский', language: 'ru', kind: 'subtitles' }
const FR: Track = { src: '/fr.vtt', label: 'Français', language: 'fr', kind: 'subtitles' }

describe('usePlayer subtitle convergence across source switches', () => {
  let player: MountedPlayer

  beforeEach(() => {
    player = mountPlayer()
  })

  // Render a fresh track list exactly like Vue's v-for would on prop change,
  // then run the composable's reconciliation.
  function renderTracks(tracks: Track[]) {
    replaceTracks(player.video, tracks)
    player.reconcileTracks(tracks)
  }

  function modes() {
    return Array.from(player.video.querySelectorAll<HTMLTrackElement>('track')).map((el) => ({
      key: `${el.track.language}:${el.track.label}`,
      mode: el.track.mode,
    }))
  }

  it('selects the default track on first reconciliation and sets its TextTrack mode to hidden', () => {
    renderTracks([EN, RU])
    expect(player.state.currentTrack).toEqual(EN)
    expect(modes()).toEqual([
      { key: 'en:English', mode: 'hidden' },
      { key: 'ru:Русский', mode: 'disabled' },
    ])
  })

  it('keeps the current track across a switch when it still exists in the new list', async () => {
    renderTracks([EN, RU])
    player.controls.setTrack(RU)
    expect(player.state.currentTrack).toEqual(RU)
    expect(modes().find((m) => m.key === 'ru:Русский')?.mode).toBe('hidden')

    await player.loadSource('https://example.com/a/index.m3u8')
    // Same track list on the new source — selection and modes converge again
    renderTracks([EN, RU])
    expect(player.state.currentTrack).toEqual(RU)
    expect(modes().find((m) => m.key === 'ru:Русский')?.mode).toBe('hidden')
    expect(modes().find((m) => m.key === 'en:English')?.mode).toBe('disabled')
  })

  it('falls back to the default track when the current track disappears', () => {
    renderTracks([EN, RU])
    player.controls.setTrack(RU)

    // New source only ships English (default)
    renderTracks([EN])
    expect(player.state.currentTrack).toEqual(EN)
    expect(modes()).toEqual([{ key: 'en:English', mode: 'hidden' }])
  })

  it('turn subtitles off when neither the track nor a default exists', () => {
    renderTracks([EN, RU])
    player.controls.setTrack(RU)

    renderTracks([FR])
    expect(player.state.currentTrack).toBeNull()
    expect(modes()).toEqual([{ key: 'fr:Français', mode: 'disabled' }])
  })

  it('respects an explicit Off choice and never re-enables a default track', () => {
    renderTracks([EN, RU])
    expect(player.state.currentTrack).toEqual(EN)

    player.controls.setTrack(null)
    expect(player.state.currentTrack).toBeNull()
    expect(modes().every((m) => m.mode === 'disabled')).toBe(true)

    // Switch with a fresh list that has a default — it must stay off
    renderTracks([FR, EN])
    expect(player.state.currentTrack).toBeNull()
    expect(modes().every((m) => m.mode === 'disabled')).toBe(true)
  })

  it('re-asserts TextTrack modes after the browser resets them during video.load()', async () => {
    renderTracks([EN, RU])
    player.controls.setTrack(RU)

    await player.loadSource('https://example.com/movie.mp4')
    // Emulate the browser async reset that happens on video.load()
    for (const el of Array.from(player.video.querySelectorAll<HTMLTrackElement>('track'))) {
      el.track.mode = 'disabled'
    }
    expect(modes().every((m) => m.mode === 'disabled')).toBe(true)

    player.refreshTrackModes()
    expect(modes()).toEqual([
      { key: 'en:English', mode: 'disabled' },
      { key: 'ru:Русский', mode: 'hidden' },
    ])
  })

  it('runs reconciliation at the start of loadSource against the latest track list', async () => {
    renderTracks([EN, RU])
    player.controls.setTrack(EN)

    // New source's list drops Russian; the component updates the prop first,
    // so reconciliation already happened before loadSource runs.
    renderTracks([EN, FR])
    await player.loadSource('https://example.com/b/index.m3u8')

    expect(player.state.currentTrack).toEqual(EN)
    expect(modes().find((m) => m.key === 'en:English')?.mode).toBe('hidden')
    expect(modes().find((m) => m.key === 'fr:Français')?.mode).toBe('disabled')
  })

  it('disables every TextTrack when the new source ships no tracks at all', () => {
    renderTracks([EN, RU])
    player.controls.setTrack(RU)

    renderTracks([])
    expect(player.state.currentTrack).toBeNull()
    expect(player.state.availableTracks).toEqual([])
    expect(modes()).toEqual([])
  })

  it('append-only track lists keep the already selected track enabled', () => {
    renderTracks([EN])
    addTrack(player.video, RU)
    player.reconcileTracks([EN, RU])
    expect(player.state.currentTrack).toEqual(EN)
    expect(modes().find((m) => m.key === 'en:English')?.mode).toBe('hidden')
    expect(modes().find((m) => m.key === 'ru:Русский')?.mode).toBe('disabled')
  })
})
