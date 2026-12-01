import type {
  EdgeMetricUpdate,
  NodeMetricUpdate,
  NodeStatus,
  NodeType,
  TopologyEdge,
  TopologySchema,
} from './types';

const DERIVED_SOURCE_ID = 'graph-propagator';
const HEARTBEAT_SOURCE_ID = 'topology-heartbeat';
const DEGRADED_ERROR_RATE = 0.35;

interface FlowNodeState {
  type: NodeType | null;
  status: NodeStatus | null;
  measuredErrorRate: number | null;
  cacheHitPct: number | null;
  originRps: number | null;
  /** Measured traffic plus any traffic derived from an upstream node. */
  trafficRps: number;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function metadataNumber(
  metadata: Record<string, string | number> | undefined,
  key: string,
): number | null {
  if (!metadata) return null;
  const value = metadata[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function numericValue(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function statusErrorRate(status: NodeStatus | null): number | null {
  if (status === 'down') return 1;
  if (status === 'degraded') return DEGRADED_ERROR_RATE;
  if (status === 'healthy') return 0;
  return null;
}

function isUp(status: NodeStatus | null): boolean {
  return status === 'healthy' || status === 'degraded';
}

function buildStates(
  topology: TopologySchema,
  nodeUpdates: NodeMetricUpdate[],
): Map<string, FlowNodeState> {
  const types = new Map<string, NodeType>();
  const states = new Map<string, FlowNodeState>();

  const ensureState = (nodeId: string): FlowNodeState => {
    const existing = states.get(nodeId);
    if (existing) return existing;
    const state: FlowNodeState = {
      type: types.get(nodeId) ?? null,
      status: null,
      measuredErrorRate: null,
      cacheHitPct: null,
      originRps: null,
      trafficRps: 0,
    };
    states.set(nodeId, state);
    return state;
  };

  for (const node of topology.nodes) {
    types.set(node.id, node.type);
    ensureState(node.id);
  }

  for (const update of nodeUpdates) {
    const state = ensureState(update.nodeId);
    if (update.status) state.status = update.status;

    const measuredErrorRate =
      numericValue(update.errorRate) ?? metadataNumber(update.metadata, 'errorRate');
    if (measuredErrorRate !== null) {
      state.measuredErrorRate = clamp(measuredErrorRate, 0, 1);
    }

    const rps = numericValue(update.rps) ?? metadataNumber(update.metadata, 'edgeRps');
    if (rps !== null) state.trafficRps = Math.max(0, rps);

    const cacheHitPct = metadataNumber(update.metadata, 'cacheHitPct');
    if (cacheHitPct !== null) state.cacheHitPct = clamp(cacheHitPct, 0, 100);

    const originRps = metadataNumber(update.metadata, 'originRps');
    if (originRps !== null) state.originRps = Math.max(0, originRps);
  }

  return states;
}

function buildAdjacency(topology: TopologySchema): Map<string, TopologyEdge[]> {
  const adjacency = new Map<string, TopologyEdge[]>();
  for (const edge of topology.edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge);
    adjacency.set(edge.from, list);
  }
  return adjacency;
}

function outboundTraffic(state: FlowNodeState | undefined, incomingRps: number): number {
  if (!state) return incomingRps;
  if (state.type !== 'cdn') return incomingRps;
  if (state.cacheHitPct !== null) {
    return Math.max(0, incomingRps * (1 - state.cacheHitPct / 100));
  }
  if (state.originRps !== null) {
    return Math.max(0, state.originRps);
  }
  return incomingRps;
}

function resolveEdgeErrorRate(
  states: Map<string, FlowNodeState>,
  fromNodeId: string,
  toNodeId: string,
): number {
  const fromState = states.get(fromNodeId);
  const toState = states.get(toNodeId);

  if (fromState?.measuredErrorRate !== null && fromState?.measuredErrorRate !== undefined) {
    return fromState.measuredErrorRate;
  }
  if (toState?.measuredErrorRate !== null && toState?.measuredErrorRate !== undefined) {
    return toState.measuredErrorRate;
  }

  const worstStatusErrorRate = Math.max(
    statusErrorRate(fromState?.status ?? null) ?? 0,
    statusErrorRate(toState?.status ?? null) ?? 0,
  );
  return worstStatusErrorRate;
}

/**
 * Turns measured node traffic (for example Cloudflare CDN RPS) into derived
 * edge traffic. Traffic is split evenly across healthy downstream edges, CDN
 * cache hits are removed before forwarding, and cycles are visited once.
 * Every other healthy edge receives a zero-RPS topology heartbeat.
 */
export function propagateGraphTelemetry(
  topology: TopologySchema,
  nodeUpdates: NodeMetricUpdate[],
  nowMs?: number,
): EdgeMetricUpdate[] {
  const timestamp = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();

  const states = buildStates(topology, nodeUpdates);
  const adjacency = buildAdjacency(topology);
  const derivedByEdge = new Map<string, EdgeMetricUpdate>();

  const queue: string[] = [];
  for (const [nodeId, state] of states) {
    if (state.trafficRps > 0) queue.push(nodeId);
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const nodeId = queue.shift();
    if (nodeId === undefined) continue;
    if (visited.has(nodeId)) continue;
    visited.add(nodeId);

    const state = states.get(nodeId);
    if (!state || state.trafficRps <= 0) continue;

    const outgoingRps = outboundTraffic(state, state.trafficRps);
    if (outgoingRps <= 0) continue;

    const outgoingEdges = adjacency.get(nodeId) ?? [];
    const activeEdges = outgoingEdges.filter((edge) => states.get(edge.to)?.status !== 'down');
    if (activeEdges.length === 0) continue;

    const share = outgoingRps / activeEdges.length;
    for (const edge of activeEdges) {
      if (derivedByEdge.has(edge.id)) continue;

      derivedByEdge.set(edge.id, {
        edgeId: edge.id,
        rps: round(share, 4),
        errorRate: round(resolveEdgeErrorRate(states, edge.from, edge.to), 4),
        sourceId: DERIVED_SOURCE_ID,
        origin: 'derived',
        timestamp,
      });

      const target = states.get(edge.to);
      if (target) target.trafficRps += share;
      if (!visited.has(edge.to)) queue.push(edge.to);
    }
  }

  const edges: EdgeMetricUpdate[] = [];
  for (const edge of topology.edges) {
    const derived = derivedByEdge.get(edge.id);
    if (derived) {
      edges.push(derived);
      continue;
    }

    const fromStatus = states.get(edge.from)?.status ?? null;
    const toStatus = states.get(edge.to)?.status ?? null;
    if (!isUp(fromStatus) || !isUp(toStatus)) continue;

    edges.push({
      edgeId: edge.id,
      rps: 0,
      errorRate: 0,
      sourceId: HEARTBEAT_SOURCE_ID,
      origin: 'heartbeat',
      timestamp,
    });
  }

  return edges;
}
