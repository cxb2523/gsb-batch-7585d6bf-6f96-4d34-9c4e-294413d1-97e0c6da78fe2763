<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getClientLocaleFromLocation, localizePath } from '../core/i18n';
import { viewerAppCopy } from '../core/i18n/app';
import type { CategoryDimension, CmsCategory, CmsProject } from '../core/cms/types';
import { renderMarkdown } from '../core/cms/markdown';
import type {
  MetricOrigin,
  NodeStatus,
  SelectedEntity,
  SourcedMetric,
  TelemetryMode,
  TelemetrySnapshot,
  TopologySchema,
  UnifiedEdgeState,
  UnifiedNodeState,
} from '../core/telemetry/types';

const props = withDefaults(
  defineProps<{
    entity: NonNullable<SelectedEntity>;
    snapshot: TelemetrySnapshot | null;
    topology: TopologySchema;
    categories?: CmsCategory[];
    projects?: CmsProject[];
    canEdit?: boolean;
    mode?: TelemetryMode;
  }>(),
  {
    categories: () => [],
    projects: () => [],
    canEdit: true,
    mode: 'live',
  },
);

const emit = defineEmits<{
  close: [];
}>();

type InspectorTab = 'telemetry' | 'docs';

const locale = getClientLocaleFromLocation();
const copy = viewerAppCopy[locale].inspector;

const activeTab = ref<InspectorTab>('telemetry');
const expandedProjectIds = ref<string[]>([]);

const node = computed(() => {
  const entity = props.entity;
  if (entity.kind !== 'node') return null;
  return props.topology.nodes.find((candidate) => candidate.id === entity.id) ?? null;
});

const edge = computed(() => {
  const entity = props.entity;
  if (entity.kind !== 'edge') return null;
  return props.topology.edges.find((candidate) => candidate.id === entity.id) ?? null;
});

const nodeState = computed<UnifiedNodeState | null>(() => {
  const entity = props.entity;
  if (entity.kind !== 'node' || props.snapshot === null) return null;
  return props.snapshot.nodes[entity.id] ?? null;
});

const edgeState = computed<UnifiedEdgeState | null>(() => {
  const entity = props.entity;
  if (entity.kind !== 'edge' || props.snapshot === null) return null;
  return props.snapshot.edges[entity.id] ?? null;
});

const group = computed(() => {
  const current = node.value;
  if (current === null) return null;
  return props.topology.groups.find((candidate) => candidate.id === current.groupId) ?? null;
});

const nodeTypeLabel = computed(() => node.value?.type.toUpperCase() ?? '--');
const nodeIp = computed(() => node.value?.ip ?? null);
const nodeHostname = computed(() => node.value?.hostname ?? null);
const nodeColor = computed(() => node.value?.color ?? null);
const nodeLinks = computed(() => node.value?.links ?? []);

type TelemetryState = UnifiedNodeState | UnifiedEdgeState;

interface OriginView {
  key: MetricOrigin;
  label: string;
  description: string;
  color: string;
}

const ORIGIN_VIEWS: Record<MetricOrigin, OriginView> = {
  measured: {
    key: 'measured',
    label: copy.originMeasured,
    description: 'Measured directly by an active collector',
    color: 'var(--status-healthy)',
  },
  derived: {
    key: 'derived',
    label: copy.originDerived,
    description: 'Derived or aggregated from other measurements',
    color: 'var(--brand-primary)',
  },
  heartbeat: {
    key: 'heartbeat',
    label: copy.originHeartbeat,
    description: copy.heartbeatNote,
    color: 'var(--text-secondary)',
  },
  simulated: {
    key: 'simulated',
    label: copy.originSimulated,
    description: 'Produced by a mock adapter or the incident simulator',
    color: 'var(--status-degraded)',
  },
};

function firstMetric(state: TelemetryState): SourcedMetric<unknown> | undefined {
  if ('status' in state) {
    return state.status ?? state.cpu ?? state.latencyMs ?? Object.values(state.metadata)[0];
  }
  return state.rps ?? state.errorRate ?? state.blockedRps;
}

function resolveOrigin(metric: SourcedMetric<unknown> | undefined): MetricOrigin {
  if (metric?.origin !== undefined) return metric.origin;
  // Adapters that predate origin tagging still identify themselves by source.
  if (
    metric !== undefined &&
    (metric.sourceId === 'incident-simulator' || metric.sourceId.startsWith('mock-'))
  ) {
    return 'simulated';
  }
  // In SIMULATE mode every untagged value comes from a mock source; in LIVE it
  // comes from the server collector.
  return props.mode === 'simulate' ? 'simulated' : 'measured';
}

function originViewOf(state: TelemetryState | null): OriginView | null {
  if (state === null) return null;
  return ORIGIN_VIEWS[resolveOrigin(firstMetric(state))];
}

const nodeOriginView = computed<OriginView | null>(() => originViewOf(nodeState.value));
const edgeOriginView = computed<OriginView | null>(() => originViewOf(edgeState.value));

const FRESHNESS_STALE_MS = 90_000;
const nowMs = ref(Date.now());
let freshnessTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  freshnessTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});

onBeforeUnmount(() => {
  if (freshnessTimer !== null) {
    clearInterval(freshnessTimer);
    freshnessTimer = null;
  }
});

function formatAge(ageMs: number): string {
  const seconds = Math.floor(ageMs / 1000);
  if (seconds < 1) return 'now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

const freshness = computed<{ label: string; stale: boolean; ageMs: number } | null>(() => {
  const timestamp =
    props.entity.kind === 'node' ? nodeState.value?.lastUpdated : edgeState.value?.lastUpdated;
  if (timestamp === undefined) return null;

  const ageMs = Math.max(0, nowMs.value - timestamp);
  const stale = props.mode === 'live' && ageMs > FRESHNESS_STALE_MS;
  return { label: stale ? copy.stale : formatAge(ageMs), stale, ageMs };
});

const showLiveEmptyState = computed(
  () => props.entity.kind === 'node' && props.mode === 'live' && nodeState.value === null,
);

const route = computed(() => {
  const current = edge.value;
  if (current === null) return null;
  const from = props.topology.nodes.find((candidate) => candidate.id === current.from);
  const to = props.topology.nodes.find((candidate) => candidate.id === current.to);
  return {
    fromId: current.from,
    toId: current.to,
    fromLabel: from?.label ?? current.from,
    toLabel: to?.label ?? current.to,
  };
});

const title = computed(() => {
  const entity = props.entity;
  if (entity.kind === 'node') return node.value?.label ?? entity.id;
  const current = route.value;
  return current === null ? entity.id : `${current.fromLabel} -> ${current.toLabel}`;
});

const entityType = computed(() =>
  props.entity.kind === 'node' ? copy.nodeInspector : copy.edgeInspector,
);

interface CategoryGroup {
  dimension: CategoryDimension;
  label: string;
  items: CmsCategory[];
}

const CATEGORY_DIMENSIONS: Array<{ dimension: CategoryDimension; label: string }> = [
  { dimension: 'environment', label: 'ENV' },
  { dimension: 'provider', label: 'PROVIDER' },
  { dimension: 'service', label: 'SERVICE' },
  { dimension: 'general', label: 'GENERAL' },
];

const categoryGroups = computed<CategoryGroup[]>(() => {
  const assigned = new Set(node.value?.categoryIds ?? []);
  return CATEGORY_DIMENSIONS.map((dimension) => ({
    dimension: dimension.dimension,
    label: dimension.label,
    items: props.categories.filter(
      (category) => category.dimension === dimension.dimension && assigned.has(category.id),
    ),
  })).filter((groupEntry) => groupEntry.items.length > 0);
});

const nodeProjects = computed<CmsProject[]>(() => {
  const assigned = new Set(node.value?.projectIds ?? []);
  return props.projects.filter((project) => assigned.has(project.id));
});

const renderedNodeDocs = computed(() => renderMarkdown(node.value?.docsMarkdown ?? ''));

function renderProjectDocs(project: CmsProject): string {
  return renderMarkdown(project.docsMarkdown);
}

const SAFE_EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/**
 * CMS-authored URLs are untrusted input. Only absolute http(s)/mailto links are
 * rendered as real hrefs so a stored `javascript:` or `data:` payload cannot
 * execute when an operator opens the inspector.
 */
function safeExternalHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return SAFE_EXTERNAL_SCHEMES.has(parsed.protocol) ? rawUrl : '#';
  } catch {
    return '#';
  }
}

function formatLinkTarget(url: string, maxLength = 52): string {
  let display = url;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    display = `${parsed.hostname}${path}`;
  } catch {
    display = url;
  }
  return display.length > maxLength ? `${display.slice(0, maxLength - 3)}...` : display;
}

function isProjectExpanded(projectId: string): boolean {
  return expandedProjectIds.value.includes(projectId);
}

function toggleProjectDocs(projectId: string): void {
  expandedProjectIds.value = isProjectExpanded(projectId)
    ? expandedProjectIds.value.filter((id) => id !== projectId)
    : [...expandedProjectIds.value, projectId];
}

function selectTab(tab: InspectorTab): void {
  activeTab.value = tab;
}

type StatusKey = NodeStatus | 'none';

interface StatusView {
  key: StatusKey;
  label: string;
  color: string;
  sourceId: string | null;
}

const statusView = computed<StatusView>(() => {
  const metric = nodeState.value?.status;
  switch (metric?.value) {
    case 'healthy':
      return {
        key: 'healthy',
        label: 'HEALTHY',
        color: 'var(--status-healthy)',
        sourceId: metric.sourceId,
      };
    case 'degraded':
      return {
        key: 'degraded',
        label: 'DEGRADED',
        color: 'var(--status-degraded)',
        sourceId: metric.sourceId,
      };
    case 'down':
      return { key: 'down', label: 'DOWN', color: 'var(--status-down)', sourceId: metric.sourceId };
    default:
      return { key: 'none', label: 'NO DATA', color: 'var(--text-muted)', sourceId: null };
  }
});

const integerFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function metricValue(metric: SourcedMetric<number> | undefined, digits = 0): string {
  if (metric === undefined || !Number.isFinite(metric.value)) return '--';
  return digits > 0 ? metric.value.toFixed(digits) : integerFormat.format(Math.round(metric.value));
}

function percentValue(metric: SourcedMetric<number> | undefined, digits = 2): string {
  if (metric === undefined || !Number.isFinite(metric.value)) return '--';
  return (metric.value * 100).toFixed(digits);
}

function sourceOf(metric: { sourceId: string } | undefined): string | null {
  return metric?.sourceId ?? null;
}

interface MetricCell {
  label: string;
  value: string;
  unit: string;
  sourceId: string | null;
  wide: boolean;
}

const metrics = computed<MetricCell[]>(() => {
  if (props.entity.kind === 'node') {
    const state = nodeState.value;
    return [
      {
        label: copy.cpu,
        value: metricValue(state?.cpu, 1),
        unit: '%',
        sourceId: sourceOf(state?.cpu),
        wide: false,
      },
      {
        label: copy.latency,
        value: metricValue(state?.latencyMs),
        unit: 'ms',
        sourceId: sourceOf(state?.latencyMs),
        wide: false,
      },
    ];
  }

  const state = edgeState.value;
  return [
    {
      label: copy.rps,
      value: metricValue(state?.rps),
      unit: '',
      sourceId: sourceOf(state?.rps),
      wide: false,
    },
    {
      label: copy.errorRate,
      value: percentValue(state?.errorRate),
      unit: '%',
      sourceId: sourceOf(state?.errorRate),
      wide: false,
    },
    {
      label: copy.blockedRps,
      value: metricValue(state?.blockedRps),
      unit: '',
      sourceId: sourceOf(state?.blockedRps),
      wide: true,
    },
  ];
});

interface MetadataRow {
  key: string;
  value: string;
  rawValue: string;
  sourceId: string;
  warn: boolean;
}

function formatMetadataValue(
  key: string,
  raw: string | number,
): { display: string; warn: boolean } {
  const normalized = key.toLowerCase();
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    const str = String(raw);
    if (normalized === 'lbpoolhealthy') {
      const healthy = str.toLowerCase() === 'true' || str === '1' || str.toLowerCase() === 'ok';
      return { display: healthy ? 'OK' : 'DEGRADED', warn: !healthy };
    }
    if (normalized === 'activetrigger') {
      return { display: str, warn: true };
    }
    if (normalized === 'image' && str.includes('@sha256:')) {
      return { display: str.split('@sha256:')[0] ?? str, warn: false };
    }
    return { display: str, warn: false };
  }

  if (normalized === 'edgerps' || normalized === 'originrps') {
    return { display: `${Number.parseFloat(raw.toFixed(1))} RPS`, warn: false };
  }

  if (normalized === 'lbpoolhealthy') {
    return { display: raw > 0 ? 'OK' : 'DEGRADED', warn: raw <= 0 };
  }

  if (normalized === 'activetrigger') {
    return { display: String(raw), warn: true };
  }

  if (normalized === 'tlsdaysleft') {
    const days = Math.round(raw);
    return { display: `${days} d`, warn: days < 14 };
  }

  if (normalized === 'replicas') {
    return { display: String(Math.round(raw)), warn: false };
  }

  if (normalized.endsWith('pct') || normalized.includes('percent')) {
    return { display: `${Number.parseFloat(raw.toFixed(1))}%`, warn: false };
  }

  return { display: String(raw), warn: false };
}

const metadataRows = computed<MetadataRow[]>(() => {
  const state = nodeState.value;
  if (state === null) return [];
  return Object.entries(state.metadata).map(([key, metric]) => {
    const formatted = formatMetadataValue(key, metric.value);
    return {
      key,
      value: formatted.display,
      rawValue: String(metric.value),
      sourceId: metric.sourceId,
      warn: formatted.warn,
    };
  });
});

function padTwo(part: number): string {
  return String(part).padStart(2, '0');
}

function formatClock(value: number | undefined): string {
  if (value === undefined || value <= 0) return '--:--:--';
  const date = new Date(value);
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
}

const lastUpdated = computed(() => {
  const timestamp =
    props.entity.kind === 'node' ? nodeState.value?.lastUpdated : edgeState.value?.lastUpdated;
  return formatClock(timestamp ?? props.snapshot?.timestamp);
});

watch(
  () => `${props.entity.kind}:${props.entity.id}`,
  () => {
    activeTab.value = 'telemetry';
    expandedProjectIds.value = [];
  },
);

function handleClose(): void {
  emit('close');
}
</script>

<template>
  <aside
    class="fixed bottom-3 left-3 right-3 z-20 max-h-[55dvh] overflow-y-auto rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] sm:top-4 sm:right-4 sm:bottom-auto sm:left-auto sm:max-h-[calc(100vh-2rem)] sm:w-[320px]"
    :aria-label="entityType"
  >
    <header class="border-b border-[var(--border-subtle)] px-3 py-2.5">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <p
            class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ entityType }}
          </p>
          <h2
            class="mt-1 truncate text-[14px] font-medium leading-[1.3] text-[var(--text-primary)]"
          >
            {{ title }}
          </h2>
          <p
            class="mt-0.5 truncate font-mono-tech text-[10px] leading-[1.4] tabular-nums text-[var(--text-muted)]"
          >
            {{ entity.id }}
          </p>
        </div>
        <button
          type="button"
          class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] text-[13px] leading-none text-[var(--text-secondary)] transition-colors duration-120 ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          :aria-label="copy.close"
          @click="handleClose"
        >
          &times;
        </button>
      </div>

      <template v-if="entity.kind === 'node'">
        <div
          class="mt-2 flex flex-wrap items-center gap-1.5 font-mono-tech text-[10px] leading-[1.4]"
        >
          <span
            v-if="nodeColor !== null"
            class="h-2 w-2 shrink-0 rounded-full border border-[var(--border-strong)]"
            :style="{ backgroundColor: nodeColor }"
            :title="nodeColor"
            role="img"
            :aria-label="`Node color ${nodeColor}`"
          />
          <span
            class="shrink-0 rounded-[2px] border border-[var(--border-strong)] px-1 py-px uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ nodeTypeLabel }}
          </span>
          <span class="uppercase tracking-[0.08em] text-[var(--text-muted)]">GROUP</span>
          <span class="truncate text-[var(--text-secondary)]">{{ group?.label ?? '--' }}</span>
        </div>

        <dl
          v-if="nodeIp !== null || nodeHostname !== null"
          class="mt-1.5 space-y-0.5 font-mono-tech text-[10px] leading-[1.4] tabular-nums"
        >
          <div v-if="nodeIp !== null" class="flex items-baseline gap-2">
            <dt class="w-16 shrink-0 uppercase tracking-[0.08em] text-[var(--text-muted)]">IP</dt>
            <dd class="truncate text-[var(--text-secondary)]">{{ nodeIp }}</dd>
          </div>
          <div v-if="nodeHostname !== null" class="flex items-baseline gap-2">
            <dt class="w-16 shrink-0 uppercase tracking-[0.08em] text-[var(--text-muted)]">
              HOSTNAME
            </dt>
            <dd class="truncate text-[var(--text-secondary)]">{{ nodeHostname }}</dd>
          </div>
        </dl>
      </template>

      <div v-else class="mt-2 flex items-baseline gap-2 font-mono-tech text-[10px] leading-[1.4]">
        <span class="uppercase tracking-[0.08em] text-[var(--text-muted)]">ROUTE</span>
        <span class="truncate text-[var(--text-secondary)]">
          {{ route?.fromId ?? '--' }}
          <span class="text-[var(--text-muted)]">-&gt;</span>
          {{ route?.toId ?? '--' }}
        </span>
      </div>
    </header>

    <template v-if="entity.kind === 'node'">
      <div
        class="grid grid-cols-2 gap-px border-b border-[var(--border-subtle)] bg-[var(--border-subtle)]"
      >
        <button
          type="button"
          class="relative py-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out"
          :class="
            activeTab === 'telemetry'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          "
          :aria-pressed="activeTab === 'telemetry'"
          @click="selectTab('telemetry')"
        >
          {{ copy.tabTelemetry }}
          <span
            v-if="activeTab === 'telemetry'"
            class="absolute inset-x-0 bottom-0 h-px bg-[var(--accent-select)]"
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          class="relative py-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out"
          :class="
            activeTab === 'docs'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          "
          :aria-pressed="activeTab === 'docs'"
          @click="selectTab('docs')"
        >
          {{ copy.tabDocs }}
          <span
            v-if="activeTab === 'docs'"
            class="absolute inset-x-0 bottom-0 h-px bg-[var(--accent-select)]"
            aria-hidden="true"
          />
        </button>
      </div>

      <template v-if="activeTab === 'telemetry'">
        <div
          class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5"
        >
          <div class="flex min-w-0 items-center gap-1.5">
            <span
              class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              Origin
            </span>
            <span
              v-if="nodeOriginView !== null"
              class="rounded-[2px] border px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em]"
              :style="{ borderColor: nodeOriginView.color, color: nodeOriginView.color }"
              :title="nodeOriginView.description"
            >
              {{ nodeOriginView.label }}
            </span>
            <span
              v-else
              class="rounded-[2px] border border-[var(--border-subtle)] px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              NO DATA
            </span>
          </div>
          <span
            v-if="freshness !== null"
            class="rounded-[2px] border px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em] tabular-nums"
            :class="
              freshness.stale
                ? 'border-[var(--status-degraded)] text-[var(--status-degraded)]'
                : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
            "
            :title="`Telemetry age: ${Math.floor(freshness.ageMs / 1000)}s`"
          >
            {{ freshness.label }}
          </span>
        </div>

        <template v-if="showLiveEmptyState">
          <section class="px-3 py-3">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ copy.staticNode }}
            </p>
            <p class="mt-1 text-[12px] leading-[1.4] text-[var(--text-primary)]">
              {{ copy.staticNodeHint }}
            </p>
            <a
              v-if="canEdit"
              :href="localizePath(`/cms?node=${entity.id}`, locale)"
              class="mt-2 inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-1.5 py-1 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)] transition-colors duration-120 ease-out hover:border-[var(--accent-select)]"
            >
              <span>{{ copy.bindInCms }}</span>
            </a>
          </section>
        </template>

        <template v-else>
          <section
            class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2"
          >
            <div class="flex items-center gap-1.5">
              <span
                class="h-1.5 w-1.5 rounded-full"
                :style="{ backgroundColor: statusView.color }"
                aria-hidden="true"
              />
              <span
                class="font-mono-tech text-[10px] uppercase tracking-[0.08em]"
                :style="{ color: statusView.color }"
              >
                {{ statusView.label }}
              </span>
            </div>
            <span class="truncate font-mono-tech text-[10px] text-[var(--text-secondary)]">
              {{ statusView.sourceId ?? '--' }}
            </span>
          </section>

          <section>
            <p
              class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              Metrics
            </p>
            <div
              class="grid grid-cols-2 gap-px border-t border-[var(--border-subtle)] bg-[var(--border-subtle)]"
            >
              <div
                v-for="metric in metrics"
                :key="metric.label"
                class="bg-[var(--bg-panel)] px-3 py-2"
                :class="metric.wide ? 'col-span-2' : ''"
              >
                <p
                  class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
                >
                  {{ metric.label }}
                </p>
                <p
                  class="mt-0.5 font-mono-tech text-[18px] font-medium leading-[1.2] tabular-nums text-[var(--text-primary)]"
                >
                  {{ metric.value
                  }}<span v-if="metric.unit" class="ml-0.5 text-[11px] text-[var(--text-muted)]">{{
                    metric.unit
                  }}</span>
                </p>
                <p
                  class="mt-0.5 truncate font-mono-tech text-[10px] leading-[1.4] text-[var(--text-secondary)]"
                >
                  {{ metric.sourceId ?? 'NO DATA' }}
                </p>
              </div>
            </div>
          </section>

          <section v-if="metadataRows.length > 0" class="border-t border-[var(--border-subtle)]">
            <p
              class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ copy.metadata }}
            </p>
            <table class="w-full table-fixed border-collapse">
              <tbody>
                <tr
                  v-for="row in metadataRows"
                  :key="row.key"
                  class="border-t border-[var(--border-subtle)]"
                >
                  <td class="w-[44%] px-3 py-1.5 align-top">
                    <p
                      class="truncate font-mono-tech text-[10px] leading-[1.4] text-[var(--text-secondary)]"
                      :title="row.key"
                    >
                      {{ row.key }}
                    </p>
                    <p
                      class="mt-0.5 truncate font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)]"
                      :title="row.sourceId"
                    >
                      {{ row.sourceId }}
                    </p>
                  </td>
                  <td
                    class="w-[56%] truncate px-3 py-1.5 text-right align-top font-mono-tech text-[11px] leading-[1.4] tabular-nums"
                    :title="row.rawValue"
                    :class="
                      row.warn ? 'text-[var(--status-degraded)]' : 'text-[var(--text-primary)]'
                    "
                  >
                    {{ row.value }}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <footer
            class="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2"
          >
            <span
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              Last Update
            </span>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]">{{
              lastUpdated
            }}</span>
          </footer>
        </template>
      </template>

      <template v-else>
        <section class="pb-2">
          <p
            class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ copy.categories }}
          </p>
          <p
            v-if="categoryGroups.length === 0"
            class="px-3 font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)]"
          >
            No categories assigned
          </p>
          <div
            v-for="categoryGroup in categoryGroups"
            :key="categoryGroup.dimension"
            class="border-t border-[var(--border-subtle)] px-3 py-1.5 first:border-t-0"
          >
            <p
              class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ categoryGroup.label }}
            </p>
            <div class="mt-1 flex flex-wrap gap-1">
              <span
                v-for="category in categoryGroup.items"
                :key="category.id"
                class="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-tech text-[10px] leading-[1.4] text-[var(--text-secondary)]"
              >
                <span
                  class="h-1.5 w-1.5 shrink-0 rounded-full"
                  :style="{ backgroundColor: category.color }"
                  aria-hidden="true"
                />
                {{ category.name }}
              </span>
            </div>
          </div>
        </section>

        <section class="border-t border-[var(--border-subtle)]">
          <p
            class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ copy.projects }}
          </p>
          <p
            v-if="nodeProjects.length === 0"
            class="px-3 pb-2 font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)]"
          >
            No projects assigned
          </p>
          <div
            v-for="project in nodeProjects"
            :key="project.id"
            class="border-t border-[var(--border-subtle)] px-3 py-2"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span
                    class="font-mono-tech text-[10px] tracking-[0.02em] text-[var(--text-primary)]"
                  >
                    {{ project.code }}
                  </span>
                  <span class="truncate text-[11px] leading-[1.4] text-[var(--text-secondary)]">{{
                    project.name
                  }}</span>
                </div>
                <a
                  v-if="project.repoUrl"
                  :href="safeExternalHref(project.repoUrl)"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="mt-0.5 block truncate font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)] underline decoration-[var(--border-strong)] underline-offset-2 transition-colors duration-120 ease-out hover:text-[var(--text-secondary)] hover:decoration-[var(--accent-select)]"
                >
                  {{ project.repoUrl }}
                </a>
                <div
                  v-if="project.links && project.links.length > 0"
                  class="mt-1 flex flex-col gap-0.5"
                >
                  <a
                    v-for="link in project.links"
                    :key="`${link.label}:${link.url}`"
                    :href="safeExternalHref(link.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="flex min-w-0 items-baseline gap-1.5 font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)] transition-colors duration-120 ease-out hover:text-[var(--text-secondary)]"
                  >
                    <span
                      class="shrink-0 uppercase tracking-[0.08em] text-[var(--text-secondary)]"
                      >{{ link.label }}</span
                    >
                    <span class="shrink-0" aria-hidden="true">-&gt;</span>
                    <span class="truncate">{{ formatLinkTarget(link.url, 40) }}</span>
                  </a>
                </div>
                <p
                  v-if="project.description"
                  class="mt-1 text-[11px] leading-[1.4] text-[var(--text-secondary)]"
                >
                  {{ project.description }}
                </p>
                <a
                  :href="localizePath(`/docs?project=${project.id}`, locale)"
                  class="mt-1.5 inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--brand-primary)] transition-colors duration-120 ease-out hover:border-[var(--brand-primary)]"
                >
                  <span>{{ copy.fullDocs }}</span>
                </a>
              </div>
              <button
                type="button"
                class="shrink-0 rounded-[2px] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-120 ease-out hover:border-[var(--border-strong)]"
                :class="
                  isProjectExpanded(project.id)
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                "
                :aria-expanded="isProjectExpanded(project.id)"
                @click="toggleProjectDocs(project.id)"
              >
                {{ isProjectExpanded(project.id) ? 'Hide' : 'Docs' }}
              </button>
            </div>
            <div
              v-if="isProjectExpanded(project.id)"
              class="mt-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1"
              v-html="renderProjectDocs(project)"
            />
          </div>
        </section>

        <section v-if="nodeLinks.length > 0" class="border-t border-[var(--border-subtle)]">
          <p
            class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            Other Links
          </p>
          <div>
            <a
              v-for="link in nodeLinks"
              :key="`${link.label}:${link.url}`"
              :href="safeExternalHref(link.url)"
              target="_blank"
              rel="noopener noreferrer"
              class="flex min-w-0 items-baseline justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-1.5 font-mono-tech text-[10px] leading-[1.4] transition-colors duration-120 ease-out first:border-t-0 hover:bg-[var(--bg-elevated)]"
            >
              <span class="shrink-0 uppercase tracking-[0.08em] text-[var(--text-secondary)]">{{
                link.label
              }}</span>
              <span class="flex min-w-0 items-baseline gap-1.5">
                <span class="shrink-0 text-[var(--text-muted)]" aria-hidden="true">-&gt;</span>
                <span class="truncate text-[var(--text-muted)]">{{
                  formatLinkTarget(link.url)
                }}</span>
              </span>
            </a>
          </div>
        </section>

        <section class="border-t border-[var(--border-subtle)]">
          <p
            class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ copy.nodeDocs }}
          </p>
          <div class="px-3 pb-2" v-html="renderedNodeDocs" />
          <p
            v-if="(node?.docsMarkdown ?? '').trim().length === 0"
            class="px-3 pb-2 font-mono-tech text-[10px] leading-[1.4] text-[var(--text-muted)]"
          >
            {{ copy.noDocs }}
          </p>
        </section>

        <footer class="border-t border-[var(--border-subtle)] px-3 py-2">
          <div class="grid gap-1.5" :class="canEdit ? 'grid-cols-2' : 'grid-cols-1'">
            <a
              :href="localizePath(`/docs?node=${entity.id}`, locale)"
              class="flex h-7 items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--brand-primary)] transition-colors duration-120 ease-out hover:border-[var(--brand-primary)]"
            >
              <span>{{ copy.fullDocs }}</span>
            </a>
            <a
              v-if="canEdit"
              :href="localizePath(`/cms?node=${entity.id}`, locale)"
              class="flex h-7 items-center justify-between gap-2 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)] transition-colors duration-120 ease-out hover:border-[var(--accent-select)]"
            >
              <span>{{ copy.editInCms }}</span>
            </a>
          </div>
        </footer>
      </template>
    </template>

    <template v-else>
      <div
        class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5"
      >
        <div class="flex min-w-0 items-center gap-1.5">
          <span
            class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            Origin
          </span>
          <span
            v-if="edgeOriginView !== null"
            class="rounded-[2px] border px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em]"
            :style="{ borderColor: edgeOriginView.color, color: edgeOriginView.color }"
            :title="edgeOriginView.description"
          >
            {{ edgeOriginView.label }}
          </span>
          <span
            v-else
            class="rounded-[2px] border border-[var(--border-subtle)] px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            NO DATA
          </span>
        </div>
        <span
          v-if="freshness !== null"
          class="rounded-[2px] border px-1 py-px font-mono-tech text-[9px] uppercase tracking-[0.08em] tabular-nums"
          :class="
            freshness.stale
              ? 'border-[var(--status-degraded)] text-[var(--status-degraded)]'
              : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
          "
          :title="`Telemetry age: ${Math.floor(freshness.ageMs / 1000)}s`"
        >
          {{ freshness.label }}
        </span>
      </div>

      <section>
        <p
          class="px-3 pt-2 pb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
        >
          Metrics
        </p>
        <div
          class="grid grid-cols-2 gap-px border-t border-[var(--border-subtle)] bg-[var(--border-subtle)]"
        >
          <div
            v-for="metric in metrics"
            :key="metric.label"
            class="bg-[var(--bg-panel)] px-3 py-2"
            :class="metric.wide ? 'col-span-2' : ''"
          >
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ metric.label }}
            </p>
            <p
              class="mt-0.5 font-mono-tech text-[18px] font-medium leading-[1.2] tabular-nums text-[var(--text-primary)]"
            >
              {{ metric.value
              }}<span v-if="metric.unit" class="ml-0.5 text-[11px] text-[var(--text-muted)]">{{
                metric.unit
              }}</span>
            </p>
            <p
              class="mt-0.5 truncate font-mono-tech text-[10px] leading-[1.4] text-[var(--text-secondary)]"
            >
              {{ metric.sourceId ?? 'NO DATA' }}
            </p>
          </div>
        </div>
      </section>

      <footer
        class="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2"
      >
        <span
          class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
        >
          Last Update
        </span>
        <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]">{{
          lastUpdated
        }}</span>
      </footer>
    </template>
  </aside>
</template>
