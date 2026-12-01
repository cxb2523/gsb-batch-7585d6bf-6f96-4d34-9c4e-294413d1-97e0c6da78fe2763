import type { TelemetryAdapter, TelemetryBatch, TelemetryListener } from '../types';

const SOURCE_ID = 'mock-edge-waf';
const EMIT_INTERVAL_MS = 1500;

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Simulates Cloudflare edge/WAF traffic: aggregated RPS, 5xx rate and WAF blocks
 * for the public ingress path. Values follow a nominal random walk per tick.
 */
export class MockEdgeTrafficAdapter implements TelemetryAdapter {
  readonly id = SOURCE_ID;
  readonly name = 'Cloudflare Edge / WAF';
  readonly description = 'Edge RPS, 5xx & WAF blocks (1.5s)';

  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<TelemetryListener>();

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

    const blockedRps = Math.round(randomBetween(12, 48));
    const batch: TelemetryBatch = {
      nodes: [
        {
          nodeId: 'cf-edge',
          metadata: {
            edgePop: 'MAD-01',
            wafBlockedRps: blockedRps,
            tlsVersion: 'TLS 1.3',
          },
          sourceId: SOURCE_ID,
          timestamp,
        },
      ],
      edges: [
        {
          edgeId: 'e-cf-lb',
          rps: Math.round(randomBetween(420, 680)),
          errorRate: round(randomBetween(0.002, 0.018), 4),
          blockedRps,
          sourceId: SOURCE_ID,
          timestamp,
        },
        {
          edgeId: 'e-lb-app1',
          rps: Math.round(randomBetween(200, 340)),
          errorRate: round(randomBetween(0.002, 0.015), 4),
          blockedRps: 0,
          sourceId: SOURCE_ID,
          timestamp,
        },
        {
          edgeId: 'e-lb-app2',
          rps: Math.round(randomBetween(200, 340)),
          errorRate: round(randomBetween(0.002, 0.015), 4),
          blockedRps: 0,
          sourceId: SOURCE_ID,
          timestamp,
        },
      ],
    };

    for (const listener of this.listeners) {
      listener(batch);
    }
  }
}
