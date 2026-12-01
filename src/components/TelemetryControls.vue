<script setup lang="ts">
import { computed, ref } from 'vue';
import { getClientLocaleFromLocation } from '../core/i18n';
import { viewerAppCopy } from '../core/i18n/app';
import type { AdapterInfo, TelemetryMode } from '../core/telemetry/types';

const props = withDefaults(
  defineProps<{
    adapters: AdapterInfo[];
    incidentActive?: boolean;
    mode?: TelemetryMode;
    datasetMode?: 'demo' | 'instance';
    nodeCount?: number;
  }>(),
  {
    incidentActive: false,
    mode: 'live',
    datasetMode: 'instance',
    nodeCount: 0,
  },
);

const emit = defineEmits<{
  'toggle-adapter': [id: string];
  'toggle-incident': [];
  'change-mode': [mode: TelemetryMode];
}>();

const locale = getClientLocaleFromLocation();
const copy = viewerAppCopy[locale].controls;

const mobileOpen = ref(false);

const isLive = computed(() => props.mode === 'live');
const demoLocked = computed(() => props.datasetMode === 'demo');
const liveAdapter = computed<AdapterInfo | null>(
  () => props.adapters.find((adapter) => adapter.id === 'live-server-poller') ?? null,
);
const simulateAdapters = computed(() =>
  props.adapters.filter((adapter) => adapter.id !== 'live-server-poller'),
);

const activeCount = computed(
  () => simulateAdapters.value.filter((adapter) => adapter.isRunning).length,
);
const allOnline = computed(
  () => activeCount.value === simulateAdapters.value.length && simulateAdapters.value.length > 0,
);

function padTwo(part: number): string {
  return String(part).padStart(2, '0');
}

function formatClock(value: number | null | undefined): string {
  if (value === null || value === undefined || value <= 0) return '--:--:--';
  const date = new Date(value);
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
}

const livePollClock = computed(() => formatClock(liveAdapter.value?.lastEmitAt));

function requestMode(next: TelemetryMode): void {
  if (next === props.mode) return;
  if (next === 'live' && demoLocked.value) return;
  emit('change-mode', next);
}

function handleToggle(adapter: AdapterInfo): void {
  emit('toggle-adapter', adapter.id);
}

function handleIncident(): void {
  emit('toggle-incident');
}

function toggleMobileDrawer(): void {
  mobileOpen.value = !mobileOpen.value;
}
</script>

<template>
  <section
    class="fixed top-3 left-3 right-3 z-20 overflow-hidden rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] sm:top-4 sm:left-4 sm:right-auto sm:w-[260px]"
    :aria-label="copy.title"
  >
    <header
      class="flex items-center justify-between gap-2 px-3 py-2.5 sm:border-b sm:border-[var(--border-subtle)]"
      :class="mobileOpen ? 'border-b border-[var(--border-subtle)]' : ''"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span
          v-if="incidentActive"
          class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-down)] sm:hidden"
          aria-hidden="true"
        />
        <h2
          class="truncate font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
        >
          {{ copy.title }}
        </h2>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <span
          class="rounded-[2px] border px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em]"
          :class="
            isLive
              ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
              : 'border-[var(--status-degraded)] text-[var(--status-degraded)]'
          "
        >
          {{ isLive ? copy.live : 'SIM' }}
        </span>
        <button
          type="button"
          class="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] font-mono-tech text-[11px] leading-none text-[var(--text-secondary)] transition-colors duration-120 ease-out hover:border-[var(--accent-select)] hover:text-[var(--text-primary)] sm:hidden"
          :aria-expanded="mobileOpen"
          :aria-label="copy.togglePanel"
          @click="toggleMobileDrawer"
        >
          {{ mobileOpen ? '-' : '+' }}
        </button>
      </div>
    </header>

    <div :class="mobileOpen ? 'block' : 'hidden sm:block'">
      <div class="border-b border-[var(--border-subtle)] px-3 py-2">
        <div class="flex items-center justify-between gap-2 pb-1">
          <span
            class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            Mode
          </span>
          <span
            v-if="demoLocked"
            class="rounded-[2px] border border-[var(--status-degraded)] px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--status-degraded)]"
            :title="copy.demoLockedTitle"
          >
            {{ copy.demoDataset }}
          </span>
        </div>
        <div
          class="grid grid-cols-2 gap-px border border-[var(--border-strong)] bg-[var(--border-strong)] p-px"
          role="group"
          aria-label="Telemetry mode"
        >
          <button
            type="button"
            class="h-6 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out"
            :class="
              isLive
                ? 'bg-[var(--bg-elevated)] text-[var(--brand-primary)]'
                : demoLocked
                  ? 'cursor-not-allowed bg-[var(--bg-panel)] text-[var(--text-muted)]'
                  : 'bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            "
            :disabled="demoLocked"
            :aria-pressed="isLive"
            :title="demoLocked ? copy.demoLockedTitle : copy.live"
            @click="requestMode('live')"
          >
            {{ copy.live }}
          </button>
          <button
            type="button"
            class="h-6 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out"
            :class="
              isLive
                ? 'bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                : 'bg-[var(--bg-elevated)] text-[var(--status-degraded)]'
            "
            :aria-pressed="!isLive"
            title="Mock edge, infra and DB adapters with incident simulator"
            @click="requestMode('simulate')"
          >
            {{ copy.simulate }}
          </button>
        </div>
      </div>

      <template v-if="isLive">
        <div class="px-3 py-2.5">
          <div class="flex items-start gap-2">
            <span
              class="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full"
              :style="{
                backgroundColor: liveAdapter?.isRunning
                  ? 'var(--status-healthy)'
                  : 'var(--text-muted)',
              }"
              aria-hidden="true"
            />
            <div class="min-w-0 flex-1">
              <p
                class="truncate font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
              >
                {{ copy.livePoller }}
              </p>
              <p class="truncate text-[11px] leading-[1.4] text-[var(--text-secondary)]">
                {{ liveAdapter?.name ?? copy.noSources }}
              </p>
            </div>
          </div>

          <dl class="mt-2 space-y-0.5 font-mono-tech text-[10px] leading-[1.4]">
            <div class="flex items-baseline justify-between gap-2">
              <dt class="uppercase tracking-[0.08em] text-[var(--text-muted)]">Last poll</dt>
              <dd class="tabular-nums text-[var(--text-secondary)]">{{ livePollClock }}</dd>
            </div>
            <div class="flex items-baseline justify-between gap-2">
              <dt class="uppercase tracking-[0.08em] text-[var(--text-muted)]">
                {{ copy.liveNodes }}
              </dt>
              <dd class="tabular-nums text-[var(--text-secondary)]">{{ nodeCount }}</dd>
            </div>
            <div class="flex items-baseline justify-between gap-2">
              <dt class="uppercase tracking-[0.08em] text-[var(--text-muted)]">Endpoint</dt>
              <dd class="truncate text-[var(--text-muted)]">/api/metrics?mode=live</dd>
            </div>
          </dl>

          <p
            v-if="liveAdapter === null"
            class="mt-2 font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)]"
          >
            Waiting for live poller registration
          </p>
        </div>
      </template>

      <template v-else>
        <ul v-if="simulateAdapters.length > 0" class="divide-y divide-[var(--border-subtle)]">
          <li v-for="adapter in simulateAdapters" :key="adapter.id" class="px-3 py-2.5">
            <div class="flex items-start gap-2">
              <span
                class="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full"
                :style="{
                  backgroundColor: adapter.isRunning
                    ? 'var(--status-healthy)'
                    : 'var(--text-muted)',
                }"
                aria-hidden="true"
              />
              <div class="min-w-0 flex-1">
                <p class="truncate text-[12px] leading-[1.4] text-[var(--text-primary)]">
                  {{ adapter.name }}
                </p>
                <p class="truncate text-[11px] leading-[1.4] text-[var(--text-secondary)]">
                  {{ adapter.description }}
                </p>
                <p
                  class="mt-0.5 truncate font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)]"
                >
                  {{ adapter.id }}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="adapter.isRunning"
                :aria-label="`Toggle ${adapter.name}`"
                class="relative mt-0.5 h-4 w-7 shrink-0 rounded-[2px] border bg-[var(--bg-elevated)] transition-all duration-120 ease-out"
                :class="
                  adapter.isRunning
                    ? 'border-[var(--status-healthy)]'
                    : 'border-[var(--border-strong)] hover:border-[var(--text-muted)]'
                "
                @click="handleToggle(adapter)"
              >
                <span
                  class="absolute top-[2px] left-[2px] h-2.5 w-2.5 rounded-[1px] transition-all duration-120 ease-out"
                  :class="
                    adapter.isRunning
                      ? 'translate-x-3 bg-[var(--status-healthy)]'
                      : 'translate-x-0 bg-[var(--text-muted)]'
                  "
                  aria-hidden="true"
                />
              </button>
            </div>
          </li>
        </ul>

        <p
          v-else
          class="px-3 py-2.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
        >
          {{ copy.noSources }}
        </p>

        <div
          class="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-1.5 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]"
        >
          <span class="uppercase tracking-[0.08em]">Simulation</span>
          <span>
            <span
              :class="allOnline ? 'text-[var(--status-healthy)]' : 'text-[var(--text-secondary)]'"
              >{{ activeCount }}/{{ simulateAdapters.length }}</span
            >
            {{ copy.online }}
          </span>
        </div>

        <footer class="border-t border-[var(--border-subtle)] p-2">
          <button
            type="button"
            class="flex h-8 w-full items-center justify-center gap-2 rounded-[2px] border text-[12px] transition-colors duration-120 ease-out"
            :class="
              incidentActive
                ? 'border-[var(--status-down)] bg-[var(--bg-elevated)] text-[var(--status-down)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-select)]'
            "
            :aria-pressed="incidentActive"
            :title="incidentActive ? copy.incidentActive : copy.incidentHint"
            @click="handleIncident"
          >
            <span
              v-if="incidentActive"
              class="h-1.5 w-1.5 rounded-full bg-[var(--status-down)]"
              aria-hidden="true"
            />
            <span
              class="font-mono-tech"
              :class="
                incidentActive
                  ? 'text-[10px] uppercase tracking-[0.08em]'
                  : 'text-[12px] tracking-[0.01em]'
              "
            >
              {{ incidentActive ? copy.incidentActive : copy.simulateIncident }}
            </span>
          </button>
        </footer>
      </template>
    </div>
  </section>
</template>
