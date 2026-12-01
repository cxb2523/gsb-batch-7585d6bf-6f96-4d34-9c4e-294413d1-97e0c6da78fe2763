<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import {
  resolveTheme,
  setThemePreference,
  subscribeTheme,
  type ResolvedTheme,
} from '../core/theme';

const resolved = ref<ResolvedTheme>(resolveTheme());
let unsubscribe: (() => void) | null = null;

function toggle(): void {
  setThemePreference(resolved.value === 'dark' ? 'light' : 'dark');
}

onMounted(() => {
  unsubscribe = subscribeTheme((state) => {
    resolved.value = state.resolved;
  });
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = null;
});
</script>

<template>
  <button
    type="button"
    class="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
    :aria-label="resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'"
    :title="resolved === 'dark' ? 'Light mode' : 'Dark mode'"
    @click="toggle"
  >
    <!-- Sun icon (shown in dark mode to switch to light) -->
    <svg
      v-if="resolved === 'dark'"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
    <!-- Moon icon (shown in light mode to switch to dark) -->
    <svg
      v-else
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  </button>
</template>
