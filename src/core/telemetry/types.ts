export type NodeStatus = 'healthy' | 'degraded' | 'down';

export type MetricOrigin = 'measured' | 'derived' | 'heartbeat' | 'simulated';

export type TelemetryMode = 'live' | 'simulate';

export type TelemetrySourceKind =
  | 'active_probe'
  | 'glances'
  | 'portainer'
  | 'cloudflare'
  | 'zabbix';

export interface NodeProbeBinding {
  /** HTTP(S) URL (https://api.example.com/health) or TCP target (tcp://10.0.0.5:5432) */
  url: string;
  /** Default accepts 200..399 when omitted */
  expectedStatus?: number;
  /** Warn when TLS certificate expires in < 14 days */
  checkTls?: boolean;
}

export interface NodeGlancesBinding {
  sourceId: string;
  /** Optional Docker/Swarm container name; omit to read host-level CPU/RAM/Disk */
  containerName?: string;
}

export interface NodePortainerBinding {
  sourceId: string;
  /** Docker Swarm service name or container name */
  serviceName: string;
}

export interface NodeCloudflareBinding {
  sourceId: string;
  /** Cloudflare zone tag; defaults to the source's config.zoneTag when omitted */
  zoneTag?: string;
  /** Filter the zone analytics to a single hostname */
  hostname?: string;
  /** Load-balancer pool id whose pool health should drive edge traffic */
  lbPoolId?: string;
}

export interface NodeZabbixBinding {
  sourceId: string;
  /** Zabbix host id (not the visible host name) */
  hostId: string;
  /** Optional per-metric Zabbix item keys; connector defaults are used when omitted */
  itemMap?: {
    cpuKey?: string;
    memKey?: string;
    netInKey?: string;
    netOutKey?: string;
  };
}

export interface NodeTelemetryBinding {
  probe?: NodeProbeBinding;
  glances?: NodeGlancesBinding;
  portainer?: NodePortainerBinding;
  cloudflare?: NodeCloudflareBinding;
  zabbix?: NodeZabbixBinding;
}

export interface TelemetrySourceSummary {
  id: string;
  name: string;
  kind: TelemetrySourceKind;
  enabled: boolean;
  pollIntervalSec: number;
  lastStatus: 'ok' | 'degraded' | 'error' | null;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export interface TelemetrySourcePublic extends TelemetrySourceSummary {
  /** Non-secret JSON configuration (baseUrl, endpointId, verifyTls, etc.) */
  config: Record<string, string | number | boolean>;
  /** True when an encrypted secret or ${ENV_VAR} reference is stored */
  hasSecret: boolean;
  /** Safe indicator: 'env' when using ${ENV_VAR}, 'encrypted' when AES-GCM stored, 'none' otherwise */
  secretMode: 'none' | 'env' | 'encrypted';
  /** Only populated when secretMode === 'env' (e.g. "${PORTAINER_API_KEY}") */
  secretEnvRef: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NodeType =
  | 'internet'
  | 'cdn'
  | 'lb'
  | 'frontend'
  | 'server'
  | 'db'
  | 'cache'
  | 'storage';

export interface ExternalLink {
  label: string;
  url: string;
}

export interface TopologyGroup {
  id: string;
  label: string;
  /** Group perimeter border hex color (e.g. #2C3036, #34D399) */
  color: string;
  /** Grid coordinates: [x, z, width, depth] */
  bounds: [number, number, number, number];
  categoryIds?: string[];
  description?: string;
}

export interface TopologyNode {
  id: string;
  label: string;
  type: NodeType;
  groupId: string;
  /** Grid coordinates: [x, z] */
  position: [number, number];
  /** Optional custom node body hex color; defaults to CAD theme neutral when omitted */
  color?: string;
  ip?: string;
  hostname?: string;
  categoryIds?: string[];
  projectIds?: string[];
  docsMarkdown?: string;
  links?: ExternalLink[];
  /** Optional real telemetry bindings (never contains credentials) */
  telemetry?: NodeTelemetryBinding;
}

export interface TopologyEdge {
  id: string;
  from: string;
  to: string;
}

export interface TopologySchema {
  groups: TopologyGroup[];
  nodes: TopologyNode[];
  edges: TopologyEdge[];
}

export interface NodeMetricUpdate {
  nodeId: string;
  status?: NodeStatus;
  cpu?: number;
  latencyMs?: number;
  /** Requests per second observed for this node (e.g. Cloudflare zone traffic) */
  rps?: number;
  /** Fraction (0..1) of failed requests observed for this node */
  errorRate?: number;
  metadata?: Record<string, string | number>;
  sourceId: string;
  origin?: MetricOrigin;
  timestamp: number;
}

export interface EdgeMetricUpdate {
  edgeId: string;
  rps?: number;
  errorRate?: number;
  blockedRps?: number;
  sourceId: string;
  origin?: MetricOrigin;
  timestamp: number;
}

export interface TelemetryBatch {
  nodes?: NodeMetricUpdate[];
  edges?: EdgeMetricUpdate[];
  mode?: TelemetryMode;
  generatedAt?: number;
}

export interface SourcedMetric<T> {
  value: T;
  sourceId: string;
  origin?: MetricOrigin;
  timestamp: number;
}

export interface UnifiedNodeState {
  nodeId: string;
  status?: SourcedMetric<NodeStatus>;
  cpu?: SourcedMetric<number>;
  latencyMs?: SourcedMetric<number>;
  metadata: Record<string, SourcedMetric<string | number>>;
  lastUpdated: number;
}

export interface UnifiedEdgeState {
  edgeId: string;
  rps?: SourcedMetric<number>;
  errorRate?: SourcedMetric<number>;
  blockedRps?: SourcedMetric<number>;
  lastUpdated: number;
}

export interface AdapterInfo {
  id: string;
  name: string;
  description: string;
  isRunning: boolean;
  lastEmitAt: number | null;
}

export interface TelemetrySnapshot {
  nodes: Record<string, UnifiedNodeState>;
  edges: Record<string, UnifiedEdgeState>;
  adapters: AdapterInfo[];
  incidentActive: boolean;
  timestamp: number;
}

export type TelemetryListener = (batch: TelemetryBatch) => void;

export interface TelemetryAdapter {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly isRunning: boolean;
  start(): void;
  stop(): void;
  subscribe(listener: TelemetryListener): () => void;
}

/**
 * Synchronous, zero-Vue-reactivity read interface consumed inside Three.js requestAnimationFrame loop.
 */
export interface TelemetryReadView {
  getNodeState(nodeId: string): UnifiedNodeState | undefined;
  getEdgeState(edgeId: string): UnifiedEdgeState | undefined;
  isIncidentActive(): boolean;
}

export type SelectedEntity = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | null;
