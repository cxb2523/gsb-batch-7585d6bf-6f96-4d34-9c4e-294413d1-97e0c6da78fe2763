<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { getClientLocaleFromLocation, localizePath } from '../core/i18n';
import { viewerAppCopy } from '../core/i18n/app';
import type {
  CategoryDimension,
  CmsCategory,
  CmsProject,
  TopologyFilterState,
} from '../core/cms/types';
import type { EdgeLayer } from '../core/engine';

const props = withDefaults(
  defineProps<{
    projects: CmsProject[];
    categories: CmsCategory[];
    modelValue: TopologyFilterState;
    edgeLayers: EdgeLayer[];
    edgeLayerCounts: Record<EdgeLayer, number>;
    visibleCount: number;
    totalCount: number;
    dragMode: boolean;
    saveStatus: 'idle' | 'saving' | 'saved' | 'error';
    canEdit?: boolean;
  }>(),
  {
    canEdit: true,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: TopologyFilterState];
  'toggle-edge-layer': [layer: EdgeLayer];
  'toggle-drag': [];
  'clear-filters': [];
}>();

const locale = getClientLocaleFromLocation();
const copy = viewerAppCopy[locale].filters;

const EDGE_LAYER_OPTIONS: Array<{ id: EdgeLayer; label: string }> = [
  { id: 'traffic', label: copy.layerTraffic },
  { id: 'database', label: copy.layerDatabase },
  { id: 'storage', label: copy.layerStorage },
];

interface DimensionGroup {
  dimension: CategoryDimension;
  label: string;
  items: CmsCategory[];
}

const DIMENSIONS: Array<{ dimension: CategoryDimension; label: string }> = [
  { dimension: 'environment', label: copy.environment },
  { dimension: 'provider', label: copy.provider },
  { dimension: 'service', label: copy.service },
  { dimension: 'general', label: copy.general },
];

const rootRef = ref<HTMLElement | null>(null);
const filtersOpen = ref(false);

const selectedProjectIds = computed(() => new Set(props.modelValue.projectIds));
const selectedCategoryIds = computed(() => new Set(props.modelValue.categoryIds));

const activeFilterCount = computed(
  () => props.modelValue.projectIds.length + props.modelValue.categoryIds.length,
);

const dimensionGroups = computed<DimensionGroup[]>(() =>
  DIMENSIONS.map((group) => ({
    dimension: group.dimension,
    label: group.label,
    items: props.categories.filter((category) => category.dimension === group.dimension),
  })).filter((group) => group.items.length > 0),
);

const saveReadout = computed<{ label: string; color: string } | null>(() => {
  switch (props.saveStatus) {
    case 'saving':
      return { label: copy.saving, color: 'var(--text-secondary)' };
    case 'saved':
      return { label: copy.saved, color: 'var(--status-healthy)' };
    case 'error':
      return { label: copy.saveError, color: 'var(--status-down)' };
    default:
      return null;
  }
});

function toggleProject(projectId: string): void {
  const next = selectedProjectIds.value.has(projectId)
    ? props.modelValue.projectIds.filter((id) => id !== projectId)
    : [...props.modelValue.projectIds, projectId];
  emit('update:modelValue', { ...props.modelValue, projectIds: next });
}

function toggleCategory(categoryId: string): void {
  const next = selectedCategoryIds.value.has(categoryId)
    ? props.modelValue.categoryIds.filter((id) => id !== categoryId)
    : [...props.modelValue.categoryIds, categoryId];
  emit('update:modelValue', { ...props.modelValue, categoryIds: next });
}

function toggleFilters(): void {
  filtersOpen.value = !filtersOpen.value;
}

function toggleDrag(): void {
  emit('toggle-drag');
}

function clearAll(): void {
  emit('clear-filters');
}

function handlePointerDown(event: PointerEvent): void {
  if (!filtersOpen.value) return;
  const root = rootRef.value;
  if (root !== null && event.target instanceof Node && !root.contains(event.target)) {
    filtersOpen.value = false;
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') filtersOpen.value = false;
}

onMounted(() => {
  document.addEventListener('pointerdown', handlePointerDown);
  window.addEventListener('keydown', handleKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handlePointerDown);
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <div
    ref="rootRef"
    class="fixed top-[56px] left-3 right-3 z-30 sm:top-4 sm:left-[288px] sm:right-auto"
  >
    <div
      class="relative flex h-8 w-full items-stretch rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] sm:w-auto"
    >
      <a
        :href="localizePath('/', locale)"
        class="flex w-8 shrink-0 items-center justify-center border-r border-[var(--border-subtle)] text-[var(--text-secondary)] transition-colors duration-120 ease-out hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        aria-label="Home"
        title="Home"
      >
        <svg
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
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
          <path d="M9.5 21v-6h5v6" />
        </svg>
      </a>

      <button
        type="button"
        class="flex min-w-0 flex-1 items-center justify-center gap-1.5 border-r border-[var(--border-subtle)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out sm:flex-none sm:px-2.5"
        :class="
          filtersOpen || activeFilterCount > 0
            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
        "
        :aria-expanded="filtersOpen"
        aria-haspopup="true"
        @click="toggleFilters"
      >
        <span>{{ copy.title }}</span>
        <span
          v-if="activeFilterCount > 0"
          class="flex h-4 min-w-4 items-center justify-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-1 font-mono-tech text-[10px] leading-none tabular-nums text-[var(--text-primary)]"
        >
          {{ activeFilterCount }}
        </span>
        <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
          <span :class="visibleCount !== totalCount ? 'text-[var(--text-primary)]' : ''">{{
            visibleCount
          }}</span
          >/{{ totalCount }}
        </span>
      </button>

      <button
        v-if="canEdit"
        type="button"
        class="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out sm:flex-none sm:px-2.5"
        :class="
          dragMode
            ? 'border-[var(--accent-signal)] bg-[var(--bg-elevated)] text-[var(--accent-signal)]'
            : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        "
        :aria-pressed="dragMode"
        @click="toggleDrag"
      >
        <span
          v-if="dragMode"
          class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-signal)]"
          aria-hidden="true"
        />
        <span class="whitespace-nowrap">{{ copy.dragLayout }}</span>
      </button>

      <div
        v-if="saveReadout !== null"
        class="flex shrink-0 items-center gap-1.5 px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] tabular-nums"
      >
        <span
          class="h-1.5 w-1.5 shrink-0 rounded-full"
          :style="{ backgroundColor: saveReadout.color }"
          aria-hidden="true"
        />
        <span :style="{ color: saveReadout.color }">{{ saveReadout.label }}</span>
      </div>
    </div>

    <div
      v-if="filtersOpen"
      class="absolute top-[calc(100%+4px)] left-0 w-[min(320px,calc(100vw-24px))] overflow-hidden rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] sm:w-[360px]"
    >
      <div class="max-h-[60dvh] overflow-y-auto">
        <section class="border-b border-[var(--border-subtle)] px-3 py-2">
          <div class="flex items-baseline justify-between gap-2">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ copy.linkLayers }}
            </p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{ edgeLayers.length }}/3
            </span>
          </div>
          <div class="mt-1.5 flex flex-wrap gap-1.5">
            <button
              v-for="layer in EDGE_LAYER_OPTIONS"
              :key="layer.id"
              type="button"
              class="flex items-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono-tech text-[10px] uppercase tracking-[0.06em] transition-colors duration-120 ease-out"
              :class="
                edgeLayers.includes(layer.id)
                  ? 'border-[var(--accent-select)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              "
              :aria-pressed="edgeLayers.includes(layer.id)"
              @click="emit('toggle-edge-layer', layer.id)"
            >
              <span>{{ layer.label }}</span>
              <span class="tabular-nums opacity-70">{{ edgeLayerCounts[layer.id] }}</span>
            </button>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-2">
          <div class="flex items-baseline justify-between gap-2">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ copy.projects }}
            </p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{ selectedProjectIds.size }}/{{ projects.length }}
            </span>
          </div>
          <div v-if="projects.length > 0" class="mt-1.5 flex flex-wrap gap-1">
            <button
              v-for="project in projects"
              :key="project.id"
              type="button"
              class="flex max-w-full items-center gap-1.5 rounded-[2px] border px-1.5 py-0.5 text-left transition-colors duration-120 ease-out"
              :class="
                selectedProjectIds.has(project.id)
                  ? 'border-[var(--accent-select)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              "
              :aria-pressed="selectedProjectIds.has(project.id)"
              :title="project.name"
              @click="toggleProject(project.id)"
            >
              <span class="shrink-0 font-mono-tech text-[10px] tracking-[0.02em]">{{
                project.code
              }}</span>
              <span
                class="max-w-[170px] truncate text-[11px] leading-[1.4] text-[var(--text-secondary)]"
              >
                {{ project.name }}
              </span>
            </button>
          </div>
          <p
            v-else
            class="mt-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            {{ copy.noFilters }}
          </p>
        </section>

        <section
          v-for="dimensionGroup in dimensionGroups"
          :key="dimensionGroup.dimension"
          class="border-b border-[var(--border-subtle)] px-3 py-2"
        >
          <div class="flex items-baseline justify-between gap-2">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ dimensionGroup.label }}
            </p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{
                dimensionGroup.items.filter((category) => selectedCategoryIds.has(category.id))
                  .length
              }}/{{ dimensionGroup.items.length }}
            </span>
          </div>
          <div class="mt-1.5 flex flex-wrap gap-1">
            <button
              v-for="category in dimensionGroup.items"
              :key="category.id"
              type="button"
              class="flex items-center gap-1.5 rounded-[2px] border px-1.5 py-0.5 font-mono-tech text-[10px] tracking-[0.02em] transition-colors duration-120 ease-out"
              :class="
                selectedCategoryIds.has(category.id)
                  ? 'border-[var(--accent-select)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              "
              :aria-pressed="selectedCategoryIds.has(category.id)"
              :title="category.description ?? category.name"
              @click="toggleCategory(category.id)"
            >
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :style="{ backgroundColor: category.color }"
                aria-hidden="true"
              />
              <span>{{ category.name }}</span>
            </button>
          </div>
        </section>

        <p
          v-if="projects.length === 0 && dimensionGroups.length === 0"
          class="px-3 py-2.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
        >
          {{ copy.noFilters }}
        </p>
      </div>

      <footer
        class="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2"
      >
        <span
          class="font-mono-tech text-[10px] uppercase tracking-[0.08em] tabular-nums text-[var(--text-muted)]"
        >
          {{ visibleCount }}/{{ totalCount }} {{ copy.visible }}
        </span>
        <button
          type="button"
          class="rounded-[2px] border px-2 py-0.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out"
          :class="
            activeFilterCount > 0
              ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-select)]'
              : 'cursor-not-allowed border-[var(--border-subtle)] text-[var(--text-muted)]'
          "
          :disabled="activeFilterCount === 0"
          @click="clearAll"
        >
          {{ copy.clear }}
        </button>
      </footer>
    </div>
  </div>
</template>
