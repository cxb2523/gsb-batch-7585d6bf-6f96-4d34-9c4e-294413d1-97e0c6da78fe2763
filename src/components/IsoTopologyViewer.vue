<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { getClientLocaleFromLocation } from '../core/i18n';
import { viewerAppCopy } from '../core/i18n/app';
import {
  AstroApiPollingAdapter,
  MockEdgeTrafficAdapter,
  MockInfraHealthAdapter,
  TelemetryAggregator,
} from '../core/telemetry';
import type {
  AdapterInfo,
  SelectedEntity,
  TelemetryAdapter,
  TelemetryMode,
  TelemetrySnapshot,
  TopologySchema,
} from '../core/telemetry/types';
import type { CmsState, LayoutPositionsPatch, TopologyFilterState } from '../core/cms/types';
import { LayoutSaveQueue, snapshotLayout } from '../core/cms/layout-save-queue';
import { classifyEdgeLayer, IsometricEngine, type EdgeLayer } from '../core/engine';
import {
  getThemePreference,
  resolveTheme,
  subscribeTheme,
  type ResolvedTheme,
  type ThemePreference,
} from '../core/theme';
import topologyData from '../data/topology.mock.json';
import TelemetryControls from './TelemetryControls.vue';
import TopologyFilters from './TopologyFilters.vue';
import EntityInspector from './EntityInspector.vue';
import AppNavbar from './AppNavbar.vue';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
type FilterDimension = 'environment' | 'provider' | 'service' | 'general';

const FILTER_DIMENSIONS: FilterDimension[] = ['environment', 'provider', 'service', 'general'];
const SAVE_STATUS_RESET_MS = 2000;
const locale = getClientLocaleFromLocation();
const copy = viewerAppCopy[locale];

const fallbackTopology = topologyData as unknown as TopologySchema;

function createFallbackCmsState(): CmsState {
  return {
    version: 0,
    updatedAt: new Date().toISOString(),
    topology: fallbackTopology,
    categories: [],
    projects: [],
  };
}

function normalizeCmsState(value: unknown): CmsState {
  if (value === null || typeof value !== 'object') {
    throw new Error('Invalid CMS payload');
  }

  const candidate = value as Partial<CmsState>;
  const topology = candidate.topology;
  if (
    topology === undefined ||
    topology === null ||
    !Array.isArray(topology.nodes) ||
    !Array.isArray(topology.edges) ||
    !Array.isArray(topology.groups)
  ) {
    throw new Error('Invalid CMS payload');
  }

  return {
    version: typeof candidate.version === 'number' ? candidate.version : 1,
    updatedAt:
      typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date().toISOString(),
    topology,
    categories: Array.isArray(candidate.categories) ? candidate.categories : [],
    projects: Array.isArray(candidate.projects) ? candidate.projects : [],
  };
}

const containerRef = ref<HTMLElement | null>(null);
const cmsState = shallowRef<CmsState>(createFallbackCmsState());
const filters = ref<TopologyFilterState>({ projectIds: [], categoryIds: [] });
const edgeLayers = ref<EdgeLayer[]>(['traffic', 'database', 'storage']);
const snapshot = shallowRef<TelemetrySnapshot | null>(null);
const selectedEntity = ref<SelectedEntity>(null);
const hoveredEntity = ref<SelectedEntity>(null);
const dragMode = ref(false);
const canEdit = ref(true);
const saveStatus = ref<SaveStatus>('idle');
const themePreference = ref<ThemePreference>(getThemePreference());
const telemetryMode = ref<TelemetryMode>('live');
const datasetMode = ref<'demo' | 'instance'>('instance');

// Non-reactive handles: never wrap the engine or aggregator in Vue reactivity.
let engine: IsometricEngine | null = null;
let aggregator: TelemetryAggregator | null = null;
let activeAdapters: TelemetryAdapter[] = [];
let unsubSnapshot: (() => void) | null = null;
let unsubscribeTheme: (() => void) | null = null;
let saveStatusTimer: ReturnType<typeof setTimeout> | null = null;
let layoutSaveQueue: LayoutSaveQueue | null = null;
let disposed = false;

const topology = computed<TopologySchema>(() => cmsState.value.topology);
const categories = computed(() => cmsState.value.categories);
const projects = computed(() => cmsState.value.projects);
const nodeById = computed(() => new Map(topology.value.nodes.map((node) => [node.id, node])));
const edgeById = computed(() => new Map(topology.value.edges.map((edge) => [edge.id, edge])));

const adapters = computed<AdapterInfo[]>(() => snapshot.value?.adapters ?? []);
const incidentActive = computed<boolean>(() => snapshot.value?.incidentActive === true);
const liveNodeCount = computed<number>(() => Object.keys(snapshot.value?.nodes ?? {}).length);

const totalCount = computed(() => topology.value.nodes.length);

const visibleNodeIds = computed<Set<string> | null>(() => {
  const { projectIds, categoryIds } = filters.value;
  if (projectIds.length === 0 && categoryIds.length === 0) return null;

  const selectedByDimension: Record<FilterDimension, Set<string>> = {
    environment: new Set<string>(),
    provider: new Set<string>(),
    service: new Set<string>(),
    general: new Set<string>(),
  };

  const categoryById = new Map(categories.value.map((category) => [category.id, category]));
  for (const categoryId of categoryIds) {
    const category = categoryById.get(categoryId);
    if (category !== undefined) selectedByDimension[category.dimension].add(category.id);
  }

  const projectSet = new Set(projectIds);
  const activeDimensions = FILTER_DIMENSIONS.filter(
    (dimension) => selectedByDimension[dimension].size > 0,
  );

  const visible = new Set<string>();
  for (const node of topology.value.nodes) {
    if (projectSet.size > 0) {
      const nodeProjectIds = node.projectIds ?? [];
      if (!nodeProjectIds.some((id) => projectSet.has(id))) continue;
    }

    const nodeCategoryIds = node.categoryIds ?? [];
    const matchesAllDimensions = activeDimensions.every((dimension) => {
      const selected = selectedByDimension[dimension];
      return nodeCategoryIds.some((id) => selected.has(id));
    });

    if (matchesAllDimensions) visible.add(node.id);
  }

  return visible;
});

const visibleCount = computed(() => visibleNodeIds.value?.size ?? totalCount.value);

const edgeLayerCounts = computed<Record<EdgeLayer, number>>(() => {
  const counts: Record<EdgeLayer, number> = { traffic: 0, database: 0, storage: 0 };
  const byId = nodeById.value;
  for (const edge of topology.value.edges) {
    const layer = classifyEdgeLayer(byId.get(edge.from), byId.get(edge.to));
    counts[layer] += 1;
  }
  return counts;
});

function handleToggleEdgeLayer(layer: EdgeLayer): void {
  if (edgeLayers.value.includes(layer)) {
    edgeLayers.value = edgeLayers.value.filter((item) => item !== layer);
  } else {
    edgeLayers.value = [...edgeLayers.value, layer];
  }
}

function labelForEntity(entity: SelectedEntity): string {
  if (entity === null) return '--';
  if (entity.kind === 'node') {
    return nodeById.value.get(entity.id)?.label ?? entity.id;
  }
  const edge = edgeById.value.get(entity.id);
  if (edge === undefined) return entity.id;
  const from = nodeById.value.get(edge.from)?.label ?? edge.from;
  const to = nodeById.value.get(edge.to)?.label ?? edge.to;
  return `${from} -> ${to}`;
}

const hoverReadout = computed(() => {
  const entity = hoveredEntity.value;
  if (entity === null) return copy.hoverEmpty;
  return `${entity.kind === 'node' ? 'NODE' : 'EDGE'} ${labelForEntity(entity)}`;
});

function padTwo(part: number): string {
  return String(part).padStart(2, '0');
}

function formatClock(value: number | undefined): string {
  if (value === undefined || value <= 0) return '--:--:--';
  const date = new Date(value);
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
}

const lastUpdateClock = computed(() => formatClock(snapshot.value?.timestamp));

function handleSelect(entity: SelectedEntity): void {
  selectedEntity.value = entity;
}

function handleHover(entity: SelectedEntity): void {
  hoveredEntity.value = entity;
}

function createLiveAdapters(): TelemetryAdapter[] {
  return [
    new AstroApiPollingAdapter('/api/metrics?mode=live', {
      id: 'live-server-poller',
      name: 'Live Server Telemetry',
      description: 'ActiveProbe · Glances · Portainer (5s)',
      intervalMs: 5000,
    }),
  ];
}

function createSimulateAdapters(): TelemetryAdapter[] {
  return [
    new MockEdgeTrafficAdapter(),
    new MockInfraHealthAdapter(),
    new AstroApiPollingAdapter('/api/metrics?mode=simulate', {
      id: 'astro-api-db-cache',
      name: 'Simulated DB/Cache',
      description: 'Mock /api/metrics?mode=simulate (3s)',
      intervalMs: 3000,
    }),
  ];
}

/**
 * Swaps the aggregator to one mode's adapter set without leaking state:
 * stop everything, drop the in-memory graph, register the new set and start.
 */
function applyTelemetryMode(mode: TelemetryMode): void {
  const telemetry = aggregator;
  if (telemetry === null) return;

  telemetry.stopAll();
  for (const adapter of activeAdapters) {
    telemetry.unregister(adapter.id);
  }
  telemetry.clearData();

  activeAdapters = mode === 'live' ? createLiveAdapters() : createSimulateAdapters();
  for (const adapter of activeAdapters) {
    telemetry.register(adapter);
  }
  telemetry.startAll();
}

function handleModeChange(mode: TelemetryMode): void {
  if (mode === telemetryMode.value) return;
  // The public demo dataset has no real instance behind it, so LIVE stays locked.
  if (mode === 'live' && datasetMode.value === 'demo') return;

  telemetryMode.value = mode;
  // Responses from the previous mode's in-flight layout save are stale.
  layoutSaveQueue?.invalidate();
  applyTelemetryMode(mode);
}

function handleToggleAdapter(id: string): void {
  aggregator?.toggleAdapter(id);
}

function handleToggleIncident(): void {
  if (aggregator === null) return;
  if (snapshot.value?.incidentActive === true) {
    aggregator.clearIncident();
  } else {
    aggregator.triggerIncident();
  }
}

function handleCloseInspector(): void {
  selectedEntity.value = null;
  engine?.selectEntity(null);
}

function handleResetView(): void {
  engine?.fitToView();
}

function handleToggleDrag(): void {
  if (!canEdit.value) {
    dragMode.value = false;
    engine?.setDragEnabled(false);
    return;
  }

  dragMode.value = !dragMode.value;
  engine?.setDragEnabled(dragMode.value);
}

function handleClearFilters(): void {
  filters.value = { projectIds: [], categoryIds: [] };
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (selectedEntity.value === null) return;
  selectedEntity.value = null;
  engine?.selectEntity(null);
}

function setSaveStatus(status: SaveStatus): void {
  if (saveStatusTimer !== null) {
    clearTimeout(saveStatusTimer);
    saveStatusTimer = null;
  }

  saveStatus.value = status;

  if (status === 'saved' || status === 'error') {
    saveStatusTimer = setTimeout(() => {
      saveStatus.value = 'idle';
      saveStatusTimer = null;
    }, SAVE_STATUS_RESET_MS);
  }
}

function applyLayoutPatchLocally(state: CmsState, patch: LayoutPositionsPatch): CmsState {
  const nodePositions = new Map((patch.nodes ?? []).map((entry) => [entry.id, entry.position]));
  const groupBounds = new Map((patch.groups ?? []).map((entry) => [entry.id, entry.bounds]));

  return {
    ...state,
    topology: {
      ...state.topology,
      nodes: state.topology.nodes.map((node) => {
        const position = nodePositions.get(node.id);
        return position === undefined ? node : { ...node, position };
      }),
      groups: state.topology.groups.map((group) => {
        const bounds = groupBounds.get(group.id);
        return bounds === undefined ? group : { ...group, bounds };
      }),
    },
  };
}

/** Pushes an authoritative CMS layout back into the 3D engine after a rollback. */
function syncEngineLayout(state: CmsState): void {
  engine?.applyLayoutSnapshot(snapshotLayout(state));
}

async function sendLayoutPatch(patch: LayoutPositionsPatch): Promise<CmsState> {
  const response = await fetch('/api/cms/positions', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });

  if (!response.ok) {
    throw new Error(`Layout save failed: ${response.status}`);
  }

  return normalizeCmsState(await response.json());
}

function ensureLayoutSaveQueue(): LayoutSaveQueue {
  if (layoutSaveQueue !== null) return layoutSaveQueue;

  layoutSaveQueue = new LayoutSaveQueue(
    {
      readState: () => cmsState.value,
      writeState: (state) => {
        cmsState.value = state;
      },
      applyPatch: applyLayoutPatchLocally,
      send: sendLayoutPatch,
      onStatus: (status) => {
        if (disposed) return;
        setSaveStatus(status);
      },
      onRollback: (state) => {
        if (disposed) return;
        syncEngineLayout(state);
      },
    },
    cmsState.value,
  );

  return layoutSaveQueue;
}

function handleLayoutChange(patch: LayoutPositionsPatch): void {
  if (disposed) return;
  ensureLayoutSaveQueue().enqueue(patch);
}

async function loadCmsState(): Promise<CmsState> {
  try {
    const response = await fetch('/api/cms', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`CMS request failed: ${response.status}`);
    }
    return normalizeCmsState(await response.json());
  } catch {
    return createFallbackCmsState();
  }
}

interface ViewerAuthState {
  canEdit: boolean;
  datasetMode: 'demo' | 'instance';
}

async function loadAuthState(): Promise<ViewerAuthState> {
  const fallback: ViewerAuthState = { canEdit: true, datasetMode: 'instance' };

  try {
    const response = await fetch('/api/auth/me', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return fallback;

    const payload: unknown = await response.json();
    if (payload === null || typeof payload !== 'object') return fallback;

    const record = payload as Record<string, unknown>;
    return {
      canEdit: typeof record.canEdit === 'boolean' ? record.canEdit : fallback.canEdit,
      datasetMode: record.datasetMode === 'demo' ? 'demo' : 'instance',
    };
  } catch {
    return fallback;
  }
}

watch(visibleNodeIds, (ids) => {
  engine?.applyFilter(ids);
});

watch(edgeLayers, (layers) => {
  engine?.setVisibleEdgeLayers(new Set(layers));
});

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown);

  const auth = await loadAuthState();
  if (disposed) return;
  canEdit.value = auth.canEdit;
  datasetMode.value = auth.datasetMode;
  // Public demo visitors only ever have simulated telemetry; real instances
  // start on live server telemetry.
  telemetryMode.value = auth.datasetMode === 'demo' ? 'simulate' : 'live';
  if (!auth.canEdit) dragMode.value = false;

  unsubscribeTheme = subscribeTheme(({ preference, resolved }) => {
    themePreference.value = preference;
    engine?.setTheme(resolved);
  });

  const telemetry = new TelemetryAggregator();
  aggregator = telemetry;
  unsubSnapshot = telemetry.subscribeSnapshot((next) => {
    snapshot.value = next;
  }, 300);
  applyTelemetryMode(telemetryMode.value);

  const state = await loadCmsState();
  if (disposed) return;

  cmsState.value = state;

  const query = new URLSearchParams(window.location.search);
  const linkedProjectId = query.get('project');
  if (
    linkedProjectId !== null &&
    cmsState.value.projects.some((project) => project.id === linkedProjectId)
  ) {
    filters.value = { projectIds: [linkedProjectId], categoryIds: [] };
  }

  const linkedNodeId = query.get('node');
  const linkedNodeExists =
    linkedNodeId !== null && cmsState.value.topology.nodes.some((node) => node.id === linkedNodeId);

  if (containerRef.value !== null) {
    engine = new IsometricEngine(containerRef.value, cmsState.value.topology, telemetry, {
      onSelect: handleSelect,
      onHover: handleHover,
      onLayoutChange: (patch) => {
        void handleLayoutChange(patch);
      },
    });
    engine.applyFilter(visibleNodeIds.value);
    engine.setVisibleEdgeLayers(new Set(edgeLayers.value));
    engine.setDragEnabled(dragMode.value);
    engine.setTheme(resolveTheme(themePreference.value));

    if (linkedNodeId !== null && linkedNodeExists) {
      const entity: SelectedEntity = { kind: 'node', id: linkedNodeId };
      selectedEntity.value = entity;
      engine.selectEntity(entity);
    }
  }
});

onBeforeUnmount(() => {
  disposed = true;
  layoutSaveQueue?.dispose();
  layoutSaveQueue = null;
  window.removeEventListener('keydown', handleKeydown);

  unsubscribeTheme?.();
  unsubscribeTheme = null;

  if (saveStatusTimer !== null) {
    clearTimeout(saveStatusTimer);
    saveStatusTimer = null;
  }

  unsubSnapshot?.();
  unsubSnapshot = null;
  engine?.dispose();
  engine = null;
  aggregator?.dispose();
  aggregator = null;
  activeAdapters = [];
});
</script>

<template>
  <div class="flex h-dvh w-screen flex-col overflow-hidden bg-[var(--bg-canvas)]">
    <AppNavbar active="viewer" :can-edit="canEdit" />

    <div class="viewer-stage relative flex-1 min-h-0 overflow-hidden">
      <div ref="containerRef" class="w-full h-full relative" />

      <TelemetryControls
        :adapters="adapters"
        :incident-active="incidentActive"
        :mode="telemetryMode"
        :dataset-mode="datasetMode"
        :node-count="liveNodeCount"
        @toggle-adapter="handleToggleAdapter"
        @toggle-incident="handleToggleIncident"
        @change-mode="handleModeChange"
      />

      <TopologyFilters
        v-model="filters"
        :projects="projects"
        :categories="categories"
        :edge-layers="edgeLayers"
        :edge-layer-counts="edgeLayerCounts"
        :visible-count="visibleCount"
        :total-count="totalCount"
        :drag-mode="dragMode"
        :save-status="saveStatus"
        :can-edit="canEdit"
        @toggle-edge-layer="handleToggleEdgeLayer"
        @toggle-drag="handleToggleDrag"
        @clear-filters="handleClearFilters"
      />

      <EntityInspector
        v-if="selectedEntity !== null"
        :entity="selectedEntity"
        :snapshot="snapshot"
        :topology="topology"
        :categories="categories"
        :projects="projects"
        :can-edit="canEdit"
        :mode="telemetryMode"
        @close="handleCloseInspector"
      />

      <div
        class="fixed bottom-3 left-3 right-3 z-20 flex items-stretch justify-between gap-2 sm:bottom-4 sm:left-4 sm:right-auto sm:justify-start"
        :class="selectedEntity !== null ? 'hidden sm:flex' : 'flex'"
      >
        <div
          class="flex h-8 min-w-0 items-center gap-3 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] px-2.5"
        >
          <div class="hidden min-w-0 items-center gap-2 sm:flex">
            <span
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ copy.hover }}
            </span>
            <span
              class="max-w-[320px] truncate font-mono-tech text-[11px] tabular-nums text-[var(--text-primary)]"
            >
              {{ hoverReadout }}
            </span>
          </div>
          <span class="hidden h-3 w-px bg-[var(--border-subtle)] sm:block" aria-hidden="true" />
          <div class="flex items-center gap-1.5 font-mono-tech text-[10px] tabular-nums">
            <span class="text-[var(--text-secondary)]">{{ totalCount }}</span>
            <span class="uppercase tracking-[0.08em] text-[var(--text-muted)]">N</span>
            <span class="text-[var(--text-muted)]">/</span>
            <span class="text-[var(--text-secondary)]">{{ topology.groups.length }}</span>
            <span class="uppercase tracking-[0.08em] text-[var(--text-muted)]">G</span>
            <span class="text-[var(--text-muted)]">/</span>
            <span class="text-[var(--text-secondary)]">{{ topology.edges.length }}</span>
            <span class="uppercase tracking-[0.08em] text-[var(--text-muted)]">E</span>
          </div>
          <span class="h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">{{
            lastUpdateClock
          }}</span>
        </div>

        <button
          type="button"
          class="h-8 shrink-0 rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)] transition-colors duration-120 ease-out hover:border-[var(--accent-select)] hover:text-[var(--text-primary)]"
          @click="handleResetView"
        >
          {{ copy.fitView }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Fixed HUD panels anchor to this stage instead of the viewport, keeping them
   below the shared AppNavbar while preserving every existing top/bottom offset. */
.viewer-stage {
  transform: translateZ(0);
}

.viewer-stage :deep(aside.fixed) {
  max-height: calc(100dvh - 5rem);
}
</style>
