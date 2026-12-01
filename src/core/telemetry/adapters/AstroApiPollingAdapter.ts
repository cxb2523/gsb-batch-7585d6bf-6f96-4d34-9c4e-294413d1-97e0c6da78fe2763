import type {
  EdgeMetricUpdate,
  NodeMetricUpdate,
  TelemetryAdapter,
  TelemetryBatch,
  TelemetryListener,
} from '../types';

const SOURCE_ID = 'astro-api-db-cache';
const POLL_INTERVAL_MS = 3000;
const DEFAULT_ENDPOINT = '/api/metrics';

export interface AstroApiPollingAdapterOptions {
  id?: string;
  name?: string;
  description?: string;
  intervalMs?: number;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function isTelemetryBatch(value: unknown): value is TelemetryBatch {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as TelemetryBatch;
  return (
    (candidate.nodes === undefined || Array.isArray(candidate.nodes)) &&
    (candidate.edges === undefined || Array.isArray(candidate.edges))
  );
}

/** Copies an update field-by-field so the server-reported origin is preserved. */
function preserveNodeOrigin(update: NodeMetricUpdate): NodeMetricUpdate {
  return {
    nodeId: update.nodeId,
    status: update.status,
    cpu: update.cpu,
    latencyMs: update.latencyMs,
    metadata: update.metadata,
    sourceId: update.sourceId,
    origin: update.origin,
    timestamp: update.timestamp,
  };
}

/** Copies an update field-by-field so the server-reported origin is preserved. */
function preserveEdgeOrigin(update: EdgeMetricUpdate): EdgeMetricUpdate {
  return {
    edgeId: update.edgeId,
    rps: update.rps,
    errorRate: update.errorRate,
    blockedRps: update.blockedRps,
    sourceId: update.sourceId,
    origin: update.origin,
    timestamp: update.timestamp,
  };
}

/**
 * Polls the server-side `/api/metrics` proxy, which owns database and cache
 * telemetry (and any privileged credentials needed to collect it). Requests are
 * aborted on stop so a slow backend never leaks a timer or an in-flight fetch.
 */
export class AstroApiPollingAdapter implements TelemetryAdapter {
  readonly id: string;
  readonly name: string;
  readonly description: string;

  private endpoint: string;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private controller: AbortController | null = null;
  private readonly listeners = new Set<TelemetryListener>();

  constructor(endpoint: string = DEFAULT_ENDPOINT, options: AstroApiPollingAdapterOptions = {}) {
    this.endpoint = endpoint;
    this.intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
    this.id = options.id ?? SOURCE_ID;
    this.name = options.name ?? 'Astro API Proxy (DB/Cache)';
    this.description =
      options.description ?? `Server GET ${endpoint} (${(this.intervalMs / 1000).toFixed(1)}s)`;
  }

  get isRunning(): boolean {
    return this.timer !== null;
  }

  setEndpoint(nextEndpoint: string): void {
    if (nextEndpoint === this.endpoint) return;
    this.endpoint = nextEndpoint;

    if (this.isRunning) {
      // Drop the in-flight request from the previous endpoint; the next tick
      // (or the immediate poll below) reads the new one.
      this.controller?.abort();
      this.controller = null;
      void this.poll();
    }
  }

  start(): void {
    if (this.isRunning) return;

    this.timer = setInterval(() => {
      void this.poll();
    }, this.intervalMs);
    void this.poll();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.controller !== null) {
      this.controller.abort();
      this.controller = null;
    }
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private resolveEndpoint(): string {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return new URL(this.endpoint, window.location.origin).toString();
    }
    return this.endpoint;
  }

  private async poll(): Promise<void> {
    if (!this.isRunning || this.controller !== null) return;

    const controller = new AbortController();
    this.controller = controller;

    try {
      const response = await fetch(this.resolveEndpoint(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) return;

      const payload: unknown = await response.json();
      if (!isTelemetryBatch(payload)) return;

      const batch: TelemetryBatch = {
        // Explicit copy preserves the server-reported `origin` (measured/
        // derived/heartbeat/simulated) for the inspector provenance badges.
        nodes: payload.nodes?.map(preserveNodeOrigin),
        edges: payload.edges?.map(preserveEdgeOrigin),
      };

      if (controller.signal.aborted) return;

      for (const listener of this.listeners) {
        listener(batch);
      }
    } catch (error) {
      // Aborts are expected on stop(); any other transport/JSON failure is
      // swallowed so a flaky backend never crashes the telemetry loop.
      if (!isAbortError(error)) {
        // Intentionally silent: the HUD keeps the last known values.
      }
    } finally {
      if (this.controller === controller) {
        this.controller = null;
      }
    }
  }
}
