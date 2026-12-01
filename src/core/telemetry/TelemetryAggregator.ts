import type {
  AdapterInfo,
  EdgeMetricUpdate,
  NodeMetricUpdate,
  SourcedMetric,
  TelemetryAdapter,
  TelemetryBatch,
  TelemetryReadView,
  TelemetrySnapshot,
  UnifiedEdgeState,
  UnifiedNodeState,
} from './types';

const INCIDENT_SOURCE_ID = 'incident-simulator';
const DEFAULT_SNAPSHOT_THROTTLE_MS = 300;
const DEFAULT_INCIDENT_DURATION_MS = 10_000;

type NodeField = 'status' | 'cpu' | 'latencyMs';
type EdgeField = 'rps' | 'errorRate' | 'blockedRps';
type SnapshotListener = (snapshot: TelemetrySnapshot) => void;

interface AdapterRegistration {
  adapter: TelemetryAdapter;
  unsubscribe: () => void;
}

interface SnapshotSubscription {
  listener: SnapshotListener;
  throttleMs: number;
  lastEmitAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface IncidentEdgeSpec {
  edgeId: string;
  errorRate: number;
  blockedRps?: number;
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Merges telemetry from any number of adapters into one in-memory graph.
 *
 * Every field of every node/edge is stored as `{ value, sourceId, timestamp }`,
 * and updates are merged per-field rather than per-entity. That lets, for
 * example, the infra adapter own `status`/`cpu` while the Astro API adapter owns
 * `latencyMs` on the very same node.
 *
 * During an incident, the overridden fields are locked so that healthy mock
 * adapters cannot wash the simulated failure away before it is resolved.
 */
export class TelemetryAggregator implements TelemetryReadView {
  private readonly adapters = new Map<string, AdapterRegistration>();
  private readonly lastEmitAt = new Map<string, number>();

  private readonly nodes = new Map<string, UnifiedNodeState>();
  private readonly edges = new Map<string, UnifiedEdgeState>();

  private readonly nodeFieldLocks = new Map<string, Set<NodeField>>();
  private readonly nodeMetadataLocks = new Map<string, Set<string>>();
  private readonly edgeFieldLocks = new Map<string, Set<EdgeField>>();

  private readonly snapshotSubscriptions = new Map<SnapshotListener, SnapshotSubscription>();

  private incidentActive = false;
  private incidentTimer: ReturnType<typeof setTimeout> | null = null;

  register(adapter: TelemetryAdapter): void {
    const existing = this.adapters.get(adapter.id);
    if (existing) {
      existing.unsubscribe();
      if (existing.adapter !== adapter) {
        existing.adapter.stop();
      }
    }

    this.lastEmitAt.delete(adapter.id);
    const unsubscribe = adapter.subscribe((batch) => {
      this.ingest(adapter.id, batch);
    });

    this.adapters.set(adapter.id, { adapter, unsubscribe });
  }

  unregister(adapterId: string): void {
    const registration = this.adapters.get(adapterId);
    if (!registration) return;

    registration.unsubscribe();
    registration.adapter.stop();
    this.adapters.delete(adapterId);
    this.lastEmitAt.delete(adapterId);
  }

  startAll(): void {
    for (const { adapter } of this.adapters.values()) {
      adapter.start();
    }
    this.emitSnapshot(true);
  }

  stopAll(): void {
    for (const { adapter } of this.adapters.values()) {
      adapter.stop();
    }
    this.emitSnapshot(true);
  }

  startAdapter(id: string): void {
    const registration = this.adapters.get(id);
    if (!registration) return;

    registration.adapter.start();
    this.emitSnapshot(true);
  }

  stopAdapter(id: string): void {
    const registration = this.adapters.get(id);
    if (!registration) return;

    registration.adapter.stop();
    this.emitSnapshot(true);
  }

  toggleAdapter(id: string): void {
    const registration = this.adapters.get(id);
    if (!registration) return;

    if (registration.adapter.isRunning) {
      registration.adapter.stop();
    } else {
      registration.adapter.start();
    }
    this.emitSnapshot(true);
  }

  /** O(1) synchronous read for the Three.js render loop. */
  getNodeState(nodeId: string): UnifiedNodeState | undefined {
    return this.nodes.get(nodeId);
  }

  /** O(1) synchronous read for the Three.js render loop. */
  getEdgeState(edgeId: string): UnifiedEdgeState | undefined {
    return this.edges.get(edgeId);
  }

  isIncidentActive(): boolean {
    return this.incidentActive;
  }

  triggerIncident(durationMs = DEFAULT_INCIDENT_DURATION_MS): void {
    if (this.incidentTimer !== null) {
      clearTimeout(this.incidentTimer);
      this.incidentTimer = null;
    }

    const timestamp = Date.now();
    this.incidentActive = true;

    this.lockNodeField('app-01', 'status');
    this.lockNodeField('app-01', 'cpu');
    this.lockNodeField('app-01', 'latencyMs');
    this.lockNodeMetadata('app-01', 'incident');

    this.lockNodeField('lb-01', 'status');
    this.lockNodeField('lb-01', 'cpu');
    this.lockNodeField('lb-01', 'latencyMs');

    this.lockEdgeField('e-cf-lb', 'errorRate');
    this.lockEdgeField('e-cf-lb', 'blockedRps');
    this.lockEdgeField('e-lb-app1', 'errorRate');
    this.lockEdgeField('e-app1-pg', 'errorRate');

    this.mergeNodeUpdate(
      {
        nodeId: 'app-01',
        status: 'down',
        cpu: 97,
        latencyMs: 890,
        metadata: { incident: '502 Bad Gateway Spike' },
        sourceId: INCIDENT_SOURCE_ID,
        origin: 'simulated',
        timestamp,
      },
      true,
    );

    this.mergeNodeUpdate(
      {
        nodeId: 'lb-01',
        status: 'degraded',
        cpu: 84,
        latencyMs: 310,
        sourceId: INCIDENT_SOURCE_ID,
        origin: 'simulated',
        timestamp,
      },
      true,
    );

    const incidentEdges: IncidentEdgeSpec[] = [
      {
        edgeId: 'e-cf-lb',
        errorRate: round(randomBetween(0.28, 0.55), 3),
        blockedRps: Math.round(randomBetween(180, 420)),
      },
      {
        edgeId: 'e-lb-app1',
        errorRate: round(randomBetween(0.28, 0.55), 3),
      },
      {
        edgeId: 'e-app1-pg',
        errorRate: round(randomBetween(0.28, 0.55), 3),
      },
    ];

    for (const spec of incidentEdges) {
      this.mergeEdgeUpdate(
        {
          edgeId: spec.edgeId,
          errorRate: spec.errorRate,
          blockedRps: spec.blockedRps,
          sourceId: INCIDENT_SOURCE_ID,
          origin: 'simulated',
          timestamp,
        },
        true,
      );
    }

    this.emitSnapshot(true);

    this.incidentTimer = setTimeout(
      () => {
        this.incidentTimer = null;
        this.clearIncident();
      },
      Math.max(0, durationMs),
    );
  }

  clearIncident(): void {
    if (this.incidentTimer !== null) {
      clearTimeout(this.incidentTimer);
      this.incidentTimer = null;
    }

    const wasActive = this.incidentActive;
    this.incidentActive = false;

    this.nodeFieldLocks.clear();
    this.nodeMetadataLocks.clear();
    this.edgeFieldLocks.clear();

    if (!wasActive) return;

    // Incident-only metadata has no healthy producer that could replace it, so
    // drop it now. Scalar fields keep their values until the next healthy
    // adapter tick (locks are gone, so that tick always wins).
    for (const state of this.nodes.values()) {
      for (const [key, metric] of Object.entries(state.metadata)) {
        if (metric.sourceId === INCIDENT_SOURCE_ID) {
          delete state.metadata[key];
        }
      }
    }

    this.emitSnapshot(true);
  }

  /**
   * Drops every merged metric, incident lock and incident timer, then force-emits
   * an empty snapshot. Used when switching between LIVE and SIMULATE so values
   * from one source can never linger in the other mode's HUD.
   */
  clearData(): void {
    if (this.incidentTimer !== null) {
      clearTimeout(this.incidentTimer);
      this.incidentTimer = null;
    }

    this.incidentActive = false;
    this.nodeFieldLocks.clear();
    this.nodeMetadataLocks.clear();
    this.edgeFieldLocks.clear();
    this.nodes.clear();
    this.edges.clear();

    this.emitSnapshot(true);
  }

  /** Clean plain-object snapshot for Vue reactivity (no live Map references). */
  getSnapshot(): TelemetrySnapshot {
    const nodes: Record<string, UnifiedNodeState> = {};
    for (const [nodeId, state] of this.nodes) {
      const metadata: Record<string, SourcedMetric<string | number>> = {};
      for (const [key, metric] of Object.entries(state.metadata)) {
        metadata[key] = { ...metric };
      }

      const clone: UnifiedNodeState = {
        nodeId: state.nodeId,
        metadata,
        lastUpdated: state.lastUpdated,
      };
      if (state.status) clone.status = { ...state.status };
      if (state.cpu) clone.cpu = { ...state.cpu };
      if (state.latencyMs) clone.latencyMs = { ...state.latencyMs };

      nodes[nodeId] = clone;
    }

    const edges: Record<string, UnifiedEdgeState> = {};
    for (const [edgeId, state] of this.edges) {
      const clone: UnifiedEdgeState = {
        edgeId: state.edgeId,
        lastUpdated: state.lastUpdated,
      };
      if (state.rps) clone.rps = { ...state.rps };
      if (state.errorRate) clone.errorRate = { ...state.errorRate };
      if (state.blockedRps) clone.blockedRps = { ...state.blockedRps };

      edges[edgeId] = clone;
    }

    const adapters: AdapterInfo[] = [];
    for (const [id, { adapter }] of this.adapters) {
      adapters.push({
        id,
        name: adapter.name,
        description: adapter.description,
        isRunning: adapter.isRunning,
        lastEmitAt: this.lastEmitAt.get(id) ?? null,
      });
    }

    return {
      nodes,
      edges,
      adapters,
      incidentActive: this.incidentActive,
      timestamp: Date.now(),
    };
  }

  subscribeSnapshot(
    listener: SnapshotListener,
    throttleMs = DEFAULT_SNAPSHOT_THROTTLE_MS,
  ): () => void {
    const subscription: SnapshotSubscription = {
      listener,
      throttleMs: Math.max(0, throttleMs),
      lastEmitAt: Date.now(),
      timer: null,
    };
    this.snapshotSubscriptions.set(listener, subscription);

    listener(this.getSnapshot());

    return () => {
      const current = this.snapshotSubscriptions.get(listener);
      if (!current) return;
      if (current.timer !== null) {
        clearTimeout(current.timer);
      }
      this.snapshotSubscriptions.delete(listener);
    };
  }

  dispose(): void {
    for (const { adapter, unsubscribe } of this.adapters.values()) {
      unsubscribe();
      adapter.stop();
    }
    this.adapters.clear();
    this.lastEmitAt.clear();

    if (this.incidentTimer !== null) {
      clearTimeout(this.incidentTimer);
      this.incidentTimer = null;
    }

    for (const subscription of this.snapshotSubscriptions.values()) {
      if (subscription.timer !== null) {
        clearTimeout(subscription.timer);
      }
    }
    this.snapshotSubscriptions.clear();

    this.nodeFieldLocks.clear();
    this.nodeMetadataLocks.clear();
    this.edgeFieldLocks.clear();

    this.nodes.clear();
    this.edges.clear();
    this.incidentActive = false;
  }

  private ingest(adapterId: string, batch: TelemetryBatch): void {
    this.lastEmitAt.set(adapterId, Date.now());

    if (Array.isArray(batch.nodes)) {
      for (const update of batch.nodes) {
        this.mergeNodeUpdate(update);
      }
    }

    if (Array.isArray(batch.edges)) {
      for (const update of batch.edges) {
        this.mergeEdgeUpdate(update);
      }
    }

    this.emitSnapshot(false);
  }

  private mergeNodeUpdate(update: NodeMetricUpdate, bypassLocks = false): void {
    let state = this.nodes.get(update.nodeId);
    if (!state) {
      state = { nodeId: update.nodeId, metadata: {}, lastUpdated: update.timestamp };
      this.nodes.set(update.nodeId, state);
    }

    const fieldLocks = this.nodeFieldLocks.get(update.nodeId);

    if (update.status !== undefined && (bypassLocks || !fieldLocks?.has('status'))) {
      state.status = {
        value: update.status,
        sourceId: update.sourceId,
        origin: update.origin,
        timestamp: update.timestamp,
      };
    }

    if (update.cpu !== undefined && (bypassLocks || !fieldLocks?.has('cpu'))) {
      state.cpu = {
        value: update.cpu,
        sourceId: update.sourceId,
        origin: update.origin,
        timestamp: update.timestamp,
      };
    }

    if (update.latencyMs !== undefined && (bypassLocks || !fieldLocks?.has('latencyMs'))) {
      state.latencyMs = {
        value: update.latencyMs,
        sourceId: update.sourceId,
        origin: update.origin,
        timestamp: update.timestamp,
      };
    }

    if (update.metadata) {
      const metadataLocks = this.nodeMetadataLocks.get(update.nodeId);
      for (const key of Object.keys(update.metadata)) {
        const value = update.metadata[key];
        if (value === undefined) continue;
        if (!bypassLocks && metadataLocks?.has(key)) continue;

        state.metadata[key] = {
          value,
          sourceId: update.sourceId,
          origin: update.origin,
          timestamp: update.timestamp,
        };
      }
    }

    state.lastUpdated = Math.max(state.lastUpdated, update.timestamp);
  }

  private mergeEdgeUpdate(update: EdgeMetricUpdate, bypassLocks = false): void {
    let state = this.edges.get(update.edgeId);
    if (!state) {
      state = { edgeId: update.edgeId, lastUpdated: update.timestamp };
      this.edges.set(update.edgeId, state);
    }

    const fieldLocks = this.edgeFieldLocks.get(update.edgeId);

    if (update.rps !== undefined && (bypassLocks || !fieldLocks?.has('rps'))) {
      state.rps = {
        value: update.rps,
        sourceId: update.sourceId,
        origin: update.origin,
        timestamp: update.timestamp,
      };
    }

    if (update.errorRate !== undefined && (bypassLocks || !fieldLocks?.has('errorRate'))) {
      state.errorRate = {
        value: update.errorRate,
        sourceId: update.sourceId,
        origin: update.origin,
        timestamp: update.timestamp,
      };
    }

    if (update.blockedRps !== undefined && (bypassLocks || !fieldLocks?.has('blockedRps'))) {
      state.blockedRps = {
        value: update.blockedRps,
        sourceId: update.sourceId,
        origin: update.origin,
        timestamp: update.timestamp,
      };
    }

    state.lastUpdated = Math.max(state.lastUpdated, update.timestamp);
  }

  private lockNodeField(nodeId: string, field: NodeField): void {
    const fields = this.nodeFieldLocks.get(nodeId) ?? new Set<NodeField>();
    fields.add(field);
    this.nodeFieldLocks.set(nodeId, fields);
  }

  private lockNodeMetadata(nodeId: string, key: string): void {
    const keys = this.nodeMetadataLocks.get(nodeId) ?? new Set<string>();
    keys.add(key);
    this.nodeMetadataLocks.set(nodeId, keys);
  }

  private lockEdgeField(edgeId: string, field: EdgeField): void {
    const fields = this.edgeFieldLocks.get(edgeId) ?? new Set<EdgeField>();
    fields.add(field);
    this.edgeFieldLocks.set(edgeId, fields);
  }

  private emitSnapshot(force: boolean): void {
    const now = Date.now();

    for (const [listener, subscription] of this.snapshotSubscriptions) {
      if (force) {
        if (subscription.timer !== null) {
          clearTimeout(subscription.timer);
          subscription.timer = null;
        }
      } else if (subscription.timer !== null) {
        // A trailing emit is already queued for this throttle window.
        continue;
      }

      const elapsed = now - subscription.lastEmitAt;
      if (force || elapsed >= subscription.throttleMs) {
        subscription.lastEmitAt = now;
        listener(this.getSnapshot());
        continue;
      }

      subscription.timer = setTimeout(() => {
        subscription.timer = null;
        if (!this.snapshotSubscriptions.has(listener)) return;
        subscription.lastEmitAt = Date.now();
        listener(this.getSnapshot());
      }, subscription.throttleMs - elapsed);
    }
  }
}
