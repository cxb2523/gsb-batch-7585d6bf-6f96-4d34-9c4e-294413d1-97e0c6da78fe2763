<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { VideoPlayer } from '@vue-player/vue'
import type { Track } from '@vue-player/vue'

// ─── Fully local sources: two HLS ladders + one progressive MP4 ───
interface PlaygroundSource {
  key: string
  label: string
  src: string
  isHls: boolean
}

const sources: PlaygroundSource[] = [
  {
    key: 'hls-a',
    label: 'HLS A · 720/480/360',
    src: '/media/stream-a/master.m3u8',
    isHls: true,
  },
  {
    key: 'hls-b',
    label: 'HLS B · 1080/720/240',
    src: '/media/stream-b/master.m3u8',
    isHls: true,
  },
  {
    key: 'mp4',
    label: 'MP4 · progressive',
    src: '/media/movie.mp4',
    isHls: false,
  },
]

// English/Russian exist on every source (retention across switches); French
// exists only on HLS B to demonstrate the default/off fallback.
const tracksFor = (key: string): Track[] => {
  const common: Track[] = [
    { src: '/media/subs-en.vtt', label: 'English', language: 'en', kind: 'subtitles', default: true },
    { src: '/media/subs-ru.vtt', label: 'Русский', language: 'ru', kind: 'subtitles' },
  ]
  if (key === 'hls-b') {
    return [
      ...common,
      { src: '/media/subs-fr.vtt', label: 'Français', language: 'fr', kind: 'subtitles' },
    ]
  }
  return common
}

const active = ref(sources[0])
const tracks = computed<Track[]>(() => tracksFor(active.value.key))

// Read-only mirror of the player's reactive state for the checklist panel.
const playerRef = ref<{
  state?: {
    isHls: boolean
    currentQuality: number | 'auto'
    availableQualities: Array<{ value: number; label: string }>
    currentTrack: Track | null
  }
} | null>(null)

const observed = ref({
  isHls: false,
  currentQuality: 'auto' as number | 'auto',
  qualityLabels: [] as string[],
  currentTrackLabel: 'Off',
})

watchEffect(() => {
  const s = playerRef.value?.state
  if (!s) return
  observed.value = {
    isHls: s.isHls,
    currentQuality: s.currentQuality,
    qualityLabels: s.availableQualities.map((q) => q.label),
    currentTrackLabel: s.currentTrack ? s.currentTrack.label : 'Off',
  }
})

const qualitySummary = computed(() =>
  observed.value.qualityLabels.length
    ? observed.value.qualityLabels.join(', ')
    : '— hidden (non-HLS or manifest pending)',
)
</script>

<template>
  <div class="layout">
    <header class="header">
      <div class="header-inner">
        <span class="logo">
          <span class="logo-icon">▶</span>
          vue-player
        </span>
        <span class="badge">switch convergence playground</span>
      </div>
    </header>

    <main class="main">
      <div class="player-section">
        <div class="player-wrap">
          <VideoPlayer
            ref="playerRef"
            :src="active.src"
            :tracks="tracks"
            :keyboard="true"
            @error="console.error('player error', $event)"
          />
        </div>

        <div class="switch-row">
          <button
            v-for="s in sources"
            :key="s.key"
            class="source-btn"
            :class="{ active: active.key === s.key }"
            :data-testid="`src-${s.key}`"
            type="button"
            @click="active = s"
          >
            {{ s.label }}
          </button>
        </div>
      </div>

      <aside class="sidebar">
        <section class="card">
          <h3 class="card-title">Live observed state</h3>
          <dl class="state-grid">
            <dt>Source</dt>
            <dd data-testid="obs-source">{{ active.label }}</dd>

            <dt>isHls</dt>
            <dd data-testid="obs-is-hls" :class="{ on: observed.isHls }">
              {{ String(observed.isHls) }}
            </dd>

            <dt>Quality menu</dt>
            <dd data-testid="obs-quality-menu">{{ qualitySummary }}</dd>

            <dt>currentQuality</dt>
            <dd data-testid="obs-current-quality" class="mono">
              {{ observed.currentQuality === 'auto' ? 'Auto' : `${observed.currentQuality}p` }}
            </dd>

            <dt>currentTrack</dt>
            <dd data-testid="obs-current-track">{{ observed.currentTrackLabel }}</dd>
          </dl>
          <p class="card-hint">
            Open the ⚙ settings menu for the Quality entry and its checkmark, and the captions
            menu for the active subtitle track.
          </p>
        </section>

        <section class="card">
          <h3 class="card-title">Convergence checklist</h3>
          <ol class="checklist">
            <li>
              On <b>HLS A</b>, open settings → Quality and pick <b>480p</b>. The checkmark moves to
              480p.
            </li>
            <li>
              Switch to <b>HLS B</b>. While its manifest loads, the menu shows no stale A levels; B
              has no 480p, so it falls back to <b>Auto</b>.
            </li>
            <li>
              Pick <b>720p</b> on HLS B, switch back to <b>HLS A</b> — 720p exists there and is
              restored automatically.
            </li>
            <li>
              Switch to <b>MP4</b>: the Quality entry disappears entirely and currentQuality reads
              Auto.
            </li>
            <li>
              Enable <b>Русский</b> subtitles, then switch A → B → MP4: the track and its cues
              persist. On HLS B pick <b>Français</b>, then switch to MP4 — it falls back to the
              default English track with no stale French cue.
            </li>
          </ol>
        </section>
      </aside>
    </main>
  </div>
</template>

<style>
/* ─── Reset ─── */
*,
*::before,
*::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

:root {
  --pg-bg: #0b0b0f;
  --pg-surface: #111118;
  --pg-border: rgba(255, 255, 255, 0.07);
  --pg-text-1: #efefef;
  --pg-text-2: rgba(255, 255, 255, 0.5);
  --pg-text-3: rgba(255, 255, 255, 0.28);
  --pg-accent: #3dd68c;
  --pg-radius: 12px;
  --pg-font: ui-sans-serif, system-ui, -apple-system, sans-serif;
}

body {
  background: var(--pg-bg);
  color: var(--pg-text-1);
  font-family: var(--pg-font);
  font-size: 14px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

.header {
  position: sticky;
  top: 0;
  z-index: 50;
  border-bottom: 1px solid var(--pg-border);
  background: rgba(11, 11, 15, 0.8);
  backdrop-filter: blur(12px);
}

.header-inner {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 24px;
  height: 56px;
  display: flex;
  align-items: center;
  gap: 12px;
}

.logo {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
}

.logo-icon {
  color: var(--pg-accent);
  font-size: 12px;
}

.badge {
  padding: 2px 8px;
  background: rgba(61, 214, 140, 0.12);
  color: var(--pg-accent);
  border: 1px solid rgba(61, 214, 140, 0.2);
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 500;
}

.main {
  max-width: 1200px;
  margin: 0 auto;
  padding: 40px 24px;
  display: grid;
  grid-template-columns: 1fr 320px;
  gap: 32px;
  align-items: start;
}

@media (max-width: 860px) {
  .main {
    grid-template-columns: 1fr;
  }
}

.player-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.player-wrap {
  width: 100%;
  border-radius: var(--pg-radius);
  overflow: hidden;
  box-shadow:
    0 0 0 1px var(--pg-border),
    0 24px 64px rgba(0, 0, 0, 0.6);
}

.switch-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.source-btn {
  padding: 9px 14px;
  background: none;
  border: 1px solid var(--pg-border);
  border-radius: 8px;
  color: var(--pg-text-2);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.source-btn:hover {
  border-color: rgba(255, 255, 255, 0.16);
  color: var(--pg-text-1);
}

.source-btn.active {
  border-color: rgba(61, 214, 140, 0.4);
  background: rgba(61, 214, 140, 0.08);
  color: var(--pg-accent);
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card {
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.card-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--pg-text-3);
}

.card-hint {
  font-size: 12px;
  color: var(--pg-text-2);
}

.state-grid {
  display: grid;
  grid-template-columns: 110px 1fr;
  gap: 6px 12px;
  font-size: 13px;
}

.state-grid dt {
  color: var(--pg-text-3);
}

.state-grid dd {
  color: var(--pg-text-1);
  word-break: break-word;
}

.state-grid dd.on {
  color: var(--pg-accent);
}

.mono {
  font-family: ui-monospace, monospace;
}

.checklist {
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  color: var(--pg-text-2);
}

.checklist b {
  color: var(--pg-text-1);
}
</style>
