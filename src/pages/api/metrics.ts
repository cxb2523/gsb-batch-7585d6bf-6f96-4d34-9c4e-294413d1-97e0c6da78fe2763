import type { APIRoute } from 'astro';
import { readCmsState, shouldUsePublicDemoDb } from '../../core/cms/store';
import { createPublicDemoCmsState } from '../../core/cms/demo-seed';
import { collectLiveTelemetryBatch } from '../../core/telemetry/server';
import type {
  EdgeMetricUpdate,
  NodeMetricUpdate,
  TelemetryBatch,
  TopologySchema,
} from '../../core/telemetry/types';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

const SIMULATED_SOURCE_ID = 'isopulse-simulator';
/** Upper bound so the Docker HEALTHCHECK never blocks on slow active probes. */
const LIVE_TIMEOUT_MS = 3500;

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic pseudo-random value so simulated metrics stay stable within a tick. */
function seededUnit(seed: string, min: number, max: number): number {
  const fraction = (hashString(seed) % 10_000) / 10_000;
  return min + fraction * (max - min);
}

function buildSimulatedNodes(topology: TopologySchema, timestamp: number): NodeMetricUpdate[] {
  const tick = Math.floor(timestamp / 4000);

  return topology.nodes.map((node) => {
    const cpu = round(seededUnit(`${node.id}:${tick}:cpu`, 8, 92), 1);
    return {
      nodeId: node.id,
      status: cpu >= 85 ? 'degraded' : 'healthy',
      cpu,
      latencyMs: round(seededUnit(`${node.id}:${tick}:latency`, 0.6, 28), 1),
      metadata: {
        memPct: round(seededUnit(`${node.id}:${tick}:mem`, 18, 84), 1),
      },
      sourceId: SIMULATED_SOURCE_ID,
      origin: 'simulated',
      timestamp,
    };
  });
}

function buildSimulatedEdges(topology: TopologySchema, timestamp: number): EdgeMetricUpdate[] {
  const tick = Math.floor(timestamp / 4000);

  return topology.edges.map((edge) => ({
    edgeId: edge.id,
    rps: Math.round(seededUnit(`${edge.id}:${tick}:rps`, 12, 940)),
    errorRate: round(seededUnit(`${edge.id}:${tick}:errors`, 0.0002, 0.014), 4),
    sourceId: SIMULATED_SOURCE_ID,
    origin: 'simulated',
    timestamp,
  }));
}

/**
 * Fully synthetic demo batch. It never touches the instance database or the
 * live poller, so anonymous demo visitors cannot observe real telemetry.
 */
function buildSimulatedBatch(): TelemetryBatch & { origin: 'simulated' } {
  const generatedAt = Date.now();
  const { topology } = createPublicDemoCmsState();

  return {
    nodes: buildSimulatedNodes(topology, generatedAt),
    edges: buildSimulatedEdges(topology, generatedAt),
    mode: 'simulate',
    origin: 'simulated',
    generatedAt,
  };
}

function jsonResponse(payload: unknown, mode: 'demo' | 'live'): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      ...JSON_HEADERS,
      'X-IsoPulse-Telemetry-Mode': mode,
    },
  });
}

/**
 * Server-side telemetry proxy.
 *
 * Strict RGPD/security isolation: when the request resolves to the public demo
 * dataset (anonymous demo visitor, `?mode=simulate`, or a private instance
 * without a session) this handler returns guaranteed-synthetic metrics and
 * never invokes the live poller. Only authenticated real-instance traffic can
 * reach `collectLiveTelemetryBatch`, so real node and edge identities never
 * leak into the public showcase.
 *
 * The endpoint always answers 200 quickly because the Docker HEALTHCHECK uses
 * it, even when auth is enabled.
 */
export const GET: APIRoute = async ({ locals, url }) => {
  const useDemo = shouldUsePublicDemoDb(locals.authEnabled, locals.user);
  const requestedMode = url.searchParams.get('mode');
  const isolatedDemo =
    useDemo ||
    requestedMode === 'simulate' ||
    (locals.authEnabled && !locals.publicRead && !locals.user);

  if (isolatedDemo) {
    return jsonResponse(buildSimulatedBatch(), 'demo');
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  try {
    const cms = await readCmsState({ demo: false });
    const batch = await Promise.race([
      collectLiveTelemetryBatch(cms.topology),
      new Promise<null>((resolve) => {
        timeoutHandle = setTimeout(() => resolve(null), LIVE_TIMEOUT_MS);
      }),
    ]);

    if (batch === null) {
      return jsonResponse({ nodes: [], edges: [], mode: 'live', generatedAt: Date.now() }, 'live');
    }
    return jsonResponse(batch, 'live');
  } catch {
    // Health checks must not fail because a probe or the database hiccuped.
    return jsonResponse({ nodes: [], edges: [], mode: 'live', generatedAt: Date.now() }, 'live');
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
};
