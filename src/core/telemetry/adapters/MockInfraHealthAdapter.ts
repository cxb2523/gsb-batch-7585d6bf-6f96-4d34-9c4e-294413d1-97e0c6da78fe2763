import type {
  NodeMetricUpdate,
  NodeStatus,
  TelemetryAdapter,
  TelemetryBatch,
  TelemetryListener,
} from '../types';

const SOURCE_ID = 'mock-infra-health';
const EMIT_INTERVAL_MS = 2000;

interface NodeProfile {
  zone: string;
  cpuMin: number;
  cpuMax: number;
  /** Node latency range; omitted for db/cache which are owned by the API adapter. */
  latencyMin?: number;
  latencyMax?: number;
  uptimeHours: number;
}

const NODE_PROFILES: Record<string, NodeProfile> = {
  'cf-edge': {
    zone: 'MAD-EDGE',
    cpuMin: 18,
    cpuMax: 35,
    latencyMin: 2,
    latencyMax: 9,
    uptimeHours: 4380,
  },
  'lb-01': {
    zone: 'MAD-DMZ',
    cpuMin: 22,
    cpuMax: 40,
    latencyMin: 3,
    latencyMax: 12,
    uptimeHours: 2910,
  },
  'app-01': {
    zone: 'MAD-CORE-A',
    cpuMin: 30,
    cpuMax: 55,
    latencyMin: 18,
    latencyMax: 45,
    uptimeHours: 1276,
  },
  'app-02': {
    zone: 'MAD-CORE-B',
    cpuMin: 28,
    cpuMax: 52,
    latencyMin: 18,
    latencyMax: 45,
    uptimeHours: 1204,
  },
  'pg-primary': {
    zone: 'MAD-CORE-DB',
    cpuMin: 35,
    cpuMax: 60,
    uptimeHours: 8620,
  },
  'redis-01': {
    zone: 'MAD-CORE-CACHE',
    cpuMin: 12,
    cpuMax: 28,
    uptimeHours: 3110,
  },
};

const SPIKE_CHANCE = 0.05;

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Simulates a Prometheus node-exporter scrape: status, CPU and application-layer
 * latency for every topology node. Database and cache latency are intentionally
 * omitted so the Astro API adapter can contribute them on the same node, which
 * demonstrates field-level multi-source merging in the inspector.
 */
export class MockInfraHealthAdapter implements TelemetryAdapter {
  readonly id = SOURCE_ID;
  readonly name = 'Prometheus Infra Health';
  readonly description = 'Node status, CPU & latency (2.0s)';

  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<TelemetryListener>();
  private readonly startedAt = Date.now();

  get isRunning(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.isRunning) return;

    this.emit();
    this.timer = setInterval(() => this.emit(), EMIT_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const timestamp = Date.now();
    const elapsedHours = (timestamp - this.startedAt) / 3_600_000;

    const nodes: NodeMetricUpdate[] = Object.entries(NODE_PROFILES).map(([nodeId, profile]) => {
      const spike = Math.random() < SPIKE_CHANCE;
      const cpu = spike ? randomBetween(78, 96) : randomBetween(profile.cpuMin, profile.cpuMax);
      const status: NodeStatus = spike ? 'degraded' : 'healthy';

      const update: NodeMetricUpdate = {
        nodeId,
        status,
        cpu: round(cpu, 1),
        metadata: {
          zone: profile.zone,
          uptimeHours: round(profile.uptimeHours + elapsedHours, 1),
        },
        sourceId: SOURCE_ID,
        timestamp,
      };

      if (profile.latencyMin !== undefined && profile.latencyMax !== undefined) {
        update.latencyMs = round(
          spike ? randomBetween(120, 340) : randomBetween(profile.latencyMin, profile.latencyMax),
          1,
        );
      }

      return update;
    });

    const batch: TelemetryBatch = { nodes };

    for (const listener of this.listeners) {
      listener(batch);
    }
  }
}
