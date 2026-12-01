import { afterEach, describe, expect, it } from 'vitest';
import { TelemetryAggregator } from '../../src/core/telemetry/TelemetryAggregator';
import type {
  TelemetryAdapter,
  TelemetryBatch,
  TelemetryListener,
  TelemetrySnapshot,
} from '../../src/core/telemetry/types';

class RecordingAdapter implements TelemetryAdapter {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  private running = false;
  private readonly listeners = new Set<TelemetryListener>();

  constructor(id: string) {
    this.id = id;
    this.name = id;
    this.description = `${id} recording adapter`;
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    this.running = true;
  }

  stop(): void {
    this.running = false;
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(batch: TelemetryBatch): void {
    for (const listener of this.listeners) listener(batch);
  }
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`);
  }
  return value;
}

function createAggregator(): TelemetryAggregator {
  return new TelemetryAggregator();
}

const aggregators: TelemetryAggregator[] = [];

function trackAggregator(aggregator: TelemetryAggregator): TelemetryAggregator {
  aggregators.push(aggregator);
  return aggregator;
}

afterEach(() => {
  while (aggregators.length > 0) {
    const aggregator = aggregators.pop();
    aggregator?.dispose();
  }
});

describe('TelemetryAggregator per-field merge', () => {
  it('merges distinct fields from two adapters on the same node with provenance', () => {
    const aggregator = trackAggregator(createAggregator());
    const adapterA = new RecordingAdapter('adapter-a');
    const adapterB = new RecordingAdapter('adapter-b');
    aggregator.register(adapterA);
    aggregator.register(adapterB);

    adapterA.emit({
      nodes: [
        {
          nodeId: 'node-1',
          status: 'healthy',
          cpu: 41.5,
          metadata: { region: 'eu-west' },
          sourceId: 'adapter-a',
          origin: 'measured',
          timestamp: 1000,
        },
      ],
    });

    adapterB.emit({
      nodes: [
        {
          nodeId: 'node-1',
          latencyMs: 23,
          metadata: { zone: 'dmz' },
          sourceId: 'adapter-b',
          origin: 'derived',
          timestamp: 2000,
        },
      ],
    });

    const state = requireValue(aggregator.getNodeState('node-1'), 'merged node state');

    expect(state.status).toEqual({
      value: 'healthy',
      sourceId: 'adapter-a',
      origin: 'measured',
      timestamp: 1000,
    });
    expect(state.cpu).toEqual({
      value: 41.5,
      sourceId: 'adapter-a',
      origin: 'measured',
      timestamp: 1000,
    });
    expect(state.latencyMs).toEqual({
      value: 23,
      sourceId: 'adapter-b',
      origin: 'derived',
      timestamp: 2000,
    });
    expect(state.metadata.region).toEqual({
      value: 'eu-west',
      sourceId: 'adapter-a',
      origin: 'measured',
      timestamp: 1000,
    });
    expect(state.metadata.zone).toEqual({
      value: 'dmz',
      sourceId: 'adapter-b',
      origin: 'derived',
      timestamp: 2000,
    });
    expect(state.lastUpdated).toBe(2000);
  });

  it('lets a later adapter overwrite a field it owns without touching sibling fields', () => {
    const aggregator = trackAggregator(createAggregator());
    const adapterA = new RecordingAdapter('adapter-a');
    const adapterB = new RecordingAdapter('adapter-b');
    aggregator.register(adapterA);
    aggregator.register(adapterB);

    adapterA.emit({
      nodes: [
        { nodeId: 'node-2', cpu: 10, sourceId: 'adapter-a', origin: 'measured', timestamp: 1000 },
      ],
    });
    adapterB.emit({
      nodes: [
        {
          nodeId: 'node-2',
          cpu: 80,
          latencyMs: 5,
          sourceId: 'adapter-b',
          origin: 'measured',
          timestamp: 3000,
        },
      ],
    });

    const state = requireValue(aggregator.getNodeState('node-2'), 'overwritten node state');
    expect(state.cpu?.value).toBe(80);
    expect(state.cpu?.sourceId).toBe('adapter-b');
    expect(state.latencyMs?.value).toBe(5);
    expect(state.lastUpdated).toBe(3000);
  });
});

describe('TelemetryAggregator incident locks', () => {
  it('locks simulated fields until clearIncident and then accepts healthy telemetry again', () => {
    const aggregator = trackAggregator(createAggregator());
    const healthy = new RecordingAdapter('healthy-adapter');
    aggregator.register(healthy);

    healthy.emit({
      nodes: [
        {
          nodeId: 'app-01',
          status: 'healthy',
          cpu: 12,
          latencyMs: 4,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 1000,
        },
        {
          nodeId: 'lb-01',
          status: 'healthy',
          cpu: 15,
          latencyMs: 6,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 1000,
        },
      ],
      edges: [
        {
          edgeId: 'e-cf-lb',
          errorRate: 0.01,
          blockedRps: 0,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 1000,
        },
      ],
    });

    aggregator.triggerIncident(60_000);
    expect(aggregator.isIncidentActive()).toBe(true);

    const appAfterTrigger = requireValue(aggregator.getNodeState('app-01'), 'incident app state');
    expect(appAfterTrigger.status).toEqual({
      value: 'down',
      sourceId: 'incident-simulator',
      origin: 'simulated',
      timestamp: expect.any(Number),
    });
    expect(appAfterTrigger.cpu?.value).toBe(97);
    expect(appAfterTrigger.latencyMs?.value).toBe(890);
    expect(appAfterTrigger.metadata.incident?.value).toBe('502 Bad Gateway Spike');
    expect(appAfterTrigger.metadata.incident?.origin).toBe('simulated');

    const edgeAfterTrigger = requireValue(
      aggregator.getEdgeState('e-cf-lb'),
      'incident edge state',
    );
    expect(edgeAfterTrigger.errorRate?.origin).toBe('simulated');
    expect(edgeAfterTrigger.errorRate?.sourceId).toBe('incident-simulator');

    // A healthy adapter tick during the incident must not wash the failure away.
    healthy.emit({
      nodes: [
        {
          nodeId: 'app-01',
          status: 'healthy',
          cpu: 12,
          latencyMs: 4,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 2000,
        },
        {
          nodeId: 'lb-01',
          status: 'healthy',
          cpu: 15,
          latencyMs: 6,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 2000,
        },
      ],
      edges: [
        {
          edgeId: 'e-cf-lb',
          errorRate: 0.01,
          blockedRps: 0,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 2000,
        },
      ],
    });

    const lockedAppState = requireValue(aggregator.getNodeState('app-01'), 'locked app state');
    expect(lockedAppState.status?.value).toBe('down');
    expect(lockedAppState.status?.origin).toBe('simulated');
    expect(lockedAppState.cpu?.value).toBe(97);
    expect(lockedAppState.latencyMs?.value).toBe(890);
    expect(lockedAppState.metadata.incident?.value).toBe('502 Bad Gateway Spike');

    const lockedEdge = requireValue(aggregator.getEdgeState('e-cf-lb'), 'locked edge state');
    expect(lockedEdge.errorRate?.origin).toBe('simulated');

    aggregator.clearIncident();
    expect(aggregator.isIncidentActive()).toBe(false);

    const clearedAppState = requireValue(aggregator.getNodeState('app-01'), 'cleared app state');
    expect(clearedAppState.metadata.incident).toBeUndefined();

    healthy.emit({
      nodes: [
        {
          nodeId: 'app-01',
          status: 'healthy',
          cpu: 12,
          latencyMs: 4,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 3000,
        },
      ],
      edges: [
        {
          edgeId: 'e-cf-lb',
          errorRate: 0.01,
          blockedRps: 0,
          sourceId: 'healthy-adapter',
          origin: 'measured',
          timestamp: 3000,
        },
      ],
    });

    const recoveredAppState = requireValue(
      aggregator.getNodeState('app-01'),
      'recovered app state',
    );
    expect(recoveredAppState.status?.value).toBe('healthy');
    expect(recoveredAppState.status?.origin).toBe('measured');
    expect(recoveredAppState.cpu?.value).toBe(12);
    expect(recoveredAppState.latencyMs?.value).toBe(4);

    const recoveredEdge = requireValue(aggregator.getEdgeState('e-cf-lb'), 'recovered edge state');
    expect(recoveredEdge.errorRate?.origin).toBe('measured');
    expect(recoveredEdge.errorRate?.value).toBe(0.01);
  });
});

describe('TelemetryAggregator clearData', () => {
  it('wipes nodes, edges, incident locks and emits a clean snapshot', () => {
    const aggregator = trackAggregator(createAggregator());
    const adapter = new RecordingAdapter('live-adapter');
    aggregator.register(adapter);

    adapter.emit({
      nodes: [
        {
          nodeId: 'node-a',
          status: 'healthy',
          cpu: 30,
          sourceId: 'live-adapter',
          origin: 'measured',
          timestamp: 1000,
        },
        {
          nodeId: 'app-01',
          status: 'healthy',
          cpu: 20,
          sourceId: 'live-adapter',
          origin: 'measured',
          timestamp: 1000,
        },
      ],
      edges: [
        {
          edgeId: 'edge-a-b',
          rps: 120,
          errorRate: 0.02,
          sourceId: 'live-adapter',
          origin: 'measured',
          timestamp: 1000,
        },
      ],
    });

    aggregator.triggerIncident(60_000);
    expect(aggregator.isIncidentActive()).toBe(true);

    const snapshots: TelemetrySnapshot[] = [];
    const unsubscribe = aggregator.subscribeSnapshot((snapshot) => {
      snapshots.push(snapshot);
    }, 0);

    aggregator.clearData();

    expect(aggregator.isIncidentActive()).toBe(false);
    expect(aggregator.getNodeState('node-a')).toBeUndefined();
    expect(aggregator.getNodeState('app-01')).toBeUndefined();
    expect(aggregator.getEdgeState('edge-a-b')).toBeUndefined();

    const cleanSnapshot = snapshots[snapshots.length - 1];
    if (!cleanSnapshot) throw new Error('Expected a snapshot after clearData');
    expect(cleanSnapshot.nodes).toEqual({});
    expect(cleanSnapshot.edges).toEqual({});
    expect(cleanSnapshot.incidentActive).toBe(false);

    const directSnapshot = aggregator.getSnapshot();
    expect(directSnapshot.nodes).toEqual({});
    expect(directSnapshot.edges).toEqual({});
    expect(directSnapshot.incidentActive).toBe(false);

    // Locks are gone: a fresh healthy update for the previously locked node wins.
    adapter.emit({
      nodes: [
        {
          nodeId: 'app-01',
          status: 'healthy',
          cpu: 20,
          sourceId: 'live-adapter',
          origin: 'measured',
          timestamp: 9000,
        },
      ],
    });
    const reloaded = requireValue(aggregator.getNodeState('app-01'), 'reloaded app state');
    expect(reloaded.status?.value).toBe('healthy');
    expect(reloaded.status?.origin).toBe('measured');
    expect(reloaded.metadata.incident).toBeUndefined();

    unsubscribe();
  });
});
