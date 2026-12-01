<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { renderMarkdown } from '../../core/cms/markdown';
import type { CategoryDimension, CmsCategory, CmsState } from '../../core/cms/types';
import { classifyEdgeLayer, type EdgeLayer } from '../../core/engine';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { cmsAppCopy } from '../../core/i18n/app';
import type {
  ExternalLink,
  NodeTelemetryBinding,
  NodeType,
  TelemetrySourceKind,
  TelemetrySourceSummary,
  TopologyEdge,
  TopologyGroup,
  TopologyNode,
} from '../../core/telemetry/types';

const props = defineProps<{
  state: CmsState;
  initialNodeId?: string | null;
}>();

const emit = defineEmits<{
  change: [];
}>();

const locale = getClientLocaleFromLocation();
const t = cmsAppCopy[locale];

function tr(en: string, es: string): string {
  return locale === 'es' ? es : en;
}

type SelectionKind = 'node' | 'group' | 'edge';

interface Selection {
  kind: SelectionKind;
  id: string;
}

interface DragState {
  mode: 'pan' | 'node' | 'group' | 'resize' | 'marquee' | 'multi';
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  nodeId?: string;
  groupId?: string;
  children?: Array<{ node: TopologyNode; x: number; y: number }>;
  additive?: boolean;
  baseSelection?: Selection[];
  multiNodes?: Array<{ node: TopologyNode; x: number; y: number }>;
  multiGroups?: Array<{ group: TopologyGroup; x: number; y: number }>;
}

interface GridLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  major: boolean;
}

interface AxisTick {
  x: number;
  y: number;
  text: string;
  anchor: 'start' | 'middle';
}

interface DiscoveredHost {
  hostId: string;
  host: string;
  name: string;
  available: boolean;
}

const NODE_W = 2.4;
const NODE_H = 1.5;
const MIN_ZOOM = 4;
const MAX_ZOOM = 160;
const SNAP = 0.5;

const TYPE_BADGE: Record<NodeType, string> = {
  internet: 'NET',
  cdn: 'CDN',
  lb: 'LB',
  frontend: 'FE',
  server: 'APP',
  db: 'DB',
  cache: 'CACHE',
  storage: 'BLOB',
};

const DEFAULT_GROUP_COLOR = '#2C3036';
const GROUP_COLORS = [
  DEFAULT_GROUP_COLOR,
  '#38BDF8',
  '#60A5FA',
  '#818CF8',
  '#34D399',
  '#FB923C',
  '#FB7185',
  '#22D3EE',
];

const DEFAULT_NODE_COLOR = '#22252A';
const NODE_COLORS = [
  DEFAULT_NODE_COLOR,
  '#38BDF8',
  '#60A5FA',
  '#818CF8',
  '#34D399',
  '#FB923C',
  '#FB7185',
  '#22D3EE',
  '#A78BFA',
];

const NODE_TYPES: Array<{ value: NodeType; label: string }> = [
  { value: 'internet', label: 'INTERNET / WAN' },
  { value: 'cdn', label: 'CDN / WAF' },
  { value: 'lb', label: 'LOAD BALANCER' },
  { value: 'frontend', label: 'FRONTEND' },
  { value: 'server', label: 'APP SERVER' },
  { value: 'db', label: 'DATABASE' },
  { value: 'cache', label: 'CACHE' },
  { value: 'storage', label: 'BLOB STORAGE' },
];

const canvasRef = ref<SVGSVGElement | null>(null);
const containerRef = ref<HTMLDivElement | null>(null);
const width = ref(1000);
const height = ref(700);
const zoom = ref(36);
const center = ref({ x: 2, y: 2 });
const selectedItems = ref<Selection[]>([]);
const selected = computed<Selection | null>({
  get: () => (selectedItems.value.length === 1 ? selectedItems.value[0] : null),
  set: (value) => {
    selectedItems.value = value === null ? [] : [value];
  },
});
const canvasMode = ref<'select' | 'pan'>('select');
const marquee = ref<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
const connecting = ref(false);
const connectSource = ref<string | null>(null);
const docsMode = ref<'edit' | 'preview'>('edit');
const telemetryExpanded = ref(false);
const availableSources = ref<TelemetrySourceSummary[]>([]);
const discoveredHosts = ref<DiscoveredHost[]>([]);
const discoveringHosts = ref(false);
const discoverError = ref<string | null>(null);
const visibleEdgeLayers = ref<EdgeLayer[]>(['traffic', 'database', 'storage']);
const hoveredNodeId = ref<string | null>(null);
const hoveredEdgeId = ref<string | null>(null);

const EDGE_LAYER_BUTTONS: Array<{ id: EdgeLayer; label: string }> = [
  { id: 'traffic', label: 'HTTP' },
  { id: 'database', label: 'DB' },
  { id: 'storage', label: 'BLOB' },
];

let resizeObserver: ResizeObserver | null = null;
let drag: DragState | null = null;
let fitted = false;

const visible = computed(() => {
  const worldW = width.value / zoom.value;
  const worldH = height.value / zoom.value;
  return {
    minX: center.value.x - worldW / 2,
    maxX: center.value.x + worldW / 2,
    minY: center.value.y - worldH / 2,
    maxY: center.value.y + worldH / 2,
  };
});

const viewBox = computed(() => {
  const bounds = visible.value;
  return `${round2(bounds.minX)} ${round2(bounds.minY)} ${round2(bounds.maxX - bounds.minX)} ${round2(bounds.maxY - bounds.minY)}`;
});

const gridLines = computed<GridLine[]>(() => {
  const bounds = visible.value;
  const step = zoom.value < 8 ? 5 : 1;
  const lines: GridLine[] = [];
  const startX = Math.floor(bounds.minX / step) * step;
  const startY = Math.floor(bounds.minY / step) * step;

  for (let x = startX; x <= bounds.maxX; x += step) {
    lines.push({ x1: x, y1: bounds.minY, x2: x, y2: bounds.maxY, major: isMajor(x) });
  }
  for (let y = startY; y <= bounds.maxY; y += step) {
    lines.push({ x1: bounds.minX, y1: y, x2: bounds.maxX, y2: y, major: isMajor(y) });
  }
  return lines.slice(0, 1200);
});

const axisTicks = computed<AxisTick[]>(() => {
  const bounds = visible.value;
  const step = zoom.value < 8 ? 10 : 5;
  const ticks: AxisTick[] = [];
  const startX = Math.ceil(bounds.minX / step) * step;
  const startY = Math.ceil(bounds.minY / step) * step;

  for (let x = startX; x <= bounds.maxX; x += step) {
    ticks.push({ x, y: bounds.minY + screenPx(13), text: String(Math.round(x)), anchor: 'middle' });
  }
  for (let y = startY; y <= bounds.maxY; y += step) {
    ticks.push({
      x: bounds.minX + screenPx(6),
      y: y - screenPx(5),
      text: String(Math.round(y)),
      anchor: 'start',
    });
  }
  return ticks.slice(0, 200);
});

const selectedNode = computed<TopologyNode | null>(() => {
  const current = selected.value;
  if (current === null || current.kind !== 'node') return null;
  return findNode(current.id) ?? null;
});

const glancesSources = computed(() =>
  availableSources.value.filter((source) => source.kind === 'glances'),
);

const portainerSources = computed(() =>
  availableSources.value.filter((source) => source.kind === 'portainer'),
);

const cloudflareSources = computed(() =>
  availableSources.value.filter((source) => source.kind === 'cloudflare'),
);

const zabbixSources = computed(() =>
  availableSources.value.filter((source) => source.kind === 'zabbix'),
);

const selectedTelemetry = computed(() => selectedNode.value?.telemetry ?? null);

const telemetryLinked = computed(() => hasTelemetryBinding(selectedNode.value));

const selectedGlancesSourceId = computed(
  () => selectedNode.value?.telemetry?.glances?.sourceId ?? '',
);

const selectedPortainerSourceId = computed(
  () => selectedNode.value?.telemetry?.portainer?.sourceId ?? '',
);

const selectedCloudflareSourceId = computed(
  () => selectedNode.value?.telemetry?.cloudflare?.sourceId ?? '',
);

const selectedZabbixSourceId = computed(
  () => selectedNode.value?.telemetry?.zabbix?.sourceId ?? '',
);

const selectedZabbixHostId = computed(() => selectedNode.value?.telemetry?.zabbix?.hostId ?? '');

const selectedZabbixHostMissing = computed(() => {
  const id = selectedZabbixHostId.value;
  return id.length > 0 && !discoveredHosts.value.some((host) => host.hostId === id) ? id : '';
});

const glancesMissingId = computed(() => {
  const id = selectedGlancesSourceId.value;
  return id.length > 0 && !glancesSources.value.some((source) => source.id === id) ? id : '';
});

const portainerMissingId = computed(() => {
  const id = selectedPortainerSourceId.value;
  return id.length > 0 && !portainerSources.value.some((source) => source.id === id) ? id : '';
});

const cloudflareMissingId = computed(() => {
  const id = selectedCloudflareSourceId.value;
  return id.length > 0 && !cloudflareSources.value.some((source) => source.id === id) ? id : '';
});

const zabbixMissingId = computed(() => {
  const id = selectedZabbixSourceId.value;
  return id.length > 0 && !zabbixSources.value.some((source) => source.id === id) ? id : '';
});

const selectedGroup = computed<TopologyGroup | null>(() => {
  const current = selected.value;
  if (current === null || current.kind !== 'group') return null;
  return findGroup(current.id) ?? null;
});

const selectedEdge = computed<TopologyEdge | null>(() => {
  const current = selected.value;
  if (current === null || current.kind !== 'edge') return null;
  return props.state.topology.edges.find((edge) => edge.id === current.id) ?? null;
});

const categoryGroups = computed<
  Array<{ dimension: CategoryDimension; label: string; items: CmsCategory[] }>
>(() => [
  {
    dimension: 'environment',
    label: t.categories.dimensions.environment.title,
    items: props.state.categories.filter((c) => c.dimension === 'environment'),
  },
  {
    dimension: 'provider',
    label: t.categories.dimensions.provider.title,
    items: props.state.categories.filter((c) => c.dimension === 'provider'),
  },
  {
    dimension: 'service',
    label: t.categories.dimensions.service.title,
    items: props.state.categories.filter((c) => c.dimension === 'service'),
  },
  {
    dimension: 'general',
    label: t.categories.dimensions.general.title,
    items: props.state.categories.filter((c) => c.dimension === 'general'),
  },
]);

const categoryById = computed(() => {
  const map = new Map<string, CmsCategory>();
  for (const cat of props.state.categories) map.set(cat.id, cat);
  return map;
});

function resolvedCategories(ids: string[] | undefined): CmsCategory[] {
  if (!ids || ids.length === 0) return [];
  const list: CmsCategory[] = [];
  for (const id of ids) {
    const found = categoryById.value.get(id);
    if (found) list.push(found);
  }
  return list;
}

function nodeLabelText(label: string): string {
  return truncate(label.trim() || '--', 20);
}

function nodeLabelFontSize(label: string): number {
  const text = nodeLabelText(label);
  const maxWidth = NODE_W - 0.34;
  // Monospace glyph advance is ~0.62 * fontSize
  const fitSize = maxWidth / (Math.max(1, text.length) * 0.62);
  return clamp(fitSize, 0.13, 0.24);
}

function nodeIpFontSize(ip: string): number {
  const text = truncate(ip, 22);
  const maxWidth = NODE_W - 0.34;
  const fitSize = maxWidth / (Math.max(1, text.length) * 0.62);
  return clamp(fitSize, 0.11, 0.17);
}

const handleSize = computed(() => clamp(14 / zoom.value, 0.4, 1));

const isMultiSelected = computed(() => selectedItems.value.length > 1);

const selectedNodes = computed<TopologyNode[]>(() => {
  const ids = new Set(
    selectedItems.value.filter((item) => item.kind === 'node').map((item) => item.id),
  );
  return props.state.topology.nodes.filter((node) => ids.has(node.id));
});

const selectedGroups = computed<TopologyGroup[]>(() => {
  const ids = new Set(
    selectedItems.value.filter((item) => item.kind === 'group').map((item) => item.id),
  );
  return props.state.topology.groups.filter((group) => ids.has(group.id));
});

const selectedEdges = computed<TopologyEdge[]>(() => {
  const ids = new Set(
    selectedItems.value.filter((item) => item.kind === 'edge').map((item) => item.id),
  );
  return props.state.topology.edges.filter((edge) => ids.has(edge.id));
});

const marqueeRect = computed(() => {
  const box = marquee.value;
  if (box === null) return null;
  const x = Math.min(box.x1, box.x2);
  const y = Math.min(box.y1, box.y2);
  return { x, y, width: Math.abs(box.x2 - box.x1), height: Math.abs(box.y2 - box.y1) };
});

const statusPrompt = computed(() => {
  if (!connecting.value) {
    if (isMultiSelected.value) {
      return tr(
        `MULTI-SELECT // ${selectedItems.value.length} ITEMS (CMD/CTRL+CLICK)`,
        `SELECCIÓN MÚLTIPLE // ${selectedItems.value.length} ELEMENTOS (CMD/CTRL+CLICK)`,
      );
    }
    const current = selected.value;
    if (current === null) {
      return canvasMode.value === 'select'
        ? tr(
            'SELECT MODE // DRAG BOX OR CMD/CTRL+CLICK',
            'MODO SELECCIÓN // ARRASTRA UN RECUADRO O CMD/CTRL+CLICK',
          )
        : tr('PAN MODE // DRAG CANVAS', 'MODO PAN // ARRASTRA EL LIENZO');
    }
    return tr(
      `SELECTED ${current.kind.toUpperCase()} ${current.id}`,
      `SELECCIONADO ${selectionKindLabel(current.kind)} ${current.id}`,
    );
  }
  if (connectSource.value !== null) {
    return tr(
      `SELECT TARGET NODE // ${connectSource.value}`,
      `SELECCIONA NODO DESTINO // ${connectSource.value}`,
    );
  }
  return tr('SELECT SOURCE NODE', 'SELECCIONA NODO ORIGEN');
});

function selectionKindLabel(kind: SelectionKind): string {
  if (kind === 'node') return tr('NODE', 'NODO');
  if (kind === 'group') return tr('GROUP', 'GRUPO');
  return tr('EDGE', 'ENLACE');
}

const inspectorTitle = computed(() => {
  if (isMultiSelected.value) {
    return tr(
      `${selectedItems.value.length} ITEMS SELECTED`,
      `${selectedItems.value.length} ELEMENTOS SELECCIONADOS`,
    );
  }
  if (selectedNode.value !== null) return selectedNode.value.label || selectedNode.value.id;
  if (selectedGroup.value !== null) return selectedGroup.value.label;
  if (selectedEdge.value !== null) {
    return `${nodeLabel(selectedEdge.value.from)} -> ${nodeLabel(selectedEdge.value.to)}`;
  }
  return tr('NO SELECTION', 'SIN SELECCIÓN');
});

const inspectorSubtitle = computed(() => {
  if (isMultiSelected.value) {
    const parts: string[] = [];
    if (selectedNodes.value.length > 0) {
      parts.push(`${selectedNodes.value.length} ${tr('NODES', 'NODOS')}`);
    }
    if (selectedGroups.value.length > 0) {
      parts.push(`${selectedGroups.value.length} ${tr('GROUPS', 'GRUPOS')}`);
    }
    if (selectedEdges.value.length > 0) {
      parts.push(`${selectedEdges.value.length} ${tr('EDGES', 'ENLACES')}`);
    }
    return `${tr('BULK EDIT', 'EDICIÓN MASIVA')} // ${parts.join(' · ')}`;
  }
  if (selectedNode.value !== null) {
    return `${tr('NODE', 'NODO')} // ${selectedNode.value.id}`;
  }
  if (selectedGroup.value !== null) {
    return `${tr('GROUP', 'GRUPO')} // ${selectedGroup.value.id}`;
  }
  if (selectedEdge.value !== null) {
    return `${tr('EDGE', 'ENLACE')} // ${selectedEdge.value.id}`;
  }
  return tr('TOPOLOGY OVERVIEW', 'RESUMEN DE TOPOLOGÍA');
});

const inspectorHeading = computed(() => {
  if (isMultiSelected.value) return t.canvas.multiSelect;
  if (selectedNode.value !== null) return t.canvas.nodeInspector;
  if (selectedGroup.value !== null) return t.canvas.zoneInspector;
  if (selectedEdge.value !== null) return t.canvas.edgeInspector;
  return 'INSPECTOR';
});

const edgeFromLabel = computed(() =>
  selectedEdge.value === null ? '' : nodeLabel(selectedEdge.value.from),
);
const edgeToLabel = computed(() =>
  selectedEdge.value === null ? '' : nodeLabel(selectedEdge.value.to),
);

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function snap(value: number): number {
  return Math.round(value / SNAP) * SNAP;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isMajor(value: number): boolean {
  return Math.abs(value % 5) < 0.0001;
}

function screenPx(value: number): number {
  return value / zoom.value;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}...` : value;
}

function typeBadge(type: NodeType): string {
  return TYPE_BADGE[type];
}

function findNode(id: string): TopologyNode | undefined {
  return props.state.topology.nodes.find((node) => node.id === id);
}

function findGroup(id: string | undefined): TopologyGroup | undefined {
  if (id === undefined) return undefined;
  return props.state.topology.groups.find((group) => group.id === id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTelemetrySourceKind(value: unknown): value is TelemetrySourceKind {
  return (
    value === 'glances' ||
    value === 'portainer' ||
    value === 'active_probe' ||
    value === 'cloudflare' ||
    value === 'zabbix'
  );
}

function parseTelemetrySourceSummary(value: unknown): TelemetrySourceSummary | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (!isTelemetrySourceKind(value.kind)) return null;
  const lastStatus =
    value.lastStatus === 'ok' || value.lastStatus === 'degraded' || value.lastStatus === 'error'
      ? value.lastStatus
      : null;
  return {
    id: value.id,
    name: value.name,
    kind: value.kind,
    enabled: value.enabled !== false,
    pollIntervalSec:
      typeof value.pollIntervalSec === 'number' && Number.isFinite(value.pollIntervalSec)
        ? value.pollIntervalSec
        : 15,
    lastStatus,
    lastError: typeof value.lastError === 'string' ? value.lastError : null,
    lastCheckedAt: typeof value.lastCheckedAt === 'string' ? value.lastCheckedAt : null,
  };
}

async function loadAvailableSources(): Promise<void> {
  try {
    const response = await fetch('/api/sources', { headers: { accept: 'application/json' } });
    if (!response.ok) {
      availableSources.value = [];
      return;
    }
    const payload: unknown = await response.json();
    const rawSources = isRecord(payload) ? payload.sources : null;
    if (!Array.isArray(rawSources)) {
      availableSources.value = [];
      return;
    }
    availableSources.value = rawSources
      .map(parseTelemetrySourceSummary)
      .filter((source): source is TelemetrySourceSummary => source !== null);
  } catch {
    availableSources.value = [];
  }
}

function hasTelemetryBinding(node: TopologyNode | null): boolean {
  const telemetry = node?.telemetry;
  if (telemetry === undefined) return false;
  return (
    telemetry.probe !== undefined ||
    telemetry.glances !== undefined ||
    telemetry.portainer !== undefined ||
    telemetry.cloudflare !== undefined ||
    telemetry.zabbix !== undefined
  );
}

function ensureNodeTelemetry(node: TopologyNode): NonNullable<TopologyNode['telemetry']> {
  if (node.telemetry === undefined) node.telemetry = {};
  return node.telemetry;
}

/**
 * Drops empty sub-objects so a cleared inspector form leaves no residue in
 * JSON export. Runs after every telemetry field edit.
 */
function pruneNodeTelemetry(node: TopologyNode): void {
  const telemetry = node.telemetry;
  if (telemetry === undefined) return;
  if (telemetry.probe !== undefined && telemetry.probe.url.trim().length === 0) {
    delete telemetry.probe;
  }
  if (telemetry.glances !== undefined && telemetry.glances.sourceId.trim().length === 0) {
    delete telemetry.glances;
  }
  if (telemetry.portainer !== undefined && telemetry.portainer.sourceId.trim().length === 0) {
    delete telemetry.portainer;
  }
  if (telemetry.cloudflare !== undefined && telemetry.cloudflare.sourceId.trim().length === 0) {
    delete telemetry.cloudflare;
  }
  if (telemetry.zabbix !== undefined && telemetry.zabbix.sourceId.trim().length === 0) {
    delete telemetry.zabbix;
  }
  if (
    telemetry.probe === undefined &&
    telemetry.glances === undefined &&
    telemetry.portainer === undefined &&
    telemetry.cloudflare === undefined &&
    telemetry.zabbix === undefined
  ) {
    node.telemetry = undefined;
  }
}

function setProbeUrl(node: TopologyNode, event: Event): void {
  const url = (event.target as HTMLInputElement).value;
  const telemetry = ensureNodeTelemetry(node);
  telemetry.probe = { ...telemetry.probe, url };
  pruneNodeTelemetry(node);
  emit('change');
}

function setProbeTls(node: TopologyNode, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const probe = node.telemetry?.probe;
  if (probe === undefined) return;
  if (checked) probe.checkTls = true;
  else delete probe.checkTls;
  pruneNodeTelemetry(node);
  emit('change');
}

function setGlancesSource(node: TopologyNode, event: Event): void {
  const sourceId = (event.target as HTMLSelectElement).value;
  if (sourceId.length === 0) {
    if (node.telemetry?.glances !== undefined) {
      delete node.telemetry.glances;
      pruneNodeTelemetry(node);
    }
  } else {
    const telemetry = ensureNodeTelemetry(node);
    telemetry.glances = { ...telemetry.glances, sourceId };
  }
  emit('change');
}

function setGlancesContainer(node: TopologyNode, event: Event): void {
  const value = (event.target as HTMLInputElement).value;
  const glances = node.telemetry?.glances;
  if (glances === undefined) return;
  const containerName = value.trim();
  if (containerName.length > 0) glances.containerName = containerName;
  else delete glances.containerName;
  pruneNodeTelemetry(node);
  emit('change');
}

function setPortainerSource(node: TopologyNode, event: Event): void {
  const sourceId = (event.target as HTMLSelectElement).value;
  if (sourceId.length === 0) {
    if (node.telemetry?.portainer !== undefined) {
      delete node.telemetry.portainer;
      pruneNodeTelemetry(node);
    }
  } else {
    const telemetry = ensureNodeTelemetry(node);
    telemetry.portainer = { ...telemetry.portainer, sourceId };
  }
  emit('change');
}

function setPortainerService(node: TopologyNode, event: Event): void {
  const value = (event.target as HTMLInputElement).value;
  const portainer = node.telemetry?.portainer;
  if (portainer === undefined) return;
  portainer.serviceName = value.trim();
  pruneNodeTelemetry(node);
  emit('change');
}

function setCloudflareSource(node: TopologyNode, event: Event): void {
  const sourceId = (event.target as HTMLSelectElement).value;
  if (sourceId.length === 0) {
    if (node.telemetry?.cloudflare !== undefined) {
      delete node.telemetry.cloudflare;
      pruneNodeTelemetry(node);
    }
  } else {
    const telemetry = ensureNodeTelemetry(node);
    telemetry.cloudflare = { ...telemetry.cloudflare, sourceId };
  }
  emit('change');
}

function setCloudflareHostname(node: TopologyNode, event: Event): void {
  const value = (event.target as HTMLInputElement).value.trim();
  const cloudflare = node.telemetry?.cloudflare;
  if (cloudflare === undefined) return;
  if (value.length > 0) cloudflare.hostname = value;
  else delete cloudflare.hostname;
  pruneNodeTelemetry(node);
  emit('change');
}

function setCloudflareLbPool(node: TopologyNode, event: Event): void {
  const value = (event.target as HTMLInputElement).value.trim();
  const cloudflare = node.telemetry?.cloudflare;
  if (cloudflare === undefined) return;
  if (value.length > 0) cloudflare.lbPoolId = value;
  else delete cloudflare.lbPoolId;
  pruneNodeTelemetry(node);
  emit('change');
}

function setZabbixSource(node: TopologyNode, event: Event): void {
  const sourceId = (event.target as HTMLSelectElement).value;
  if (sourceId.length === 0) {
    if (node.telemetry?.zabbix !== undefined) {
      delete node.telemetry.zabbix;
      pruneNodeTelemetry(node);
    }
  } else {
    const previous = node.telemetry?.zabbix;
    const telemetry = ensureNodeTelemetry(node);
    telemetry.zabbix = {
      sourceId,
      hostId: previous?.sourceId === sourceId ? previous.hostId : '',
      ...(previous?.itemMap !== undefined ? { itemMap: previous.itemMap } : {}),
    };
  }
  emit('change');
}

function setZabbixHostId(node: TopologyNode, event: Event): void {
  const zabbix = node.telemetry?.zabbix;
  if (zabbix === undefined) return;
  zabbix.hostId = (event.target as HTMLSelectElement | HTMLInputElement).value.trim();
  pruneNodeTelemetry(node);
  emit('change');
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function readError(payload: unknown, fallback: string): string {
  if (isRecord(payload)) {
    if (typeof payload.error === 'string' && payload.error.length > 0) return payload.error;
    if (typeof payload.message === 'string' && payload.message.length > 0) return payload.message;
  }
  return fallback;
}

function parseDiscoveredHost(value: unknown): DiscoveredHost | null {
  if (!isRecord(value)) return null;
  if (typeof value.hostId !== 'string' || typeof value.host !== 'string') return null;
  const name = typeof value.name === 'string' && value.name.length > 0 ? value.name : value.host;
  return { hostId: value.hostId, host: value.host, name, available: value.available === true };
}

async function discoverZabbixHosts(): Promise<void> {
  const sourceId = selectedZabbixSourceId.value;
  if (sourceId.length === 0 || discoveringHosts.value) return;
  discoveringHosts.value = true;
  discoverError.value = null;
  try {
    const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/discover`, {
      headers: { accept: 'application/json' },
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(readError(payload, `DISCOVER FAILED (${response.status})`));
    }
    const rawHosts = isRecord(payload) ? payload.hosts : null;
    if (!Array.isArray(rawHosts)) throw new Error('MALFORMED DISCOVER PAYLOAD');
    discoveredHosts.value = rawHosts
      .map(parseDiscoveredHost)
      .filter((host): host is DiscoveredHost => host !== null);
  } catch (error) {
    discoverError.value = describeError(error, tr('DISCOVER FAILED', 'DESCUBRIMIENTO FALLIDO'));
    discoveredHosts.value = [];
  } finally {
    discoveringHosts.value = false;
  }
}

function nodeLabel(id: string): string {
  return findNode(id)?.label ?? id;
}

function isSelected(kind: SelectionKind, id: string): boolean {
  return selectedItems.value.some((item) => item.kind === kind && item.id === id);
}

function toggleSelectionItem(kind: SelectionKind, id: string): void {
  const index = selectedItems.value.findIndex((item) => item.kind === kind && item.id === id);
  if (index >= 0) {
    selectedItems.value = selectedItems.value.filter((_, i) => i !== index);
  } else {
    selectedItems.value = [...selectedItems.value, { kind, id }];
  }
}

function mergeSelections(base: Selection[], extra: Selection[]): Selection[] {
  const seen = new Set(base.map((item) => `${item.kind}:${item.id}`));
  const merged = [...base];
  for (const item of extra) {
    const key = `${item.kind}:${item.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

function selectionLabel(item: Selection): string {
  if (item.kind === 'node') return findNode(item.id)?.label ?? item.id;
  if (item.kind === 'group') return findGroup(item.id)?.label ?? item.id;
  const edge = props.state.topology.edges.find((e) => e.id === item.id);
  return edge ? `${nodeLabel(edge.from)} -> ${nodeLabel(edge.to)}` : item.id;
}

function groupAt(x: number, y: number): TopologyGroup | undefined {
  return props.state.topology.groups.find(
    (group) =>
      x >= group.bounds[0] &&
      x <= group.bounds[0] + group.bounds[2] &&
      y >= group.bounds[1] &&
      y <= group.bounds[1] + group.bounds[3],
  );
}

function uniqueId(prefix: string, existing: Set<string>): string {
  let index = 1;
  while (existing.has(`${prefix}-${index}`)) index += 1;
  return `${prefix}-${index}`;
}

function computeContentBounds(): { minX: number; maxX: number; minY: number; maxY: number } | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const group of props.state.topology.groups) {
    xs.push(group.bounds[0], group.bounds[0] + group.bounds[2]);
    ys.push(group.bounds[1], group.bounds[1] + group.bounds[3]);
  }
  for (const node of props.state.topology.nodes) {
    xs.push(node.position[0] - NODE_W / 2, node.position[0] + NODE_W / 2);
    ys.push(node.position[1] - NODE_H / 2, node.position[1] + NODE_H / 2);
  }
  if (xs.length === 0 || ys.length === 0) return null;
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

function fitView(): void {
  const bounds = computeContentBounds();
  if (bounds === null) {
    center.value = { x: 0, y: 0 };
    zoom.value = 36;
    return;
  }
  const padding = 3;
  const contentW = Math.max(4, bounds.maxX - bounds.minX) + padding * 2;
  const contentH = Math.max(4, bounds.maxY - bounds.minY) + padding * 2;
  center.value = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  zoom.value = clamp(Math.min(width.value / contentW, height.value / contentH), MIN_ZOOM, MAX_ZOOM);
}

function toWorld(event: { clientX: number; clientY: number }): { x: number; y: number } {
  const rect = canvasRef.value?.getBoundingClientRect();
  if (!rect) return { x: center.value.x, y: center.value.y };
  return {
    x: center.value.x + (event.clientX - rect.left - rect.width / 2) / zoom.value,
    y: center.value.y + (event.clientY - rect.top - rect.height / 2) / zoom.value,
  };
}

function zoomBy(factor: number): void {
  zoom.value = clamp(zoom.value * factor, MIN_ZOOM, MAX_ZOOM);
}

function onWheel(event: WheelEvent): void {
  const before = toWorld(event);
  const factor = event.deltaY > 0 ? 1 / 1.12 : 1.12;
  const nextZoom = clamp(zoom.value * factor, MIN_ZOOM, MAX_ZOOM);
  if (nextZoom === zoom.value) return;
  zoom.value = nextZoom;
  const rect = canvasRef.value?.getBoundingClientRect();
  if (!rect) return;
  center.value = {
    x: before.x - (event.clientX - rect.left - rect.width / 2) / nextZoom,
    y: before.y - (event.clientY - rect.top - rect.height / 2) / nextZoom,
  };
}

function beginDrag(event: PointerEvent, next: DragState): void {
  drag = next;
  window.addEventListener('pointermove', handlePointerMove);
  window.addEventListener('pointerup', handlePointerUp);
  window.addEventListener('pointercancel', handlePointerUp);
  event.preventDefault();
}

function endDragListeners(): void {
  window.removeEventListener('pointermove', handlePointerMove);
  window.removeEventListener('pointerup', handlePointerUp);
  window.removeEventListener('pointercancel', handlePointerUp);
}

function handlePointerMove(event: PointerEvent): void {
  if (drag === null) return;
  const dx = (event.clientX - drag.startClientX) / zoom.value;
  const dy = (event.clientY - drag.startClientY) / zoom.value;

  if (drag.mode === 'pan') {
    center.value = { x: drag.originX - dx, y: drag.originY - dy };
    return;
  }

  if (drag.mode === 'marquee') {
    const world = toWorld(event);
    marquee.value = { x1: drag.originX, y1: drag.originY, x2: world.x, y2: world.y };

    const minX = Math.min(drag.originX, world.x);
    const maxX = Math.max(drag.originX, world.x);
    const minY = Math.min(drag.originY, world.y);
    const maxY = Math.max(drag.originY, world.y);

    const hits: Selection[] = [];
    for (const node of props.state.topology.nodes) {
      const nx1 = node.position[0] - NODE_W / 2;
      const nx2 = node.position[0] + NODE_W / 2;
      const ny1 = node.position[1] - NODE_H / 2;
      const ny2 = node.position[1] + NODE_H / 2;
      if (nx2 >= minX && nx1 <= maxX && ny2 >= minY && ny1 <= maxY) {
        hits.push({ kind: 'node', id: node.id });
      }
    }
    for (const group of props.state.topology.groups) {
      const gx1 = group.bounds[0];
      const gy1 = group.bounds[1];
      const gx2 = gx1 + group.bounds[2];
      const gy2 = gy1 + group.bounds[3];
      // Select group in marquee when the marquee encloses it (prevents accidentally grabbing enclosing background zones)
      if (gx1 >= minX && gx2 <= maxX && gy1 >= minY && gy2 <= maxY) {
        hits.push({ kind: 'group', id: group.id });
      }
    }

    selectedItems.value = drag.additive ? mergeSelections(drag.baseSelection ?? [], hits) : hits;
    return;
  }

  if (drag.mode === 'multi') {
    const sdx = snap(dx);
    const sdy = snap(dy);
    for (const entry of drag.multiGroups ?? []) {
      entry.group.bounds[0] = snap(entry.x + sdx);
      entry.group.bounds[1] = snap(entry.y + sdy);
    }
    for (const entry of drag.multiNodes ?? []) {
      entry.node.position = [snap(entry.x + sdx), snap(entry.y + sdy)];
    }
    emit('change');
    return;
  }

  if (drag.mode === 'node') {
    const node = drag.nodeId === undefined ? undefined : findNode(drag.nodeId);
    if (node === undefined) return;
    node.position = [snap(drag.originX + dx), snap(drag.originY + dy)];
    emit('change');
    return;
  }

  const group = findGroup(drag.groupId);
  if (group === undefined) return;

  if (drag.mode === 'group') {
    const nextX = snap(drag.originX + dx);
    const nextY = snap(drag.originY + dy);
    group.bounds[0] = nextX;
    group.bounds[1] = nextY;
    for (const child of drag.children ?? []) {
      child.node.position = [
        snap(child.x + (nextX - drag.originX)),
        snap(child.y + (nextY - drag.originY)),
      ];
    }
  } else {
    group.bounds[2] = Math.max(2, snap(drag.originX + dx));
    group.bounds[3] = Math.max(2, snap(drag.originY + dy));
  }
  emit('change');
}

function handlePointerUp(): void {
  if (drag !== null && drag.mode === 'node') {
    const node = drag.nodeId === undefined ? undefined : findNode(drag.nodeId);
    if (node !== undefined) {
      const container = groupAt(node.position[0], node.position[1]);
      if (container !== undefined) node.groupId = container.id;
      emit('change');
    }
  }
  if (drag !== null && drag.mode === 'marquee') {
    marquee.value = null;
  }
  drag = null;
  endDragListeners();
}

function startMultiDrag(event: PointerEvent): void {
  const selectedGroupIds = new Set(selectedGroups.value.map((g) => g.id));
  const nodeMap = new Map<string, TopologyNode>();
  for (const node of selectedNodes.value) nodeMap.set(node.id, node);
  for (const node of props.state.topology.nodes) {
    if (selectedGroupIds.has(node.groupId)) nodeMap.set(node.id, node);
  }
  beginDrag(event, {
    mode: 'multi',
    startClientX: event.clientX,
    startClientY: event.clientY,
    originX: 0,
    originY: 0,
    multiGroups: selectedGroups.value.map((group) => ({
      group,
      x: group.bounds[0],
      y: group.bounds[1],
    })),
    multiNodes: Array.from(nodeMap.values()).map((node) => ({
      node,
      x: node.position[0],
      y: node.position[1],
    })),
  });
}

function onCanvasPointerDown(event: PointerEvent): void {
  connectSource.value = null;

  // Middle click, right click, Alt+drag, or explicit PAN mode pans the canvas.
  if (event.button === 1 || event.button === 2 || event.altKey || canvasMode.value === 'pan') {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      selectedItems.value = [];
    }
    beginDrag(event, {
      mode: 'pan',
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: center.value.x,
      originY: center.value.y,
    });
    return;
  }

  if (event.button !== 0) return;

  const additive = event.ctrlKey || event.metaKey || event.shiftKey;
  const baseSelection = additive ? [...selectedItems.value] : [];
  if (!additive) {
    selectedItems.value = [];
  }
  const world = toWorld(event);
  marquee.value = { x1: world.x, y1: world.y, x2: world.x, y2: world.y };
  beginDrag(event, {
    mode: 'marquee',
    startClientX: event.clientX,
    startClientY: event.clientY,
    originX: world.x,
    originY: world.y,
    additive,
    baseSelection,
  });
}

function startNodeDrag(node: TopologyNode, event: PointerEvent): void {
  if (event.button !== 0) return;
  if (connecting.value) {
    handleConnectClick(node.id);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.shiftKey) {
    toggleSelectionItem('node', node.id);
    event.preventDefault();
    return;
  }
  if (isSelected('node', node.id) && isMultiSelected.value) {
    startMultiDrag(event);
    return;
  }
  selected.value = { kind: 'node', id: node.id };
  beginDrag(event, {
    mode: 'node',
    startClientX: event.clientX,
    startClientY: event.clientY,
    originX: node.position[0],
    originY: node.position[1],
    nodeId: node.id,
  });
}

function startGroupDrag(group: TopologyGroup, event: PointerEvent): void {
  if (event.button !== 0) return;
  if (event.ctrlKey || event.metaKey || event.shiftKey) {
    toggleSelectionItem('group', group.id);
    event.preventDefault();
    return;
  }
  if (isSelected('group', group.id) && isMultiSelected.value) {
    startMultiDrag(event);
    return;
  }
  selected.value = { kind: 'group', id: group.id };
  const children = props.state.topology.nodes
    .filter((node) => node.groupId === group.id)
    .map((node) => ({ node, x: node.position[0], y: node.position[1] }));
  beginDrag(event, {
    mode: 'group',
    startClientX: event.clientX,
    startClientY: event.clientY,
    originX: group.bounds[0],
    originY: group.bounds[1],
    groupId: group.id,
    children,
  });
}

function startGroupResize(group: TopologyGroup, event: PointerEvent): void {
  if (event.button !== 0) return;
  selected.value = { kind: 'group', id: group.id };
  beginDrag(event, {
    mode: 'resize',
    startClientX: event.clientX,
    startClientY: event.clientY,
    originX: group.bounds[2],
    originY: group.bounds[3],
    groupId: group.id,
  });
}

function selectEdge(id: string, event?: PointerEvent): void {
  connectSource.value = null;
  if (event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
    toggleSelectionItem('edge', id);
    return;
  }
  selected.value = { kind: 'edge', id };
}

function selectNode(id: string): void {
  selected.value = { kind: 'node', id };
}

function selectGroup(id: string): void {
  selected.value = { kind: 'group', id };
}

function handleConnectClick(nodeId: string): void {
  selected.value = { kind: 'node', id: nodeId };
  if (connectSource.value === null) {
    connectSource.value = nodeId;
    return;
  }
  if (connectSource.value === nodeId) {
    connectSource.value = null;
    return;
  }
  const from = connectSource.value;
  const duplicate = props.state.topology.edges.some(
    (edge) =>
      (edge.from === from && edge.to === nodeId) || (edge.from === nodeId && edge.to === from),
  );
  if (!duplicate) {
    const edgeId = uniqueId('edge', new Set(props.state.topology.edges.map((edge) => edge.id)));
    props.state.topology.edges.push({ id: edgeId, from, to: nodeId });
    selected.value = { kind: 'edge', id: edgeId };
    emit('change');
  }
  connectSource.value = null;
}

function toggleConnect(): void {
  connecting.value = !connecting.value;
  connectSource.value = null;
}

function addNode(): void {
  const id = uniqueId('node', new Set(props.state.topology.nodes.map((node) => node.id)));
  const position: [number, number] = [snap(center.value.x), snap(center.value.y)];
  const container = groupAt(position[0], position[1]);
  const inheritedColor =
    container && container.color && container.color.toUpperCase() !== DEFAULT_GROUP_COLOR
      ? container.color.toUpperCase()
      : undefined;
  props.state.topology.nodes.push({
    id,
    label: id.toUpperCase(),
    type: 'server',
    groupId: container?.id ?? '',
    position,
    color: inheritedColor,
    categoryIds: container?.categoryIds ? [...container.categoryIds] : [],
    projectIds: [],
    docsMarkdown: '',
  });
  selected.value = { kind: 'node', id };
  emit('change');
}

function addGroup(): void {
  const id = uniqueId('group', new Set(props.state.topology.groups.map((group) => group.id)));
  props.state.topology.groups.push({
    id,
    label: id.toUpperCase(),
    color: DEFAULT_GROUP_COLOR,
    bounds: [0, 0, 5, 4],
    categoryIds: [],
    description: '',
  });
  selected.value = { kind: 'group', id };
  emit('change');
}

function deleteNode(id: string): void {
  props.state.topology.nodes = props.state.topology.nodes.filter((node) => node.id !== id);
  props.state.topology.edges = props.state.topology.edges.filter(
    (edge) => edge.from !== id && edge.to !== id,
  );
  selected.value = null;
  emit('change');
}

function deleteGroup(id: string): void {
  props.state.topology.groups = props.state.topology.groups.filter((group) => group.id !== id);
  for (const node of props.state.topology.nodes) {
    if (node.groupId === id) node.groupId = '';
  }
  selected.value = null;
  emit('change');
}

function deleteEdge(id: string): void {
  props.state.topology.edges = props.state.topology.edges.filter((edge) => edge.id !== id);
  selected.value = null;
  emit('change');
}

function deleteSelectedItems(): void {
  if (selectedItems.value.length === 0) return;
  const nodeIds = new Set(selectedItems.value.filter((i) => i.kind === 'node').map((i) => i.id));
  const groupIds = new Set(selectedItems.value.filter((i) => i.kind === 'group').map((i) => i.id));
  const edgeIds = new Set(selectedItems.value.filter((i) => i.kind === 'edge').map((i) => i.id));

  if (nodeIds.size > 0) {
    props.state.topology.nodes = props.state.topology.nodes.filter((n) => !nodeIds.has(n.id));
  }
  if (groupIds.size > 0) {
    props.state.topology.groups = props.state.topology.groups.filter((g) => !groupIds.has(g.id));
    for (const node of props.state.topology.nodes) {
      if (groupIds.has(node.groupId)) node.groupId = '';
    }
  }
  props.state.topology.edges = props.state.topology.edges.filter(
    (e) => !edgeIds.has(e.id) && !nodeIds.has(e.from) && !nodeIds.has(e.to),
  );
  selectedItems.value = [];
  emit('change');
}

function setBulkNodeColor(color: string): void {
  const upper = color.toUpperCase();
  for (const node of selectedNodes.value) {
    node.color = upper;
  }
  emit('change');
}

function onBulkNodeColorInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  setBulkNodeColor(input.value);
}

function resetBulkNodeColor(): void {
  for (const node of selectedNodes.value) {
    node.color = undefined;
  }
  emit('change');
}

interface ClipboardPayload {
  nodes: TopologyNode[];
  groups: TopologyGroup[];
  edges: TopologyEdge[];
  pasteCount: number;
}

const clipboard = ref<ClipboardPayload | null>(null);
const canCopy = computed(() => selectedNodes.value.length > 0 || selectedGroups.value.length > 0);
const canPaste = computed(
  () =>
    clipboard.value !== null &&
    (clipboard.value.nodes.length > 0 || clipboard.value.groups.length > 0),
);

function cloneTelemetry(node: TopologyNode): NodeTelemetryBinding | undefined {
  const telemetry = node.telemetry;
  if (telemetry === undefined) return undefined;
  const copy: NodeTelemetryBinding = {};
  if (telemetry.probe !== undefined) copy.probe = { ...telemetry.probe };
  if (telemetry.glances !== undefined) copy.glances = { ...telemetry.glances };
  if (telemetry.portainer !== undefined) copy.portainer = { ...telemetry.portainer };
  if (telemetry.cloudflare !== undefined) copy.cloudflare = { ...telemetry.cloudflare };
  if (telemetry.zabbix !== undefined) {
    copy.zabbix = {
      ...telemetry.zabbix,
      itemMap: telemetry.zabbix.itemMap ? { ...telemetry.zabbix.itemMap } : undefined,
    };
  }
  return Object.keys(copy).length > 0 ? copy : undefined;
}

function cloneNode(node: TopologyNode): TopologyNode {
  return {
    ...node,
    position: [node.position[0], node.position[1]],
    categoryIds: node.categoryIds ? [...node.categoryIds] : [],
    projectIds: node.projectIds ? [...node.projectIds] : [],
    links: node.links ? node.links.map((link) => ({ ...link })) : undefined,
    telemetry: cloneTelemetry(node),
  };
}

function cloneGroup(group: TopologyGroup): TopologyGroup {
  return {
    ...group,
    bounds: [group.bounds[0], group.bounds[1], group.bounds[2], group.bounds[3]],
    categoryIds: group.categoryIds ? [...group.categoryIds] : [],
  };
}

function copySelectedItems(): void {
  if (!canCopy.value) return;
  const groupIds = new Set(selectedGroups.value.map((g) => g.id));
  const nodeMap = new Map<string, TopologyNode>();
  for (const node of selectedNodes.value) nodeMap.set(node.id, node);
  // Also include child nodes of any selected groups
  for (const node of props.state.topology.nodes) {
    if (groupIds.has(node.groupId)) nodeMap.set(node.id, node);
  }
  const nodeIds = new Set(nodeMap.keys());
  const internalEdges = props.state.topology.edges
    .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .map((edge) => Object.assign({}, edge));

  clipboard.value = {
    nodes: Array.from(nodeMap.values()).map(cloneNode),
    groups: selectedGroups.value.map(cloneGroup),
    edges: internalEdges,
    pasteCount: 0,
  };
}

function pasteClipboardItems(): void {
  const data = clipboard.value;
  if (data === null || (data.nodes.length === 0 && data.groups.length === 0)) return;
  data.pasteCount += 1;
  const offset = snap(data.pasteCount * 1.5);

  const existingGroupIds = new Set(props.state.topology.groups.map((g) => g.id));
  const existingNodeIds = new Set(props.state.topology.nodes.map((n) => n.id));
  const existingEdgeIds = new Set(props.state.topology.edges.map((e) => e.id));

  const groupIdMap = new Map<string, string>();
  const nodeIdMap = new Map<string, string>();
  const nextSelection: Selection[] = [];

  for (const group of data.groups) {
    const newId = uniqueId(group.id.replace(/-\d+$/, '') || 'group', existingGroupIds);
    existingGroupIds.add(newId);
    groupIdMap.set(group.id, newId);
    const copy = cloneGroup(group);
    copy.id = newId;
    copy.label = `${group.label} COPY`;
    copy.bounds = [
      snap(group.bounds[0] + offset),
      snap(group.bounds[1] + offset),
      group.bounds[2],
      group.bounds[3],
    ];
    props.state.topology.groups.push(copy);
    nextSelection.push({ kind: 'group', id: newId });
  }

  for (const node of data.nodes) {
    const newId = uniqueId(node.id.replace(/-\d+$/, '') || 'node', existingNodeIds);
    existingNodeIds.add(newId);
    nodeIdMap.set(node.id, newId);
    const copy = cloneNode(node);
    copy.id = newId;
    copy.position = [snap(node.position[0] + offset), snap(node.position[1] + offset)];
    copy.groupId = groupIdMap.get(node.groupId) ?? node.groupId;
    props.state.topology.nodes.push(copy);
    nextSelection.push({ kind: 'node', id: newId });
  }

  for (const edge of data.edges) {
    const from = nodeIdMap.get(edge.from);
    const to = nodeIdMap.get(edge.to);
    if (!from || !to) continue;
    const newId = uniqueId('edge', existingEdgeIds);
    existingEdgeIds.add(newId);
    props.state.topology.edges.push({ id: newId, from, to });
  }

  selectedItems.value = nextSelection;
  emit('change');
}

function setBulkGroupColor(color: string): void {
  const upper = color.toUpperCase();
  const groupIds = new Set<string>();
  for (const group of selectedGroups.value) {
    group.color = upper;
    groupIds.add(group.id);
  }
  for (const node of props.state.topology.nodes) {
    if (groupIds.has(node.groupId)) node.color = upper;
  }
  emit('change');
}

function onBulkGroupColorInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  setBulkGroupColor(input.value);
}

function resetBulkGroupColor(): void {
  const groupIds = new Set<string>();
  for (const group of selectedGroups.value) {
    group.color = DEFAULT_GROUP_COLOR;
    groupIds.add(group.id);
  }
  for (const node of props.state.topology.nodes) {
    if (groupIds.has(node.groupId)) node.color = undefined;
  }
  emit('change');
}

function handleCanvasKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && canCopy.value) {
    event.preventDefault();
    copySelectedItems();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v' && canPaste.value) {
    event.preventDefault();
    pasteClipboardItems();
    return;
  }
  if (event.key === 'Escape') {
    selectedItems.value = [];
    connecting.value = false;
    connectSource.value = null;
    return;
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && selectedItems.value.length > 0) {
    event.preventDefault();
    deleteSelectedItems();
  }
}

function toggleId(list: string[] | undefined, id: string): string[] {
  const next = [...(list ?? [])];
  const index = next.indexOf(id);
  if (index >= 0) next.splice(index, 1);
  else next.push(id);
  return next;
}

function hasId(list: string[] | undefined, id: string): boolean {
  return list?.includes(id) ?? false;
}

function toggleNodeCategory(node: TopologyNode, categoryId: string): void {
  node.categoryIds = toggleId(node.categoryIds, categoryId);
  emit('change');
}

function toggleNodeProject(node: TopologyNode, projectId: string): void {
  node.projectIds = toggleId(node.projectIds, projectId);
  emit('change');
}

function toggleGroupCategory(group: TopologyGroup, categoryId: string): void {
  const adding = !hasId(group.categoryIds, categoryId);
  group.categoryIds = toggleId(group.categoryIds, categoryId);
  // Propagate category change to all child nodes in this group (nodes can still be overridden individually)
  for (const node of props.state.topology.nodes) {
    if (node.groupId !== group.id) continue;
    const current = node.categoryIds ?? [];
    if (adding) {
      if (!current.includes(categoryId)) node.categoryIds = [...current, categoryId];
    } else if (current.includes(categoryId)) {
      node.categoryIds = current.filter((id) => id !== categoryId);
    }
  }
  emit('change');
}

function groupColorValue(group: TopologyGroup): string {
  return (group.color || DEFAULT_GROUP_COLOR).toUpperCase();
}

function setGroupColor(group: TopologyGroup, color: string): void {
  const upper = color.toUpperCase();
  group.color = upper;
  // Propagate group color to all child nodes in this group (nodes can still be overridden individually)
  for (const node of props.state.topology.nodes) {
    if (node.groupId === group.id) {
      node.color = upper;
    }
  }
  emit('change');
}

function onGroupColorInput(group: TopologyGroup, event: Event): void {
  const input = event.target as HTMLInputElement;
  setGroupColor(group, input.value);
}

function resetGroupColor(group: TopologyGroup): void {
  group.color = DEFAULT_GROUP_COLOR;
  for (const node of props.state.topology.nodes) {
    if (node.groupId === group.id) {
      node.color = undefined;
    }
  }
  emit('change');
}

function nodeColorValue(node: TopologyNode): string {
  return (node.color ?? DEFAULT_NODE_COLOR).toUpperCase();
}

function setNodeColor(node: TopologyNode, color: string): void {
  node.color = color.toUpperCase();
  emit('change');
}

function onNodeColorInput(node: TopologyNode, event: Event): void {
  const input = event.target as HTMLInputElement;
  setNodeColor(node, input.value);
}

function resetNodeColor(node: TopologyNode): void {
  node.color = undefined;
  emit('change');
}

function nodeLinks(node: TopologyNode): ExternalLink[] {
  if (node.links === undefined) node.links = [];
  return node.links;
}

function addNodeLink(node: TopologyNode): void {
  nodeLinks(node).push({ label: '', url: '' });
  emit('change');
}

function removeNodeLink(node: TopologyNode, index: number): void {
  const links = nodeLinks(node);
  links.splice(index, 1);
  if (links.length === 0) node.links = undefined;
  emit('change');
}

function linkHref(url: string): string {
  const value = url.trim();
  if (/^(https?:\/\/|mailto:|\/)/i.test(value)) return value;
  return '#';
}

function isLinkOpenable(url: string): boolean {
  return linkHref(url) !== '#';
}

function emitChange(): void {
  emit('change');
}

const nodeById = computed(() => {
  const map = new Map<string, TopologyNode>();
  for (const node of props.state.topology.nodes) map.set(node.id, node);
  return map;
});

const edgeLayerById = computed(() => {
  const map = new Map<string, EdgeLayer>();
  const nodes = nodeById.value;
  for (const edge of props.state.topology.edges) {
    map.set(edge.id, classifyEdgeLayer(nodes.get(edge.from), nodes.get(edge.to)));
  }
  return map;
});

const edgeLayerCounts = computed<Record<EdgeLayer, number>>(() => {
  const counts: Record<EdgeLayer, number> = { traffic: 0, database: 0, storage: 0 };
  for (const layer of edgeLayerById.value.values()) counts[layer] += 1;
  return counts;
});

const visibleEdges = computed<TopologyEdge[]>(() => {
  const allowed = new Set(visibleEdgeLayers.value);
  return props.state.topology.edges.filter((edge) =>
    allowed.has(edgeLayerById.value.get(edge.id) ?? 'traffic'),
  );
});

/** Shared PCB-style bus trunk X coordinate for fan-out and fan-in edge bundles. */
const busTrunks = computed(() => {
  const trunks = new Map<string, number>();
  const nodes = nodeById.value;

  const fanOut = new Map<string, Array<{ id: string; from: TopologyNode; to: TopologyNode }>>();
  const fanIn = new Map<string, Array<{ id: string; from: TopologyNode; to: TopologyNode }>>();

  for (const edge of visibleEdges.value) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;

    const toGroup = to.groupId || '__ungrouped__';
    const fromGroup = from.groupId || '__ungrouped__';

    const outKey = `${edge.from}=>${toGroup}`;
    const outList = fanOut.get(outKey) ?? [];
    outList.push({ id: edge.id, from, to });
    fanOut.set(outKey, outList);

    const inKey = `${fromGroup}=>${edge.to}`;
    const inList = fanIn.get(inKey) ?? [];
    inList.push({ id: edge.id, from, to });
    fanIn.set(inKey, inList);
  }

  for (const bundle of fanOut.values()) {
    if (bundle.length < 2) continue;
    const from = bundle[0].from;
    const avgDx =
      bundle.reduce((sum, item) => sum + (item.to.position[0] - from.position[0]), 0) /
      bundle.length;
    if (Math.abs(avgDx) < 2) continue;
    const sign = Math.sign(avgDx);
    const nearestEdgeX =
      sign > 0
        ? Math.min(...bundle.map((item) => item.to.position[0] - NODE_W / 2))
        : Math.max(...bundle.map((item) => item.to.position[0] + NODE_W / 2));
    const startEdgeX = from.position[0] + (NODE_W / 2) * sign;
    const trunkX = snap(startEdgeX + (nearestEdgeX - startEdgeX) * 0.62);
    for (const item of bundle) trunks.set(item.id, trunkX);
  }

  for (const bundle of fanIn.values()) {
    if (bundle.length < 2) continue;
    const to = bundle[0].to;
    const avgDx =
      bundle.reduce((sum, item) => sum + (to.position[0] - item.from.position[0]), 0) /
      bundle.length;
    if (Math.abs(avgDx) < 2) continue;
    const sign = Math.sign(avgDx);
    const nearestSourceX =
      sign > 0
        ? Math.max(...bundle.map((item) => item.from.position[0] + NODE_W / 2))
        : Math.min(...bundle.map((item) => item.from.position[0] - NODE_W / 2));
    const endEdgeX = to.position[0] - (NODE_W / 2) * sign;
    const trunkX = snap(nearestSourceX + (endEdgeX - nearestSourceX) * 0.52);
    for (const item of bundle) {
      if (!trunks.has(item.id)) trunks.set(item.id, trunkX);
    }
  }

  return trunks;
});

const focusedNodeId = computed<string | null>(
  () => hoveredNodeId.value ?? selectedNode.value?.id ?? null,
);

const highlightedEdgeIds = computed<Set<string>>(() => {
  const set = new Set<string>();
  for (const edge of selectedEdges.value) set.add(edge.id);

  if (hoveredEdgeId.value !== null) {
    set.add(hoveredEdgeId.value);
    const hoveredTrunk = busTrunks.value.get(hoveredEdgeId.value);
    if (hoveredTrunk !== undefined) {
      const hoveredEdge = visibleEdges.value.find((e) => e.id === hoveredEdgeId.value);
      for (const edge of visibleEdges.value) {
        if (
          busTrunks.value.get(edge.id) === hoveredTrunk &&
          hoveredEdge &&
          (edge.from === hoveredEdge.from || edge.to === hoveredEdge.to)
        ) {
          set.add(edge.id);
        }
      }
    }
  }

  if (focusedNodeId.value !== null) {
    for (const edge of visibleEdges.value) {
      if (edge.from === focusedNodeId.value || edge.to === focusedNodeId.value) {
        set.add(edge.id);
      }
    }
  }

  return set;
});

const hasFocus = computed(
  () =>
    focusedNodeId.value !== null || hoveredEdgeId.value !== null || selectedEdges.value.length > 0,
);

const focusedNeighborNodeIds = computed<Set<string> | null>(() => {
  if (!hasFocus.value) return null;
  const set = new Set<string>();
  if (focusedNodeId.value !== null) set.add(focusedNodeId.value);
  for (const edge of visibleEdges.value) {
    if (highlightedEdgeIds.value.has(edge.id)) {
      set.add(edge.from);
      set.add(edge.to);
    }
  }
  return set;
});

function toggleEdgeLayer(layer: EdgeLayer): void {
  if (visibleEdgeLayers.value.includes(layer)) {
    visibleEdgeLayers.value = visibleEdgeLayers.value.filter((item) => item !== layer);
  } else {
    visibleEdgeLayers.value = [...visibleEdgeLayers.value, layer];
  }
}

function isEdgeHighlighted(edgeId: string): boolean {
  return highlightedEdgeIds.value.has(edgeId);
}

function edgeOpacity(edgeId: string): number {
  if (isEdgeHighlighted(edgeId)) return 1;
  if (hasFocus.value) return 0.12;
  const layer = edgeLayerById.value.get(edgeId) ?? 'traffic';
  if (layer === 'storage') return 0.3;
  if (layer === 'database') return 0.48;
  return 0.68;
}

function edgeStrokeWidth(edgeId: string): number {
  if (isEdgeHighlighted(edgeId)) return 2.2;
  if (hasFocus.value) return 1.1;
  const layer = edgeLayerById.value.get(edgeId) ?? 'traffic';
  return layer === 'storage' ? 1.25 : 1.5;
}

function isNodeDimmed(nodeId: string): boolean {
  if (isMultiSelected.value) return false;
  const neighbors = focusedNeighborNodeIds.value;
  return neighbors !== null && !neighbors.has(nodeId);
}

function edgePolyline(edge: TopologyEdge): string {
  const from = findNode(edge.from);
  const to = findNode(edge.to);
  if (from === undefined || to === undefined) return '';

  const x1 = from.position[0];
  const y1 = from.position[1];
  const x2 = to.position[0];
  const y2 = to.position[1];
  const trunkX = busTrunks.value.get(edge.id);
  const horizontal = trunkX !== undefined || Math.abs(x2 - x1) >= Math.abs(y2 - y1);
  const points: Array<[number, number]> = [];

  if (trunkX !== undefined) {
    points.push([x1, y1], [trunkX, y1], [trunkX, y2], [x2, y2]);
  } else if (horizontal) {
    const mid = snap((x1 + x2) / 2);
    points.push([x1, y1], [mid, y1], [mid, y2], [x2, y2]);
  } else {
    const mid = snap((y1 + y2) / 2);
    points.push([x1, y1], [x1, mid], [x2, mid], [x2, y2]);
  }

  const last = points[points.length - 2];
  const end = points[points.length - 1];
  const length = Math.hypot(end[0] - last[0], end[1] - last[1]);
  const trim = horizontal ? 1.35 : 0.95;
  if (length > trim) {
    points[points.length - 1] = [
      end[0] - ((end[0] - last[0]) / length) * trim,
      end[1] - ((end[1] - last[1]) / length) * trim,
    ];
  }

  return points.map(([x, y]) => `${round2(x)},${round2(y)}`).join(' ');
}

watch(
  () => props.initialNodeId,
  (id) => {
    if (id !== null && id !== undefined && findNode(id) !== undefined) {
      selected.value = { kind: 'node', id };
    }
  },
  { immediate: true },
);

watch(selected, () => {
  docsMode.value = 'edit';
  telemetryExpanded.value = false;
});

watch(selectedZabbixSourceId, () => {
  discoveredHosts.value = [];
  discoverError.value = null;
});

onMounted(() => {
  window.addEventListener('keydown', handleCanvasKeydown);
  void loadAvailableSources();
  const element = containerRef.value;
  if (element !== null) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 1 && rect.height > 1) {
      width.value = rect.width;
      height.value = rect.height;
      fitView();
      fitted = true;
    }
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      width.value = Math.max(1, entry.contentRect.width);
      height.value = Math.max(1, entry.contentRect.height);
      if (!fitted) {
        fitView();
        fitted = true;
      }
    });
    resizeObserver.observe(element);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleCanvasKeydown);
  resizeObserver?.disconnect();
  resizeObserver = null;
  endDragListeners();
  drag = null;
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col overflow-hidden lg:flex-row">
    <div
      ref="containerRef"
      class="relative min-h-[40dvh] flex-1 overflow-hidden bg-[var(--bg-canvas)] lg:min-h-0"
    >
      <svg
        ref="canvasRef"
        class="block h-full w-full touch-none select-none"
        :viewBox="viewBox"
        preserveAspectRatio="xMidYMid meet"
        role="application"
        :aria-label="tr('2D topology CAD canvas', 'Lienzo CAD de topología 2D')"
        @pointerdown="onCanvasPointerDown"
        @contextmenu.prevent
        @wheel.prevent="onWheel"
      >
        <defs>
          <marker
            id="cms-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="0.7"
            markerHeight="0.7"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0,0 L10,5 L0,10 z" fill="var(--text-muted)" />
          </marker>
          <marker
            id="cms-arrow-selected"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="0.7"
            markerHeight="0.7"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0,0 L10,5 L0,10 z" fill="var(--accent-select)" />
          </marker>
        </defs>

        <rect
          :x="visible.minX"
          :y="visible.minY"
          :width="visible.maxX - visible.minX"
          :height="visible.maxY - visible.minY"
          fill="var(--bg-canvas)"
        />

        <g shape-rendering="crispEdges" class="pointer-events-none">
          <line
            v-for="(line, index) in gridLines"
            :key="`grid-${index}`"
            :x1="line.x1"
            :y1="line.y1"
            :x2="line.x2"
            :y2="line.y2"
            stroke="var(--border-subtle)"
            :stroke-opacity="line.major ? 0.85 : 0.4"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
        </g>

        <g class="pointer-events-none">
          <text
            v-for="(tick, index) in axisTicks"
            :key="`tick-${index}`"
            :x="tick.x"
            :y="tick.y"
            :text-anchor="tick.anchor"
            :font-size="screenPx(8)"
            fill="var(--text-muted)"
            class="font-mono-tech"
          >
            {{ tick.text }}
          </text>
        </g>

        <g
          v-for="group in state.topology.groups"
          :key="group.id"
          @pointerdown.stop="startGroupDrag(group, $event)"
        >
          <rect
            :x="group.bounds[0]"
            :y="group.bounds[1]"
            :width="group.bounds[2]"
            :height="group.bounds[3]"
            fill="var(--bg-panel)"
            :stroke="
              isSelected('group', group.id)
                ? 'var(--accent-select)'
                : group.color || 'var(--border-strong)'
            "
            stroke-width="1"
            vector-effect="non-scaling-stroke"
            class="cursor-move"
          />
          <rect
            :x="group.bounds[0] + 0.2"
            :y="group.bounds[1] + 0.16"
            width="0.14"
            :height="Math.min(0.44, Math.max(0.2, group.bounds[3] - 0.32))"
            :fill="group.color || 'var(--border-strong)'"
            class="pointer-events-none"
          />
          <text
            :x="group.bounds[0] + 0.46"
            :y="group.bounds[1] + 0.44"
            font-size="0.24"
            :fill="isSelected('group', group.id) ? 'var(--text-primary)' : 'var(--text-secondary)'"
            letter-spacing="0.04"
            class="pointer-events-none font-mono-tech"
          >
            {{ truncate(group.label.toUpperCase(), 26) }}
          </text>
          <g v-if="resolvedCategories(group.categoryIds).length > 0">
            <circle
              v-for="(cat, idx) in resolvedCategories(group.categoryIds).slice(0, 6)"
              :key="`gcat-${group.id}-${cat.id}`"
              :cx="group.bounds[0] + group.bounds[2] - 0.3 - idx * 0.28"
              :cy="group.bounds[1] + 0.34"
              r="0.095"
              :fill="cat.color"
              stroke="var(--bg-panel)"
              stroke-width="0.03"
            >
              <title>{{ cat.name }}</title>
            </circle>
          </g>
        </g>

        <g v-for="edge in visibleEdges" :key="edge.id">
          <polyline
            :points="edgePolyline(edge)"
            fill="none"
            :stroke="isEdgeHighlighted(edge.id) ? 'var(--accent-select)' : 'var(--border-strong)'"
            :stroke-opacity="edgeOpacity(edge.id)"
            :stroke-width="edgeStrokeWidth(edge.id)"
            :stroke-dasharray="edgeLayerById.get(edge.id) === 'storage' ? '5 4' : undefined"
            stroke-linejoin="round"
            vector-effect="non-scaling-stroke"
            :marker-end="
              isEdgeHighlighted(edge.id) ? 'url(#cms-arrow-selected)' : 'url(#cms-arrow)'
            "
            class="pointer-events-none"
          />
          <polyline
            :points="edgePolyline(edge)"
            fill="none"
            stroke="transparent"
            stroke-width="14"
            vector-effect="non-scaling-stroke"
            style="pointer-events: stroke"
            class="cursor-pointer"
            @pointerenter="hoveredEdgeId = edge.id"
            @pointerleave="hoveredEdgeId = hoveredEdgeId === edge.id ? null : hoveredEdgeId"
            @pointerdown.stop="selectEdge(edge.id, $event)"
          />
        </g>

        <g
          v-for="node in state.topology.nodes"
          :key="node.id"
          class="cursor-move"
          :opacity="isNodeDimmed(node.id) ? 0.35 : 1"
          @pointerenter="hoveredNodeId = node.id"
          @pointerleave="hoveredNodeId = hoveredNodeId === node.id ? null : hoveredNodeId"
          @pointerdown.stop="startNodeDrag(node, $event)"
        >
          <rect
            :x="node.position[0] - NODE_W / 2"
            :y="node.position[1] - NODE_H / 2"
            :width="NODE_W"
            :height="NODE_H"
            :fill="isSelected('node', node.id) ? 'var(--bg-panel)' : 'var(--bg-elevated)'"
            :stroke="isSelected('node', node.id) ? 'var(--accent-select)' : 'var(--border-strong)'"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <rect
            v-if="node.color"
            :x="node.position[0] - NODE_W / 2 + screenPx(1.5)"
            :y="node.position[1] - NODE_H / 2 + screenPx(1.5)"
            :width="screenPx(4)"
            :height="NODE_H - screenPx(3)"
            :fill="node.color"
            class="pointer-events-none"
          />
          <line
            :x1="node.position[0] - NODE_W / 2 + 0.12"
            :y1="node.position[1] - NODE_H / 2 + 0.36"
            :x2="node.position[0] - NODE_W / 2 + 0.52"
            :y2="node.position[1] - NODE_H / 2 + 0.36"
            :stroke="isSelected('node', node.id) ? 'var(--accent-select)' : 'var(--text-secondary)'"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <text
            :x="node.position[0] - NODE_W / 2 + 0.62"
            :y="node.position[1] - NODE_H / 2 + 0.42"
            font-size="0.18"
            fill="var(--text-secondary)"
            letter-spacing="0.06"
            class="pointer-events-none font-mono-tech"
          >
            {{ typeBadge(node.type) }}
          </text>
          <g v-if="resolvedCategories(node.categoryIds).length > 0">
            <circle
              v-for="(cat, idx) in resolvedCategories(node.categoryIds).slice(0, 5)"
              :key="`ncat-${node.id}-${cat.id}`"
              :cx="node.position[0] + NODE_W / 2 - 0.22 - idx * 0.2"
              :cy="node.position[1] - NODE_H / 2 + 0.34"
              r="0.072"
              :fill="cat.color"
            >
              <title>{{ cat.name }}</title>
            </circle>
          </g>
          <text
            :x="node.position[0]"
            :y="node.position[1] + 0.08"
            text-anchor="middle"
            :font-size="nodeLabelFontSize(node.label)"
            :fill="isSelected('node', node.id) ? 'var(--accent-select)' : 'var(--text-primary)'"
            class="pointer-events-none font-mono-tech"
          >
            {{ nodeLabelText(node.label) }}
          </text>
          <text
            v-if="node.ip"
            :x="node.position[0]"
            :y="node.position[1] + 0.46"
            text-anchor="middle"
            :font-size="nodeIpFontSize(node.ip)"
            fill="var(--text-muted)"
            class="pointer-events-none font-mono-tech"
          >
            {{ truncate(node.ip, 22) }}
          </text>
        </g>

        <g
          v-for="group in state.topology.groups"
          :key="`resize-${group.id}`"
          class="cursor-nwse-resize"
          @pointerdown.stop="startGroupResize(group, $event)"
        >
          <rect
            :x="group.bounds[0] + group.bounds[2] - handleSize"
            :y="group.bounds[1] + group.bounds[3] - handleSize"
            :width="handleSize"
            :height="handleSize"
            :fill="isSelected('group', group.id) ? 'var(--border-strong)' : 'var(--bg-elevated)'"
            :stroke="
              isSelected('group', group.id) ? 'var(--accent-select)' : 'var(--border-strong)'
            "
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
        </g>

        <rect
          v-if="marqueeRect !== null && (marqueeRect.width > 0.05 || marqueeRect.height > 0.05)"
          :x="marqueeRect.x"
          :y="marqueeRect.y"
          :width="marqueeRect.width"
          :height="marqueeRect.height"
          fill="var(--accent-select)"
          fill-opacity="0.1"
          stroke="var(--accent-select)"
          stroke-width="1"
          stroke-dasharray="4 3"
          vector-effect="non-scaling-stroke"
          class="pointer-events-none"
        />
      </svg>

      <div
        class="absolute left-2 top-2 z-10 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1"
      >
        <div
          class="flex flex-wrap items-center gap-1 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]/95 p-1"
        >
          <button
            type="button"
            class="cms-btn"
            :class="{ 'is-active': canvasMode === 'select' && !connecting }"
            @click="
              canvasMode = 'select';
              connecting = false;
            "
          >
            {{ t.canvas.select }}
          </button>
          <button
            type="button"
            class="cms-btn"
            :class="{ 'is-active': canvasMode === 'pan' && !connecting }"
            @click="
              canvasMode = 'pan';
              connecting = false;
            "
          >
            PAN
          </button>
          <span class="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <button type="button" class="cms-btn" @click="addNode">{{ t.canvas.addNode }}</button>
          <button type="button" class="cms-btn" @click="addGroup">{{ t.canvas.addZone }}</button>
          <button
            type="button"
            class="cms-btn"
            :class="{ 'is-active': connecting }"
            :aria-pressed="connecting"
            @click="toggleConnect"
          >
            {{ t.canvas.connect }}
          </button>
          <button
            v-if="canCopy"
            type="button"
            class="cms-btn"
            :title="tr('Duplicate selected (Cmd/Ctrl+C)', 'Duplicar selección (Cmd/Ctrl+C)')"
            @click="copySelectedItems"
          >
            {{ t.canvas.duplicate }}
          </button>
          <button
            v-if="canPaste"
            type="button"
            class="cms-btn"
            :title="tr('Paste copied items (Cmd/Ctrl+V)', 'Pegar elementos copiados (Cmd/Ctrl+V)')"
            @click="pasteClipboardItems"
          >
            {{ tr('PASTE', 'PEGAR') }}
          </button>
          <button
            v-if="selectedItems.length > 0"
            type="button"
            class="cms-btn !border-[var(--status-down)]/60 !text-[var(--status-down)]"
            @click="deleteSelectedItems"
          >
            {{ t.canvas.deleteSelected }} ({{ selectedItems.length }})
          </button>
          <span class="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <span class="cms-label !mb-0 px-1">{{ t.canvas.layers }}</span>
          <button
            v-for="layer in EDGE_LAYER_BUTTONS"
            :key="layer.id"
            type="button"
            class="cms-btn"
            :class="{ 'is-active': visibleEdgeLayers.includes(layer.id) }"
            :aria-pressed="visibleEdgeLayers.includes(layer.id)"
            :title="tr(`Toggle ${layer.label} links`, `Mostrar u ocultar enlaces ${layer.label}`)"
            @click="toggleEdgeLayer(layer.id)"
          >
            {{ layer.label }}
            <span class="tabular-nums opacity-70">{{ edgeLayerCounts[layer.id] }}</span>
          </button>
          <span class="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <button type="button" class="cms-btn" @click="fitView">{{ t.canvas.fit }}</button>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="cms-btn"
              :aria-label="tr('Zoom out', 'Alejar')"
              @click="zoomBy(1 / 1.15)"
            >
              -
            </button>
            <span
              class="min-w-[52px] text-center font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {{ Math.round(zoom) }} PX/U
            </span>
            <button
              type="button"
              class="cms-btn"
              :aria-label="tr('Zoom in', 'Acercar')"
              @click="zoomBy(1.15)"
            >
              +
            </button>
          </div>
        </div>

        <div
          class="pointer-events-none max-w-full truncate rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 px-2 py-1 font-mono-tech text-[10px] uppercase tracking-[0.08em]"
          :style="{ color: connecting ? 'var(--accent-signal)' : 'var(--text-muted)' }"
        >
          {{ statusPrompt }}
        </div>
      </div>
    </div>

    <aside
      class="w-full max-h-[44dvh] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] lg:max-h-none lg:h-full lg:w-[360px] lg:border-l lg:border-t-0"
      :aria-label="tr('Topology inspector', 'Inspector de topología')"
    >
      <div
        class="sticky top-0 z-10 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5"
      >
        <p
          class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
        >
          {{ inspectorHeading }}
        </p>
        <h2 class="mt-1 truncate text-[13px] font-medium leading-[1.3] text-[var(--text-primary)]">
          {{ inspectorTitle }}
        </h2>
        <p
          class="mt-0.5 truncate font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
        >
          {{ inspectorSubtitle }}
        </p>
      </div>

      <template v-if="isMultiSelected">
        <section
          v-if="selectedNodes.length > 0"
          class="space-y-2 border-b border-[var(--border-subtle)] px-3 py-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="cms-label !mb-0">
              {{ tr('NODE COLOR', 'COLOR DE NODO') }} ({{ selectedNodes.length }})
            </span>
            <button type="button" class="cms-btn !h-6 !px-1.5" @click="resetBulkNodeColor">
              {{ tr('DEFAULT', 'DEFECTO') }}
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-for="color in NODE_COLORS"
              :key="`bulk-node-${color}`"
              type="button"
              class="h-5 w-5 rounded-[2px] border border-[var(--border-strong)] transition-transform duration-[120ms] ease-out hover:scale-105"
              :style="{ backgroundColor: color }"
              :title="color"
              @click="color === DEFAULT_NODE_COLOR ? resetBulkNodeColor() : setBulkNodeColor(color)"
            />
            <label
              class="flex h-5 cursor-pointer items-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-1 font-mono-tech text-[9px] uppercase text-[var(--text-secondary)]"
            >
              {{ tr('CUSTOM', 'PERSONALIZADO') }}
              <input
                type="color"
                class="sr-only"
                :value="selectedNodes[0]?.color ?? DEFAULT_NODE_COLOR"
                @input="onBulkNodeColorInput"
              />
            </label>
          </div>
        </section>

        <section
          v-if="selectedGroups.length > 0"
          class="space-y-2 border-b border-[var(--border-subtle)] px-3 py-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="cms-label !mb-0">
              {{ tr('GROUP BORDER', 'BORDE DE GRUPO') }} ({{ selectedGroups.length }})
            </span>
            <button type="button" class="cms-btn !h-6 !px-1.5" @click="resetBulkGroupColor">
              {{ tr('DEFAULT', 'DEFECTO') }}
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-for="color in GROUP_COLORS"
              :key="`bulk-group-${color}`"
              type="button"
              class="h-5 w-5 rounded-[2px] border border-[var(--border-strong)] transition-transform duration-[120ms] ease-out hover:scale-105"
              :style="{ backgroundColor: color }"
              :title="color"
              @click="
                color === DEFAULT_GROUP_COLOR ? resetBulkGroupColor() : setBulkGroupColor(color)
              "
            />
            <label
              class="flex h-5 cursor-pointer items-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-1 font-mono-tech text-[9px] uppercase text-[var(--text-secondary)]"
            >
              {{ tr('CUSTOM', 'PERSONALIZADO') }}
              <input
                type="color"
                class="sr-only"
                :value="selectedGroups[0]?.color ?? DEFAULT_GROUP_COLOR"
                @input="onBulkGroupColorInput"
              />
            </label>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <span class="cms-label !mb-0">{{
              tr('SELECTED ITEMS', 'ELEMENTOS SELECCIONADOS')
            }}</span>
            <button type="button" class="cms-btn !h-6 !px-1.5" @click="selectedItems = []">
              {{ tr('CLEAR', 'LIMPIAR') }}
            </button>
          </div>
          <ul class="max-h-48 space-y-1 overflow-y-auto">
            <li
              v-for="item in selectedItems"
              :key="`${item.kind}:${item.id}`"
              class="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1"
            >
              <div class="min-w-0 flex items-center gap-1.5">
                <span class="font-mono-tech text-[9px] uppercase text-[var(--text-muted)]">{{
                  item.kind
                }}</span>
                <span class="truncate font-mono-tech text-[11px] text-[var(--text-primary)]">
                  {{ selectionLabel(item) }}
                </span>
              </div>
              <button
                type="button"
                class="shrink-0 font-mono-tech text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                :aria-label="tr('Remove from selection', 'Quitar de la selección')"
                @click="toggleSelectionItem(item.kind, item.id)"
              >
                &times;
              </button>
            </li>
          </ul>
        </section>

        <section class="p-3">
          <button
            type="button"
            class="flex h-8 w-full items-center justify-center rounded-sm border border-[var(--status-down)]/60 bg-[var(--status-down)]/10 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--status-down)] transition-colors duration-[120ms] ease-out hover:border-[var(--status-down)] hover:bg-[var(--status-down)]/15"
            @click="deleteSelectedItems"
          >
            {{ tr('DELETE SELECTED', 'BORRAR SELECCIÓN') }} ({{ selectedItems.length }})
          </button>
        </section>
      </template>

      <template v-else-if="selectedNode !== null">
        <section class="space-y-2.5 border-b border-[var(--border-subtle)] px-3 py-3">
          <div>
            <label class="cms-label" :for="`node-label-${selectedNode.id}`">{{
              t.canvas.label
            }}</label>
            <input
              :id="`node-label-${selectedNode.id}`"
              v-model="selectedNode.label"
              type="text"
              class="cms-input"
              @input="emitChange"
            />
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="cms-label" :for="`node-type-${selectedNode.id}`">{{
                t.canvas.type
              }}</label>
              <select
                :id="`node-type-${selectedNode.id}`"
                v-model="selectedNode.type"
                class="cms-input"
                @change="emitChange"
              >
                <option v-for="type in NODE_TYPES" :key="type.value" :value="type.value">
                  {{ type.label }}
                </option>
              </select>
            </div>
            <div>
              <label class="cms-label" :for="`node-group-${selectedNode.id}`">{{
                t.canvas.zone
              }}</label>
              <select
                :id="`node-group-${selectedNode.id}`"
                v-model="selectedNode.groupId"
                class="cms-input"
                @change="emitChange"
              >
                <option value="">-- {{ t.canvas.none.toUpperCase() }} --</option>
                <option v-for="group in state.topology.groups" :key="group.id" :value="group.id">
                  {{ group.label }}
                </option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="cms-label" :for="`node-ip-${selectedNode.id}`">{{ t.canvas.ip }}</label>
              <input
                :id="`node-ip-${selectedNode.id}`"
                v-model="selectedNode.ip"
                type="text"
                class="cms-input tabular-nums"
                placeholder="10.0.0.1"
                @input="emitChange"
              />
            </div>
            <div>
              <label class="cms-label" :for="`node-hostname-${selectedNode.id}`">{{
                t.canvas.hostname
              }}</label>
              <input
                :id="`node-hostname-${selectedNode.id}`"
                v-model="selectedNode.hostname"
                type="text"
                class="cms-input"
                placeholder="host.internal"
                @input="emitChange"
              />
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="cms-label" :for="`node-x-${selectedNode.id}`">{{
                tr('Position X', 'Posición X')
              }}</label>
              <input
                :id="`node-x-${selectedNode.id}`"
                v-model.number="selectedNode.position[0]"
                type="number"
                step="0.5"
                class="cms-input tabular-nums"
                @input="emitChange"
              />
            </div>
            <div>
              <label class="cms-label" :for="`node-z-${selectedNode.id}`">{{
                tr('Position Z', 'Posición Z')
              }}</label>
              <input
                :id="`node-z-${selectedNode.id}`"
                v-model.number="selectedNode.position[1]"
                type="number"
                step="0.5"
                class="cms-input tabular-nums"
                @input="emitChange"
              />
            </div>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <div class="flex items-center justify-between gap-2">
            <p class="cms-label mb-0">{{ t.canvas.color }}</p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]">
              {{ selectedNode.color ? nodeColorValue(selectedNode) : tr('THEME', 'TEMA') }}
            </span>
          </div>
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button
              v-for="color in NODE_COLORS"
              :key="color"
              type="button"
              class="h-4 w-4 rounded-[2px] border transition-colors duration-[120ms] ease-out"
              :class="
                selectedNode.color?.toUpperCase() === color
                  ? 'border-[var(--accent-select)]'
                  : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
              "
              :style="{ backgroundColor: color }"
              :aria-label="
                color === DEFAULT_NODE_COLOR
                  ? tr(`Use default node color ${color}`, `Usar color de nodo por defecto ${color}`)
                  : tr(`Use node color ${color}`, `Usar color de nodo ${color}`)
              "
              :aria-pressed="selectedNode.color?.toUpperCase() === color"
              @click="setNodeColor(selectedNode, color)"
            />
            <input
              type="color"
              class="cms-color-input"
              :value="nodeColorValue(selectedNode)"
              :aria-label="tr('Custom node color', 'Color de nodo personalizado')"
              @input="onNodeColorInput(selectedNode, $event)"
            />
            <button type="button" class="cms-btn ml-auto" @click="resetNodeColor(selectedNode)">
              {{ tr('DEFAULT', 'DEFECTO') }}
            </button>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <p class="cms-label mb-0">{{ t.canvas.categories }}</p>
          <div v-for="group in categoryGroups" :key="group.dimension" class="mt-2 first:mt-1.5">
            <p
              class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ group.label }}
            </p>
            <div v-if="group.items.length > 0" class="mt-1 flex flex-wrap gap-1">
              <button
                v-for="category in group.items"
                :key="category.id"
                type="button"
                class="cms-chip"
                :class="{ 'is-active': hasId(selectedNode.categoryIds, category.id) }"
                @click="toggleNodeCategory(selectedNode, category.id)"
              >
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :style="{ backgroundColor: category.color }"
                />
                {{ category.name }}
              </button>
            </div>
            <p v-else class="mt-1 font-mono-tech text-[10px] text-[var(--text-muted)]">
              {{ tr('NO CATEGORIES', 'SIN CATEGORÍAS') }}
            </p>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <p class="cms-label mb-0">{{ t.canvas.projects }}</p>
          <div v-if="state.projects.length > 0" class="mt-1.5 flex flex-wrap gap-1">
            <button
              v-for="project in state.projects"
              :key="project.id"
              type="button"
              class="cms-chip"
              :class="{ 'is-active': hasId(selectedNode.projectIds, project.id) }"
              @click="toggleNodeProject(selectedNode, project.id)"
            >
              {{ project.code || project.name }}
            </button>
          </div>
          <p v-else class="mt-1.5 font-mono-tech text-[10px] text-[var(--text-muted)]">
            {{ tr('NO PROJECTS DEFINED', 'SIN PROYECTOS DEFINIDOS') }}
          </p>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <div class="flex items-center justify-between gap-2">
            <p class="cms-label mb-0">{{ t.canvas.links }}</p>
            <button type="button" class="cms-btn" @click="addNodeLink(selectedNode)">
              {{ t.canvas.addLink }}
            </button>
          </div>
          <div v-if="(selectedNode.links?.length ?? 0) > 0" class="mt-1.5 space-y-1.5">
            <div
              v-for="(link, index) in selectedNode.links"
              :key="index"
              class="flex flex-col gap-1 border border-[var(--border-subtle)] p-1.5"
            >
              <input
                v-model="link.label"
                type="text"
                class="cms-input"
                :placeholder="tr('LABEL', 'ETIQUETA')"
                :aria-label="tr(`Link ${index + 1} label`, `Etiqueta del enlace ${index + 1}`)"
                @input="emitChange"
              />
              <div class="flex items-center gap-1.5">
                <div class="min-w-0 flex-1">
                  <input
                    v-model="link.url"
                    type="text"
                    class="cms-input tabular-nums"
                    placeholder="https://..."
                    :aria-label="tr(`Link ${index + 1} URL`, `URL del enlace ${index + 1}`)"
                    @input="emitChange"
                  />
                </div>
                <a
                  :href="linkHref(link.url)"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="cms-btn shrink-0"
                  :class="{ 'pointer-events-none opacity-40': !isLinkOpenable(link.url) }"
                  :aria-disabled="!isLinkOpenable(link.url)"
                >
                  {{ tr('OPEN', 'ABRIR') }}
                </a>
                <button
                  type="button"
                  class="cms-remove"
                  :aria-label="tr(`Remove link ${index + 1}`, `Eliminar enlace ${index + 1}`)"
                  @click="removeNodeLink(selectedNode, index)"
                >
                  &times;
                </button>
              </div>
            </div>
          </div>
          <p
            v-else
            class="mt-1.5 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
          >
            {{ tr('NO OTHER LINKS', 'SIN OTROS ENLACES') }}
          </p>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <button
            type="button"
            class="flex w-full items-center justify-between gap-2"
            :aria-expanded="telemetryExpanded"
            aria-controls="node-telemetry-panel"
            @click="telemetryExpanded = !telemetryExpanded"
          >
            <span class="flex items-center gap-2">
              <span class="cms-label mb-0">{{ t.canvas.telemetry }}</span>
              <span
                class="cms-tag"
                :style="{
                  borderColor: telemetryLinked ? 'var(--brand-primary)' : 'var(--border-subtle)',
                  color: telemetryLinked ? 'var(--brand-primary)' : 'var(--text-muted)',
                }"
              >
                {{ telemetryLinked ? t.canvas.telemetryLinked : t.canvas.telemetryOptional }}
              </span>
            </span>
            <span
              class="font-mono-tech text-[12px] leading-none text-[var(--text-muted)]"
              aria-hidden="true"
            >
              {{ telemetryExpanded ? '−' : '+' }}
            </span>
          </button>

          <div v-if="telemetryExpanded" id="node-telemetry-panel" class="mt-3 space-y-3">
            <div class="space-y-1.5">
              <p class="cms-telemetry-head">ACTIVE PROBE</p>
              <div>
                <label class="cms-label" :for="`node-probe-url-${selectedNode.id}`">
                  {{ t.canvas.probeUrl }}
                </label>
                <input
                  :id="`node-probe-url-${selectedNode.id}`"
                  :value="selectedTelemetry?.probe?.url ?? ''"
                  type="text"
                  class="cms-input tabular-nums"
                  placeholder="https://... or tcp://host:port"
                  autocomplete="off"
                  spellcheck="false"
                  @input="setProbeUrl(selectedNode, $event)"
                />
              </div>
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  class="cms-checkbox"
                  :checked="selectedTelemetry?.probe?.checkTls === true"
                  :disabled="selectedTelemetry?.probe === undefined"
                  @change="setProbeTls(selectedNode, $event)"
                />
                <span class="cms-label mb-0">{{ t.canvas.checkTls }}</span>
              </label>
              <p class="cms-hint">
                {{
                  tr(
                    'Explicit probe bindings always run. Leave blank to run the source auto-probe only.',
                    'Los vínculos de sondeo explícitos siempre se ejecutan. Déjalo vacío para usar solo el sondeo automático de la fuente.',
                  )
                }}
              </p>
            </div>

            <div class="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
              <p class="cms-telemetry-head">GLANCES</p>
              <div>
                <label class="cms-label" :for="`node-glances-source-${selectedNode.id}`">
                  {{ t.canvas.glancesSource }}
                </label>
                <select
                  :id="`node-glances-source-${selectedNode.id}`"
                  :value="selectedGlancesSourceId"
                  class="cms-input"
                  @change="setGlancesSource(selectedNode, $event)"
                >
                  <option value="">-- {{ t.canvas.none.toUpperCase() }} --</option>
                  <option v-if="glancesMissingId.length > 0" :value="glancesMissingId">
                    {{ glancesMissingId }} ({{ tr('MISSING', 'FALTA') }})
                  </option>
                  <option v-for="source in glancesSources" :key="source.id" :value="source.id">
                    {{ source.name
                    }}{{ source.enabled ? '' : ` (${tr('DISABLED', 'DESACTIVADA')})` }}
                  </option>
                </select>
              </div>
              <div>
                <label class="cms-label" :for="`node-glances-container-${selectedNode.id}`">
                  {{ t.canvas.glancesContainer }}
                </label>
                <input
                  :id="`node-glances-container-${selectedNode.id}`"
                  :value="selectedTelemetry?.glances?.containerName ?? ''"
                  type="text"
                  class="cms-input"
                  :placeholder="tr('Blank = host CPU/RAM/Disk', 'Vacío = CPU/RAM/Disco del host')"
                  :disabled="selectedTelemetry?.glances === undefined"
                  autocomplete="off"
                  spellcheck="false"
                  @input="setGlancesContainer(selectedNode, $event)"
                />
              </div>
              <p v-if="glancesSources.length === 0" class="cms-hint">
                {{
                  tr(
                    'No Glances sources configured. Add one in the SOURCES tab.',
                    'No hay fuentes Glances configuradas. Añade una en la pestaña FUENTES.',
                  )
                }}
              </p>
            </div>

            <div class="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
              <p class="cms-telemetry-head">PORTAINER SWARM</p>
              <div>
                <label class="cms-label" :for="`node-portainer-source-${selectedNode.id}`">
                  {{ t.canvas.portainerSource }}
                </label>
                <select
                  :id="`node-portainer-source-${selectedNode.id}`"
                  :value="selectedPortainerSourceId"
                  class="cms-input"
                  @change="setPortainerSource(selectedNode, $event)"
                >
                  <option value="">-- {{ t.canvas.none.toUpperCase() }} --</option>
                  <option v-if="portainerMissingId.length > 0" :value="portainerMissingId">
                    {{ portainerMissingId }} ({{ tr('MISSING', 'FALTA') }})
                  </option>
                  <option v-for="source in portainerSources" :key="source.id" :value="source.id">
                    {{ source.name
                    }}{{ source.enabled ? '' : ` (${tr('DISABLED', 'DESACTIVADA')})` }}
                  </option>
                </select>
              </div>
              <div>
                <label class="cms-label" :for="`node-portainer-service-${selectedNode.id}`">
                  {{ t.canvas.portainerService }}
                </label>
                <input
                  :id="`node-portainer-service-${selectedNode.id}`"
                  :value="selectedTelemetry?.portainer?.serviceName ?? ''"
                  type="text"
                  class="cms-input"
                  placeholder="swarm_service_name"
                  :disabled="selectedTelemetry?.portainer === undefined"
                  autocomplete="off"
                  spellcheck="false"
                  @input="setPortainerService(selectedNode, $event)"
                />
              </div>
              <p v-if="portainerSources.length === 0" class="cms-hint">
                {{
                  tr(
                    'No Portainer sources configured. Add one in the SOURCES tab.',
                    'No hay fuentes Portainer configuradas. Añade una en la pestaña FUENTES.',
                  )
                }}
              </p>
            </div>

            <div class="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
              <p class="cms-telemetry-head">CLOUDFLARE</p>
              <div>
                <label class="cms-label" :for="`node-cloudflare-source-${selectedNode.id}`">
                  {{ t.canvas.cloudflareSource }}
                </label>
                <select
                  :id="`node-cloudflare-source-${selectedNode.id}`"
                  :value="selectedCloudflareSourceId"
                  class="cms-input"
                  @change="setCloudflareSource(selectedNode, $event)"
                >
                  <option value="">-- {{ t.canvas.none.toUpperCase() }} --</option>
                  <option v-if="cloudflareMissingId.length > 0" :value="cloudflareMissingId">
                    {{ cloudflareMissingId }} ({{ tr('MISSING', 'FALTA') }})
                  </option>
                  <option v-for="source in cloudflareSources" :key="source.id" :value="source.id">
                    {{ source.name
                    }}{{ source.enabled ? '' : ` (${tr('DISABLED', 'DESACTIVADA')})` }}
                  </option>
                </select>
              </div>
              <div>
                <label class="cms-label" :for="`node-cloudflare-hostname-${selectedNode.id}`">
                  {{ t.canvas.cloudflareHostname }}
                </label>
                <input
                  :id="`node-cloudflare-hostname-${selectedNode.id}`"
                  :value="selectedTelemetry?.cloudflare?.hostname ?? ''"
                  type="text"
                  class="cms-input"
                  placeholder="www.example.com"
                  :disabled="selectedTelemetry?.cloudflare === undefined"
                  autocomplete="off"
                  spellcheck="false"
                  @input="setCloudflareHostname(selectedNode, $event)"
                />
              </div>
              <div>
                <label class="cms-label" :for="`node-cloudflare-lb-pool-${selectedNode.id}`">
                  {{ t.canvas.cloudflareLbPool }}
                </label>
                <input
                  :id="`node-cloudflare-lb-pool-${selectedNode.id}`"
                  :value="selectedTelemetry?.cloudflare?.lbPoolId ?? ''"
                  type="text"
                  class="cms-input tabular-nums"
                  placeholder="pool_id"
                  :disabled="selectedTelemetry?.cloudflare === undefined"
                  autocomplete="off"
                  spellcheck="false"
                  @input="setCloudflareLbPool(selectedNode, $event)"
                />
              </div>
              <p v-if="cloudflareSources.length === 0" class="cms-hint">
                {{ t.canvas.noCloudflareSources }}
              </p>
            </div>

            <div class="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
              <p class="cms-telemetry-head">ZABBIX</p>
              <div>
                <label class="cms-label" :for="`node-zabbix-source-${selectedNode.id}`">
                  {{ t.canvas.zabbixSource }}
                </label>
                <select
                  :id="`node-zabbix-source-${selectedNode.id}`"
                  :value="selectedZabbixSourceId"
                  class="cms-input"
                  @change="setZabbixSource(selectedNode, $event)"
                >
                  <option value="">-- {{ t.canvas.none.toUpperCase() }} --</option>
                  <option v-if="zabbixMissingId.length > 0" :value="zabbixMissingId">
                    {{ zabbixMissingId }} ({{ tr('MISSING', 'FALTA') }})
                  </option>
                  <option v-for="source in zabbixSources" :key="source.id" :value="source.id">
                    {{ source.name
                    }}{{ source.enabled ? '' : ` (${tr('DISABLED', 'DESACTIVADA')})` }}
                  </option>
                </select>
              </div>
              <div>
                <label class="cms-label" :for="`node-zabbix-host-${selectedNode.id}`">
                  {{ t.canvas.zabbixHostId }}
                </label>
                <div class="flex items-stretch gap-1">
                  <input
                    :id="`node-zabbix-host-${selectedNode.id}`"
                    :value="selectedZabbixHostId"
                    type="text"
                    class="cms-input min-w-0 flex-1 tabular-nums"
                    placeholder="10084"
                    :disabled="selectedTelemetry?.zabbix === undefined"
                    autocomplete="off"
                    spellcheck="false"
                    @input="setZabbixHostId(selectedNode, $event)"
                  />
                  <button
                    type="button"
                    class="cms-btn shrink-0"
                    :disabled="selectedZabbixSourceId.length === 0 || discoveringHosts"
                    @click="discoverZabbixHosts"
                  >
                    {{ discoveringHosts ? t.canvas.discovering : t.canvas.discover }}
                  </button>
                </div>
              </div>
              <div v-if="discoveredHosts.length > 0">
                <label class="cms-label" :for="`node-zabbix-discovered-${selectedNode.id}`">
                  {{ tr('Discovered Hosts', 'Hosts descubiertos') }}
                </label>
                <select
                  :id="`node-zabbix-discovered-${selectedNode.id}`"
                  :value="selectedZabbixHostId"
                  class="cms-input"
                  @change="setZabbixHostId(selectedNode, $event)"
                >
                  <option value="">-- {{ t.canvas.discoveredHostPlaceholder }} --</option>
                  <option
                    v-if="selectedZabbixHostMissing.length > 0"
                    :value="selectedZabbixHostMissing"
                  >
                    {{ selectedZabbixHostMissing }} ({{
                      tr('CURRENT / NOT LISTED', 'ACTUAL / NO LISTADO')
                    }})
                  </option>
                  <option v-for="host in discoveredHosts" :key="host.hostId" :value="host.hostId">
                    {{ host.name }} [{{ host.hostId }}]{{
                      host.available ? '' : ` — ${tr('UNAVAILABLE', 'NO DISPONIBLE')}`
                    }}
                  </option>
                </select>
              </div>
              <p
                v-if="discoverError !== null"
                class="cms-hint"
                :style="{ color: 'var(--status-down)' }"
              >
                {{ discoverError.toUpperCase() }}
              </p>
              <p v-if="zabbixSources.length === 0" class="cms-hint">
                {{ t.canvas.noZabbixSources }}
              </p>
            </div>

            <p class="cms-hint border-t border-[var(--border-subtle)] pt-2">
              {{
                tr(
                  'Bindings store source ids and targets only. Credentials stay in the server vault.',
                  'Los vínculos solo guardan ids de fuente y destinos. Las credenciales permanecen en el vault del servidor.',
                )
              }}
            </p>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <div class="flex items-center justify-between gap-2">
            <p class="cms-label mb-0">{{ t.canvas.docs }}</p>
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="cms-chip"
                :class="{ 'is-active': docsMode === 'edit' }"
                @click="docsMode = 'edit'"
              >
                {{ tr('EDIT', 'EDITAR') }}
              </button>
              <button
                type="button"
                class="cms-chip"
                :class="{ 'is-active': docsMode === 'preview' }"
                @click="docsMode = 'preview'"
              >
                {{ tr('PREVIEW', 'VISTA PREVIA') }}
              </button>
            </div>
          </div>
          <textarea
            v-if="docsMode === 'edit'"
            v-model="selectedNode.docsMarkdown"
            class="cms-input mt-1.5 min-h-[110px] resize-y leading-[1.5]"
            placeholder="# Node documentation&#10;- Markdown supported"
            @input="emitChange"
          />
          <div
            v-else
            class="mt-1.5 min-h-[110px] rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
            v-html="renderMarkdown(selectedNode.docsMarkdown ?? '')"
          />
        </section>

        <section class="px-3 py-3">
          <button
            type="button"
            class="cms-btn is-danger w-full justify-center"
            @click="deleteNode(selectedNode.id)"
          >
            {{ tr('DELETE NODE', 'BORRAR NODO') }}
          </button>
        </section>
      </template>

      <template v-else-if="selectedGroup !== null">
        <section class="space-y-2.5 border-b border-[var(--border-subtle)] px-3 py-3">
          <div>
            <label class="cms-label" :for="`group-label-${selectedGroup.id}`">{{
              t.canvas.label
            }}</label>
            <input
              :id="`group-label-${selectedGroup.id}`"
              v-model="selectedGroup.label"
              type="text"
              class="cms-input"
              @input="emitChange"
            />
          </div>
          <div>
            <label class="cms-label" :for="`group-desc-${selectedGroup.id}`">{{
              tr('Description', 'Descripción')
            }}</label>
            <textarea
              :id="`group-desc-${selectedGroup.id}`"
              v-model="selectedGroup.description"
              class="cms-input min-h-[54px] resize-y"
              @input="emitChange"
            />
          </div>
          <div>
            <p class="cms-label">{{ tr('Bounds', 'Límites') }}</p>
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="cms-label" :for="`group-x-${selectedGroup.id}`">X</label>
                <input
                  :id="`group-x-${selectedGroup.id}`"
                  v-model.number="selectedGroup.bounds[0]"
                  type="number"
                  step="0.5"
                  class="cms-input tabular-nums"
                  @input="emitChange"
                />
              </div>
              <div>
                <label class="cms-label" :for="`group-z-${selectedGroup.id}`">Z</label>
                <input
                  :id="`group-z-${selectedGroup.id}`"
                  v-model.number="selectedGroup.bounds[1]"
                  type="number"
                  step="0.5"
                  class="cms-input tabular-nums"
                  @input="emitChange"
                />
              </div>
              <div>
                <label class="cms-label" :for="`group-w-${selectedGroup.id}`">{{
                  tr('Width', 'Ancho')
                }}</label>
                <input
                  :id="`group-w-${selectedGroup.id}`"
                  v-model.number="selectedGroup.bounds[2]"
                  type="number"
                  step="0.5"
                  min="2"
                  class="cms-input tabular-nums"
                  @input="emitChange"
                />
              </div>
              <div>
                <label class="cms-label" :for="`group-d-${selectedGroup.id}`">{{
                  tr('Depth', 'Profundidad')
                }}</label>
                <input
                  :id="`group-d-${selectedGroup.id}`"
                  v-model.number="selectedGroup.bounds[3]"
                  type="number"
                  step="0.5"
                  min="2"
                  class="cms-input tabular-nums"
                  @input="emitChange"
                />
              </div>
            </div>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <div class="flex items-center justify-between gap-2">
            <p class="cms-label mb-0">{{ tr('Border Color', 'Color de borde') }}</p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]">
              {{ groupColorValue(selectedGroup) }}
            </span>
          </div>
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button
              v-for="color in GROUP_COLORS"
              :key="color"
              type="button"
              class="h-4 w-4 rounded-[2px] border transition-colors duration-[120ms] ease-out"
              :class="
                groupColorValue(selectedGroup) === color
                  ? 'border-[var(--accent-select)]'
                  : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
              "
              :style="{ backgroundColor: color }"
              :aria-label="
                color === DEFAULT_GROUP_COLOR
                  ? tr(
                      `Use default border color ${color}`,
                      `Usar color de borde por defecto ${color}`,
                    )
                  : tr(`Use border color ${color}`, `Usar color de borde ${color}`)
              "
              :aria-pressed="groupColorValue(selectedGroup) === color"
              @click="setGroupColor(selectedGroup, color)"
            />
            <input
              type="color"
              class="cms-color-input"
              :value="groupColorValue(selectedGroup)"
              :aria-label="tr('Custom group border color', 'Color de borde de grupo personalizado')"
              @input="onGroupColorInput(selectedGroup, $event)"
            />
            <button type="button" class="cms-btn ml-auto" @click="resetGroupColor(selectedGroup)">
              {{ tr('DEFAULT', 'DEFECTO') }}
            </button>
          </div>
        </section>

        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <p class="cms-label mb-0">{{ t.canvas.categories }}</p>
          <div v-for="group in categoryGroups" :key="group.dimension" class="mt-2 first:mt-1.5">
            <p
              class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ group.label }}
            </p>
            <div v-if="group.items.length > 0" class="mt-1 flex flex-wrap gap-1">
              <button
                v-for="category in group.items"
                :key="category.id"
                type="button"
                class="cms-chip"
                :class="{ 'is-active': hasId(selectedGroup.categoryIds, category.id) }"
                @click="toggleGroupCategory(selectedGroup, category.id)"
              >
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :style="{ backgroundColor: category.color }"
                />
                {{ category.name }}
              </button>
            </div>
            <p v-else class="mt-1 font-mono-tech text-[10px] text-[var(--text-muted)]">
              {{ tr('NO CATEGORIES', 'SIN CATEGORÍAS') }}
            </p>
          </div>
        </section>

        <section class="px-3 py-3">
          <button
            type="button"
            class="cms-btn is-danger w-full justify-center"
            @click="deleteGroup(selectedGroup.id)"
          >
            {{ tr('DELETE GROUP', 'BORRAR GRUPO') }}
          </button>
        </section>
      </template>

      <template v-else-if="selectedEdge !== null">
        <section class="space-y-3 border-b border-[var(--border-subtle)] px-3 py-3">
          <div>
            <p class="cms-label">{{ tr('From', 'Desde') }}</p>
            <p
              class="mt-1 truncate rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1.5 font-mono-tech text-[11px] text-[var(--text-primary)]"
            >
              {{ edgeFromLabel }}
            </p>
            <p class="mt-1 truncate font-mono-tech text-[10px] text-[var(--text-muted)]">
              {{ selectedEdge.from }}
            </p>
          </div>
          <div>
            <p class="cms-label">{{ tr('To', 'Hasta') }}</p>
            <p
              class="mt-1 truncate rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1.5 font-mono-tech text-[11px] text-[var(--text-primary)]"
            >
              {{ edgeToLabel }}
            </p>
            <p class="mt-1 truncate font-mono-tech text-[10px] text-[var(--text-muted)]">
              {{ selectedEdge.to }}
            </p>
          </div>
        </section>

        <section class="px-3 py-3">
          <button
            type="button"
            class="cms-btn is-danger w-full justify-center"
            @click="deleteEdge(selectedEdge.id)"
          >
            {{ tr('DELETE EDGE', 'BORRAR ENLACE') }}
          </button>
        </section>
      </template>

      <template v-else>
        <section class="border-b border-[var(--border-subtle)] px-3 py-3">
          <p class="cms-label">{{ tr('Topology Summary', 'Resumen de topología') }}</p>
          <div
            class="mt-1.5 grid grid-cols-3 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)]"
          >
            <div class="bg-[var(--bg-elevated)] px-2 py-2">
              <p
                class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
              >
                {{ tr('Nodes', 'Nodos') }}
              </p>
              <p
                class="mt-0.5 font-mono-tech text-[16px] font-medium tabular-nums text-[var(--text-primary)]"
              >
                {{ state.topology.nodes.length }}
              </p>
            </div>
            <div class="bg-[var(--bg-elevated)] px-2 py-2">
              <p
                class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
              >
                {{ tr('Groups', 'Grupos') }}
              </p>
              <p
                class="mt-0.5 font-mono-tech text-[16px] font-medium tabular-nums text-[var(--text-primary)]"
              >
                {{ state.topology.groups.length }}
              </p>
            </div>
            <div class="bg-[var(--bg-elevated)] px-2 py-2">
              <p
                class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
              >
                {{ tr('Edges', 'Enlaces') }}
              </p>
              <p
                class="mt-0.5 font-mono-tech text-[16px] font-medium tabular-nums text-[var(--text-primary)]"
              >
                {{ state.topology.edges.length }}
              </p>
            </div>
          </div>
          <p class="mt-2 font-mono-tech text-[10px] leading-[1.5] text-[var(--text-muted)]">
            {{
              tr(
                'DRAG NODES OR GROUPS ON THE CANVAS. USE CONNECT TO LINK TWO NODES.',
                'ARRASTRA NODOS O GRUPOS EN EL LIENZO. USA CONECTAR PARA UNIR DOS NODOS.',
              )
            }}
          </p>
        </section>

        <section class="border-b border-[var(--border-subtle)]">
          <p
            class="px-3 py-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ tr('Nodes', 'Nodos') }}
          </p>
          <button
            v-for="node in state.topology.nodes"
            :key="node.id"
            type="button"
            class="flex w-full items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-1.5 text-left transition-colors duration-[120ms] ease-out hover:bg-[var(--bg-elevated)]"
            @click="selectNode(node.id)"
          >
            <span class="flex min-w-0 items-center gap-2">
              <span
                class="w-10 shrink-0 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
              >
                {{ typeBadge(node.type) }}
              </span>
              <span class="truncate font-mono-tech text-[11px] text-[var(--text-primary)]">{{
                node.label
              }}</span>
            </span>
            <span class="shrink-0 font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
              {{ node.position[0].toFixed(1) }}/{{ node.position[1].toFixed(1) }}
            </span>
          </button>
        </section>

        <section>
          <p
            class="px-3 py-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ tr('Groups', 'Grupos') }}
          </p>
          <button
            v-for="group in state.topology.groups"
            :key="group.id"
            type="button"
            class="flex w-full items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-1.5 text-left transition-colors duration-[120ms] ease-out hover:bg-[var(--bg-elevated)]"
            @click="selectGroup(group.id)"
          >
            <span class="flex min-w-0 items-center gap-2">
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :style="{ backgroundColor: group.color || DEFAULT_GROUP_COLOR }"
              />
              <span class="truncate font-mono-tech text-[11px] text-[var(--text-primary)]">{{
                group.label
              }}</span>
            </span>
            <span class="shrink-0 font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
              {{ group.bounds[2] }}x{{ group.bounds[3] }}
            </span>
          </button>
        </section>
      </template>
    </aside>
  </div>
</template>

<style scoped>
.cms-label {
  display: block;
  margin-bottom: 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}

.cms-input {
  display: block;
  width: 100%;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
  padding: 4px 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-primary);
  outline: none;
  transition: border-color 120ms ease-out;
}

.cms-input:hover,
.cms-input:focus {
  border-color: var(--border-strong);
}

.cms-input::placeholder {
  color: var(--text-muted);
}

.cms-input option {
  background-color: var(--bg-elevated);
  color: var(--text-primary);
}

.cms-color-input {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: 2px;
  background-color: transparent;
  cursor: pointer;
  transition: border-color 120ms ease-out;
}

.cms-color-input:hover,
.cms-color-input:focus {
  border-color: var(--border-strong);
}

.cms-color-input::-webkit-color-swatch-wrapper {
  padding: 1px;
}

.cms-color-input::-webkit-color-swatch {
  border: none;
  border-radius: 1px;
}

.cms-color-input::-moz-color-swatch {
  border: none;
  border-radius: 1px;
}

.cms-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 13px;
  line-height: 1;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.cms-remove:hover {
  border-color: var(--status-down);
  background-color: color-mix(in srgb, var(--status-down) 10%, transparent);
  color: var(--status-down);
}

.cms-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  padding: 0 8px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  text-decoration: none;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.cms-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.cms-btn.is-active {
  border-color: var(--accent-signal);
  background-color: color-mix(in srgb, var(--accent-signal) 10%, transparent);
  color: var(--text-primary);
}

.cms-btn.is-danger {
  border-color: var(--status-down);
  color: var(--status-down);
}

.cms-btn.is-danger:hover {
  border-color: var(--status-down);
  background-color: color-mix(in srgb, var(--status-down) 10%, transparent);
  color: var(--status-down);
}

.cms-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  padding: 2px 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.cms-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.cms-chip.is-active {
  border-color: var(--border-strong);
  background-color: var(--bg-elevated);
  color: var(--text-primary);
}

.cms-tag {
  display: inline-flex;
  align-items: center;
  height: 16px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  padding: 0 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.cms-checkbox {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  accent-color: var(--brand-primary);
  cursor: pointer;
}

.cms-checkbox:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.cms-telemetry-head {
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}

.cms-hint {
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  line-height: 1.5;
  letter-spacing: 0.02em;
  color: var(--text-muted);
}
</style>
