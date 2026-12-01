<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { docsAppCopy } from '../../core/i18n/app';
import { IsometricEngine } from '../../core/engine';
import type {
  SelectedEntity,
  TelemetryReadView,
  TopologySchema,
  UnifiedEdgeState,
  UnifiedNodeState,
} from '../../core/telemetry/types';
import { resolveTheme, subscribeTheme } from '../../core/theme';

const props = defineProps<{
  topology: TopologySchema;
  visibleNodeIds: Set<string> | null;
  highlightNodeId?: string | null;
  fullViewerHref: string;
  caption: string;
}>();

const emit = defineEmits<{
  'select-node': [id: string];
}>();

const hostRef = ref<HTMLElement | null>(null);

const locale = getClientLocaleFromLocation();
const copy = docsAppCopy[locale];

// Plain handles: the Three.js engine must never enter Vue reactivity.
let engine: IsometricEngine | null = null;
let unsubscribeTheme: (() => void) | null = null;

/**
 * Static, allocation-free telemetry for documentation previews: every node is
 * healthy and every link carries a gentle nominal flow, so the mini-viewer
 * animates clean traffic without spawning network adapters or polling.
 */
function createNominalTelemetry(topology: TopologySchema): TelemetryReadView {
  const timestamp = Date.now();
  const sourceId = 'docs-mini-viewer';

  const nodes = new Map<string, UnifiedNodeState>();
  for (const node of topology.nodes) {
    nodes.set(node.id, {
      nodeId: node.id,
      status: { value: 'healthy', sourceId, timestamp },
      metadata: {},
      lastUpdated: timestamp,
    });
  }

  const edges = new Map<string, UnifiedEdgeState>();
  topology.edges.forEach((edge, index) => {
    edges.set(edge.id, {
      edgeId: edge.id,
      rps: { value: 84 + (index % 6) * 16, sourceId, timestamp },
      errorRate: { value: 0, sourceId, timestamp },
      lastUpdated: timestamp,
    });
  });

  return {
    getNodeState: (nodeId) => nodes.get(nodeId),
    getEdgeState: (edgeId) => edges.get(edgeId),
    isIncidentActive: () => false,
  };
}

function handleSelect(entity: SelectedEntity): void {
  if (entity !== null && entity.kind === 'node') emit('select-node', entity.id);
}

function syncSelection(): void {
  engine?.selectEntity(props.highlightNodeId ? { kind: 'node', id: props.highlightNodeId } : null);
}

function handleReset(): void {
  engine?.resetCamera();
}

watch(
  () => props.visibleNodeIds,
  (ids) => {
    engine?.applyFilter(ids);
  },
);

watch(
  () => props.highlightNodeId,
  () => {
    syncSelection();
  },
);

onMounted(() => {
  unsubscribeTheme = subscribeTheme(({ resolved }) => {
    engine?.setTheme(resolved);
  });

  const host = hostRef.value;
  if (host === null) return;

  engine = new IsometricEngine(
    host,
    props.topology,
    createNominalTelemetry(props.topology),
    { onSelect: handleSelect },
    resolveTheme(),
  );

  engine.applyFilter(props.visibleNodeIds);
  syncSelection();
});

onBeforeUnmount(() => {
  unsubscribeTheme?.();
  unsubscribeTheme = null;
  engine?.dispose();
  engine = null;
});
</script>

<template>
  <figure
    class="relative h-[240px] overflow-hidden rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] sm:h-[280px]"
  >
    <div ref="hostRef" class="absolute inset-0" :aria-label="copy.topologyPreview" />

    <div
      class="pointer-events-none absolute inset-x-2 top-2 z-10 flex items-start justify-between gap-2"
    >
      <span
        class="pointer-events-auto max-w-[68%] truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] px-1.5 py-1 font-mono-tech text-[10px] uppercase leading-[1.3] tracking-[0.08em] text-[var(--text-secondary)]"
        :title="caption"
      >
        {{ caption }}
      </span>

      <div class="pointer-events-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          class="flex h-6 items-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] px-1.5 font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          @click="handleReset"
        >
          {{ copy.fitView }}
        </button>
        <a
          :href="fullViewerHref"
          class="flex h-6 items-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-panel-translucent)] px-1.5 font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-primary)] transition-colors duration-[120ms] ease-out hover:border-[var(--accent-select)]"
        >
          {{ copy.openIn3d }}
        </a>
      </div>
    </div>

    <figcaption
      class="pointer-events-none absolute bottom-2 left-2 z-10 font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
    >
      Click a node to open its documentation
    </figcaption>
  </figure>
</template>
