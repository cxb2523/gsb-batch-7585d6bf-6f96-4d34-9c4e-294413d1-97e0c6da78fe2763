import type { CmsState } from './types';
import type { TopologyEdge, TopologyGroup, TopologyNode } from '../telemetry/types';

/**
 * Public, read-only showcase dataset served to anonymous visitors when the
 * public demo mode is enabled. It is intentionally rich: every node type,
 * every link layer, all four category dimensions, projects and runbooks, so
 * the 3D isometric view, the 2D CAD editor and the docs portal can all be
 * explored without ever touching a real deployment database.
 */

const DEMO_UPDATED_AT = '2026-11-28T00:00:00.000Z';

const GROUPS: TopologyGroup[] = [
  {
    id: 'edge-zone',
    label: 'EDGE & WAF',
    color: '#38BDF8',
    bounds: [-16, -6, 5, 12],
    categoryIds: ['env-production', 'prov-edge', 'svc-edge'],
    description: 'Anycast entry, TLS termination, WAF and global load balancing',
  },
  {
    id: 'compute-zone',
    label: 'COMPUTE MESH',
    color: '#34D399',
    bounds: [-10, -6, 8, 12],
    categoryIds: ['env-production', 'prov-cloud', 'svc-compute'],
    description: 'SSR frontends, core API workers and the search service mesh',
  },
  {
    id: 'data-zone',
    label: 'DATA & CACHE',
    color: '#A78BFA',
    bounds: [0, -6, 7, 12],
    categoryIds: ['env-production', 'prov-bare-metal', 'svc-database'],
    description: 'Primary/replica SQL cluster and sharded session cache',
  },
  {
    id: 'media-zone',
    label: 'MEDIA & AI PIPELINE',
    color: '#F59E0B',
    bounds: [9, -6, 8, 12],
    categoryIds: ['env-production', 'prov-cloud', 'svc-storage'],
    description: 'Origin/archive blob stores and the transcoding worker',
  },
];

const NODES: TopologyNode[] = [
  {
    id: 'net-anycast',
    label: 'ANYCAST-EDGE',
    type: 'internet',
    groupId: 'edge-zone',
    position: [-14, -4],
    ip: '203.0.113.10',
    hostname: 'anycast.isopulse.demo',
    categoryIds: ['env-production', 'prov-edge', 'svc-edge', 'gen-linux'],
    projectIds: ['proj-storefront', 'proj-media'],
    docsMarkdown:
      '## Anycast Entry\n\n- Advertises the demo service from **12 PoPs** over BGP\n- Terminates TLS 1.3 with automatic certificate rotation\n- Health probe: `GET /healthz` every `5s`\n\n> Synthetic demo endpoint only. No production traffic is present.',
    links: [
      { label: 'Edge Telemetry Board', url: 'https://example.com/dashboards/edge' },
      { label: 'BGP Looking Glass', url: 'https://example.com/looking-glass' },
    ],
  },
  {
    id: 'edge-waf',
    label: 'WAF-SHIELD',
    type: 'cdn',
    groupId: 'edge-zone',
    position: [-14, 0],
    ip: '198.51.100.24',
    hostname: 'waf.edge.isopulse.demo',
    categoryIds: ['env-production', 'prov-edge', 'svc-edge', 'gen-observability'],
    projectIds: ['proj-storefront'],
    docsMarkdown:
      '## Managed WAF\n\n- OWASP core ruleset plus custom checkout rules\n- Rate limiting: `1200 req/min` per client IP\n- Bot score threshold `30` for `/api/checkout`\n\n### Blocked Volume (demo)\n| Window | Blocked |\n| :--- | ---: |\n| 1m | 412 |\n| 1h | 18 402 |',
    links: [{ label: 'WAF Rule Set', url: 'https://example.com/waf/rules' }],
  },
  {
    id: 'edge-cdn',
    label: 'CDN-STATIC',
    type: 'cdn',
    groupId: 'edge-zone',
    position: [-14, 4],
    ip: '198.51.100.51',
    hostname: 'cdn.static.isopulse.demo',
    categoryIds: ['env-production', 'prov-edge', 'svc-edge'],
    projectIds: ['proj-storefront', 'proj-media'],
    docsMarkdown:
      '## Static Asset CDN\n\n- Immutable asset cache with `stale-while-revalidate=86400`\n- Brotli + zstd compression at the edge\n- Purges fan out to all PoPs in under `2s`',
    links: [{ label: 'Cache Analytics', url: 'https://example.com/dashboards/cache' }],
  },
  {
    id: 'edge-lb',
    label: 'LB-GLOBAL',
    type: 'lb',
    groupId: 'edge-zone',
    position: [-12, 0],
    ip: '198.51.100.77',
    hostname: 'lb.global.isopulse.demo',
    categoryIds: ['env-production', 'prov-edge', 'svc-lb'],
    projectIds: ['proj-storefront', 'proj-telemetry'],
    docsMarkdown:
      '## Global Load Balancer\n\n- Active/active steering across two compute regions\n- Passive health checks on `/healthz` with `10s` failover\n- Weighted canary: `95 / 5` between `mesh-api` and `mesh-canary`',
    links: [{ label: 'LB Pool Status', url: 'https://example.com/lb/pools' }],
  },
  {
    id: 'mesh-storefront',
    label: 'SSR-STOREFRONT',
    type: 'frontend',
    groupId: 'compute-zone',
    position: [-8, -4],
    ip: '10.40.1.11',
    hostname: 'storefront.compute.demo',
    categoryIds: ['env-production', 'prov-cloud', 'svc-frontend'],
    projectIds: ['proj-storefront'],
    docsMarkdown:
      '## Storefront SSR\n\n- Server-rendered catalog with streaming hydration\n- Renders in `38ms` p50 / `124ms` p99 on the demo dataset\n- Reads catalog cache from `CACHE-SESSIONS` and media from `BLOB-ORIGIN`',
    links: [{ label: 'Web Vitals', url: 'https://example.com/dashboards/web-vitals' }],
  },
  {
    id: 'mesh-docs',
    label: 'SSR-DOCS',
    type: 'frontend',
    groupId: 'compute-zone',
    position: [-8, 4],
    ip: '10.40.1.12',
    hostname: 'docs.compute.demo',
    categoryIds: ['env-production', 'prov-cloud', 'svc-frontend', 'gen-observability'],
    projectIds: ['proj-telemetry'],
    docsMarkdown:
      '## Documentation Portal\n\n- Serves the Markdown runbooks and topology guides\n- Pre-renders every page at build time, revalidates on save\n- Ships per-page Open Graph metadata',
  },
  {
    id: 'mesh-api',
    label: 'API-CORE',
    type: 'server',
    groupId: 'compute-zone',
    position: [-4, -4],
    ip: '10.40.2.21',
    hostname: 'api-core.compute.demo',
    categoryIds: ['env-production', 'prov-cloud', 'svc-compute', 'gen-kubernetes'],
    projectIds: ['proj-storefront', 'proj-telemetry'],
    docsMarkdown:
      '## Core API Workers\n\n- 8 replicas behind the global load balancer\n- Connection pools: `32` SQL, `64` cache\n- Emits OpenTelemetry traces to the telemetry ingestion mesh\n\n```bash\nkubectl -n demo rollout status deploy/api-core\n```',
    links: [{ label: 'API Traces', url: 'https://example.com/traces/api-core' }],
  },
  {
    id: 'mesh-canary',
    label: 'API-CANARY',
    type: 'server',
    groupId: 'compute-zone',
    position: [-4, 0],
    ip: '10.40.2.22',
    hostname: 'api-canary.compute.demo',
    categoryIds: ['env-staging', 'prov-cloud', 'svc-compute', 'gen-kubernetes'],
    projectIds: ['proj-storefront'],
    docsMarkdown:
      '## Canary API\n\n- Receives `5%` of storefront traffic\n- Auto-promotes after `30m` below a `0.5%` error budget burn\n- Mirrors writes to the primary database before committing',
  },
  {
    id: 'mesh-search',
    label: 'SEARCH-NODE',
    type: 'server',
    groupId: 'compute-zone',
    position: [-4, 4],
    ip: '10.40.2.31',
    hostname: 'search.compute.demo',
    categoryIds: ['env-production', 'prov-cloud', 'svc-compute'],
    projectIds: ['proj-storefront', 'proj-telemetry'],
    docsMarkdown:
      '## Search Service\n\n- Hybrid lexical + vector search over the catalog\n- Index refreshed every `60s` from the cache layer\n- Circuit breaker trips at `250ms` upstream latency',
  },
  {
    id: 'data-primary',
    label: 'SQL-PRIMARY',
    type: 'db',
    groupId: 'data-zone',
    position: [2, -4],
    ip: '10.60.4.10',
    hostname: 'sql-primary.data.demo',
    categoryIds: ['env-production', 'prov-bare-metal', 'svc-database'],
    projectIds: ['proj-storefront', 'proj-telemetry'],
    docsMarkdown:
      '## Primary SQL Cluster\n\n- PostgreSQL-compatible engine with synchronous WAL replication\n- Point-in-time recovery window: `7 days`\n- Nightly logical backups to `BLOB-ARCHIVE`\n\n> Demo storage is synthetic and resets on redeploy.',
    links: [{ label: 'Database Metrics', url: 'https://example.com/dashboards/sql' }],
  },
  {
    id: 'data-replica',
    label: 'SQL-REPLICA',
    type: 'db',
    groupId: 'data-zone',
    position: [5, -4],
    ip: '10.60.4.11',
    hostname: 'sql-replica.data.demo',
    categoryIds: ['env-production', 'prov-bare-metal', 'svc-database'],
    projectIds: ['proj-telemetry'],
    docsMarkdown:
      '## Read Replica\n\n- Serves analytics and long-running reporting queries\n- Streaming lag alert threshold: `2s`\n- Can be promoted automatically during failover drills',
  },
  {
    id: 'data-cache',
    label: 'CACHE-CATALOG',
    type: 'cache',
    groupId: 'data-zone',
    position: [2, 2],
    ip: '10.60.5.20',
    hostname: 'cache-catalog.data.demo',
    categoryIds: ['env-production', 'prov-bare-metal', 'svc-cache'],
    projectIds: ['proj-storefront'],
    docsMarkdown:
      '## Catalog Cache\n\n- 6-shard in-memory cluster with consistent hashing\n- Hit ratio target: `> 94%`\n- TTL jitter between `45s` and `90s` to avoid stampedes',
  },
  {
    id: 'data-sessions',
    label: 'CACHE-SESSIONS',
    type: 'cache',
    groupId: 'data-zone',
    position: [5, 2],
    ip: '10.60.5.21',
    hostname: 'cache-sessions.data.demo',
    categoryIds: ['env-production', 'prov-bare-metal', 'svc-cache'],
    projectIds: ['proj-storefront', 'proj-telemetry'],
    docsMarkdown:
      '## Session Cache\n\n- Stores cart, session and rate-limit counters\n- Replicated across two availability zones\n- Eviction policy: `allkeys-lru` with `512MB` per shard',
    links: [{ label: 'Cache Hit Ratio', url: 'https://example.com/dashboards/cache-hit' }],
  },
  {
    id: 'media-origin',
    label: 'BLOB-ORIGIN',
    type: 'storage',
    groupId: 'media-zone',
    position: [11, -4],
    ip: '10.80.6.10',
    hostname: 'blob-origin.media.demo',
    categoryIds: ['env-production', 'prov-cloud', 'svc-storage'],
    projectIds: ['proj-media', 'proj-storefront'],
    docsMarkdown:
      '## Origin Blob Store\n\n- Hot tier for product imagery and generated previews\n- Versioned objects with lifecycle rules after `30 days`\n- Signed URLs valid for `10 minutes`',
    links: [{ label: 'Storage Usage', url: 'https://example.com/dashboards/storage' }],
  },
  {
    id: 'media-transcoder',
    label: 'TRANSCODER-AI',
    type: 'server',
    groupId: 'media-zone',
    position: [13, 0],
    ip: '10.80.6.30',
    hostname: 'transcoder.media.demo',
    categoryIds: ['env-production', 'prov-cloud', 'svc-ai', 'gen-kubernetes'],
    projectIds: ['proj-media'],
    docsMarkdown:
      '## AI Transcoding Worker\n\n- GPU-backed job queue for image and short-video variants\n- Auto-scales from `0` to `12` workers on queue depth\n- Writes renditions to `BLOB-ORIGIN` and archives sources to `BLOB-ARCHIVE`\n\n### Pipeline stages\n1. Validate source object\n2. Generate AVIF / WebP renditions\n3. Tag with vision model metadata\n4. Emit completion event',
    links: [{ label: 'Queue Depth', url: 'https://example.com/dashboards/transcode' }],
  },
  {
    id: 'media-archive',
    label: 'BLOB-ARCHIVE',
    type: 'storage',
    groupId: 'media-zone',
    position: [11, 4],
    ip: '10.80.6.11',
    hostname: 'blob-archive.media.demo',
    categoryIds: ['env-staging', 'prov-cloud', 'svc-storage'],
    projectIds: ['proj-media', 'proj-telemetry'],
    docsMarkdown:
      '## Archive Blob Store\n\n- Cold tier for source masters and SQL logical backups\n- Object lock retention: `90 days`\n- Restore drills run weekly against `SQL-REPLICA`',
  },
];

const EDGES: TopologyEdge[] = [
  // Traffic layer (HTTP / service mesh)
  { id: 'e-anycast-waf', from: 'net-anycast', to: 'edge-waf' },
  { id: 'e-waf-cdn', from: 'edge-waf', to: 'edge-cdn' },
  { id: 'e-waf-lb', from: 'edge-waf', to: 'edge-lb' },
  { id: 'e-cdn-lb', from: 'edge-cdn', to: 'edge-lb' },
  { id: 'e-lb-storefront', from: 'edge-lb', to: 'mesh-storefront' },
  { id: 'e-lb-docs', from: 'edge-lb', to: 'mesh-docs' },
  { id: 'e-cdn-storefront', from: 'edge-cdn', to: 'mesh-storefront' },
  { id: 'e-storefront-api', from: 'mesh-storefront', to: 'mesh-api' },
  { id: 'e-docs-api', from: 'mesh-docs', to: 'mesh-api' },
  { id: 'e-api-canary', from: 'mesh-api', to: 'mesh-canary' },
  { id: 'e-canary-search', from: 'mesh-canary', to: 'mesh-search' },
  { id: 'e-api-transcoder', from: 'mesh-api', to: 'media-transcoder' },
  { id: 'e-search-transcoder', from: 'mesh-search', to: 'media-transcoder' },
  // Database layer (SQL + cache)
  { id: 'e-api-primary', from: 'mesh-api', to: 'data-primary' },
  { id: 'e-canary-primary', from: 'mesh-canary', to: 'data-primary' },
  { id: 'e-api-catalog', from: 'mesh-api', to: 'data-cache' },
  { id: 'e-canary-sessions', from: 'mesh-canary', to: 'data-sessions' },
  { id: 'e-primary-replica', from: 'data-primary', to: 'data-replica' },
  { id: 'e-search-catalog', from: 'mesh-search', to: 'data-cache' },
  // Storage layer (blob / object)
  { id: 'e-storefront-origin', from: 'mesh-storefront', to: 'media-origin' },
  { id: 'e-api-origin', from: 'mesh-api', to: 'media-origin' },
  { id: 'e-transcoder-origin', from: 'media-transcoder', to: 'media-origin' },
  { id: 'e-transcoder-archive', from: 'media-transcoder', to: 'media-archive' },
  { id: 'e-cdn-origin', from: 'edge-cdn', to: 'media-origin' },
];

export function createPublicDemoCmsState(): CmsState {
  return {
    version: 1,
    updatedAt: DEMO_UPDATED_AT,
    topology: structuredClone({ groups: GROUPS, nodes: NODES, edges: EDGES }),
    categories: [
      {
        id: 'env-production',
        name: 'Production',
        dimension: 'environment',
        color: '#34D399',
        description: 'Live customer-facing demo workloads',
      },
      {
        id: 'env-staging',
        name: 'Staging',
        dimension: 'environment',
        color: '#E5A00D',
        description: 'Canary, archive and pre-production surfaces',
      },
      {
        id: 'prov-edge',
        name: 'Edge Network',
        dimension: 'provider',
        color: '#38BDF8',
        description: 'Anycast, WAF and global load balancing',
      },
      {
        id: 'prov-cloud',
        name: 'Cloud Compute',
        dimension: 'provider',
        color: '#8F96A0',
        description: 'Managed compute and object storage',
      },
      {
        id: 'prov-bare-metal',
        name: 'Bare Metal',
        dimension: 'provider',
        color: '#A78BFA',
        description: 'Dedicated data-tier hardware',
      },
      {
        id: 'svc-edge',
        name: 'CDN / WAF',
        dimension: 'service',
        color: '#717882',
        description: 'Edge entry and request filtering',
      },
      {
        id: 'svc-lb',
        name: 'Load Balancer',
        dimension: 'service',
        color: '#717882',
        description: 'Global traffic steering',
      },
      {
        id: 'svc-frontend',
        name: 'Frontend SSR',
        dimension: 'service',
        color: '#717882',
        description: 'Server-rendered surfaces',
      },
      {
        id: 'svc-compute',
        name: 'Compute Mesh',
        dimension: 'service',
        color: '#717882',
        description: 'API and search workers',
      },
      {
        id: 'svc-database',
        name: 'SQL Cluster',
        dimension: 'service',
        color: '#717882',
        description: 'Relational primary and replica',
      },
      {
        id: 'svc-cache',
        name: 'Distributed Cache',
        dimension: 'service',
        color: '#717882',
        description: 'Catalog and session shards',
      },
      {
        id: 'svc-storage',
        name: 'Blob Storage',
        dimension: 'service',
        color: '#717882',
        description: 'Origin and archive object stores',
      },
      {
        id: 'svc-ai',
        name: 'AI Media Pipeline',
        dimension: 'service',
        color: '#717882',
        description: 'GPU transcoding and vision tagging',
      },
      {
        id: 'gen-linux',
        name: 'Linux 6.x',
        dimension: 'general',
        color: '#38BDF8',
        description: 'Operating system',
      },
      {
        id: 'gen-kubernetes',
        name: 'Kubernetes',
        dimension: 'general',
        color: '#60A5FA',
        description: 'Container orchestration',
      },
      {
        id: 'gen-observability',
        name: 'OpenTelemetry',
        dimension: 'general',
        color: '#F59E0B',
        description: 'Traces, metrics and logs',
      },
    ],
    projects: [
      {
        id: 'proj-storefront',
        name: 'Global Storefront',
        code: 'STOREFRONT',
        repoUrl: 'https://github.com/cuti27/isopulse',
        description:
          'Revenue-critical catalog and checkout experience served from the edge with a canary API tier.',
        categoryIds: ['env-production', 'prov-edge', 'prov-cloud', 'svc-frontend'],
        docsMarkdown:
          '# Global Storefront\n\nThe storefront is rendered at the edge and backed by the **Compute Mesh** and **Data & Cache** zones.\n\n## Request path\n1. `ANYCAST-EDGE` terminates TLS\n2. `WAF-SHIELD` filters malicious traffic\n3. `LB-GLOBAL` steers to `SSR-STOREFRONT`\n4. `API-CORE` reads catalog from `CACHE-CATALOG` and writes to `SQL-PRIMARY`\n\n## Performance targets\n| Metric | Target |\n| :--- | ---: |\n| p99 render | 250ms |\n| Cache hit ratio | 94% |\n| Checkout error rate | < 0.2% |\n\n> Demo dataset maintained by **Cuti27** for the public isoPulse showcase.',
        links: [
          { label: 'Storefront Dashboard', url: 'https://example.com/dashboards/storefront' },
          { label: 'Checkout Traces', url: 'https://example.com/traces/checkout' },
        ],
      },
      {
        id: 'proj-telemetry',
        name: 'Telemetry Ingestion Mesh',
        code: 'TELEMETRY',
        repoUrl: 'https://github.com/cuti27/isopulse',
        description:
          'Multi-source telemetry pipeline that aggregates node, edge and incident signals into a unified read model.',
        categoryIds: ['env-production', 'prov-cloud', 'prov-bare-metal', 'gen-observability'],
        docsMarkdown:
          '# Telemetry Ingestion Mesh\n\nCollects metrics from every node and edge in the topology and exposes a merged, source-attributed snapshot.\n\n## Pipeline\n- `SEARCH-NODE` and `API-CORE` emit OpenTelemetry batches\n- `SQL-PRIMARY` stores the incident timeline\n- `BLOB-ARCHIVE` retains raw batches for `90 days`\n\n## Source priority\n| Priority | Source |\n| ---: | :--- |\n| 1 | Synthetic traffic generator |\n| 2 | Health polling adapter |\n| 3 | Historical snapshot |\n\n```bash\ncurl -s /api/metrics | jq .incidentActive\n```',
        links: [
          { label: 'Unified Telemetry Snapshot', url: 'https://example.com/traces/mesh' },
          { label: 'SLO Burn Rate', url: 'https://example.com/dashboards/slo' },
        ],
      },
      {
        id: 'proj-media',
        name: 'Edge Media Pipeline',
        code: 'MEDIA',
        repoUrl: 'https://github.com/cuti27/isopulse',
        description:
          'AI-assisted transcoding pipeline that turns source masters into optimized edge-ready renditions.',
        categoryIds: ['env-production', 'env-staging', 'prov-cloud', 'svc-ai', 'svc-storage'],
        docsMarkdown:
          '# Edge Media Pipeline\n\nSources land in `BLOB-ORIGIN`, are transcoded by `TRANSCODER-AI`, and originals are locked in `BLOB-ARCHIVE`.\n\n## Variant matrix\n| Format | Max width | Quality |\n| :--- | ---: | ---: |\n| AVIF | 2048px | 55 |\n| WebP | 1600px | 72 |\n| JPEG fallback | 1200px | 80 |\n\n## Failure handling\n- Retries use exponential backoff up to `5` attempts\n- Poison jobs are parked in a dead-letter queue for `24h`\n- Cache purge fires only after the rendition is verified',
        links: [
          { label: 'Transcode Queue', url: 'https://example.com/dashboards/transcode' },
          { label: 'Rendition Gallery', url: 'https://example.com/media/gallery' },
        ],
      },
    ],
    pages: [
      {
        id: 'page-failover-runbook',
        title: 'Zero-Downtime Failover Runbook',
        summary:
          'Step-by-step procedure for promoting the SQL replica and shifting traffic without dropping requests.',
        categoryIds: ['env-production', 'prov-bare-metal', 'svc-database'],
        projectIds: ['proj-storefront', 'proj-telemetry'],
        nodeIds: ['edge-lb', 'mesh-api', 'mesh-canary', 'data-primary', 'data-replica'],
        docsMarkdown:
          '# Zero-Downtime Failover Runbook\n\n> This is a **demo runbook** shipped with the public dataset. Commands are illustrative.\n\n## Pre-flight checks\n- Confirm `SQL-REPLICA` streaming lag is below `2s`\n- Verify `API-CANARY` error rate is below `0.5%`\n- Announce the drill in the incident channel\n\n## Procedure\n1. Drain `API-CORE` connections through `LB-GLOBAL`\n2. Promote `SQL-REPLICA` to primary\n3. Repoint the API write pool\n4. Shift `100%` of traffic to the promoted cluster\n5. Keep the old primary in read-only mode for `15m`\n\n### Validation\n```bash\ncurl -s https://demo.example.com/healthz\n```\n\n| Check | Expected |\n| :--- | :--- |\n| Write latency | < 40ms |\n| Replica lag | < 1s |\n| Error rate | < 0.1% |',
        links: [{ label: 'Failover Drill Log', url: 'https://example.com/runbooks/failover' }],
        updatedAt: DEMO_UPDATED_AT,
      },
      {
        id: 'page-5xx-triage',
        title: '5xx Spike Triage Playbook',
        summary:
          'Triage ladder for distinguishing edge, load-balancer and application-origin error spikes.',
        categoryIds: ['env-production', 'prov-edge', 'svc-edge', 'svc-compute'],
        projectIds: ['proj-storefront'],
        nodeIds: ['edge-waf', 'edge-lb', 'mesh-storefront', 'mesh-api', 'mesh-canary'],
        docsMarkdown:
          '# 5xx Spike Triage Playbook\n\n## First 5 minutes\n1. Compare `WAF-SHIELD` blocked RPS against origin 5xx rate\n2. Check `LB-GLOBAL` pool health for `SSR-STOREFRONT`\n3. Inspect `API-CORE` saturation and recent deploys\n\n## Decision tree\n- **Edge 5xx only** — inspect WAF ruleset and TLS certificates\n- **LB 5xx** — check upstream health-check failures\n- **Origin 5xx** — roll back the canary or scale `API-CORE`\n\n## Escalation\n| Layer | Owner | SLA |\n| :--- | :--- | :--- |\n| Edge | Platform | 10m |\n| Compute | Application | 20m |\n| Data | Data Ops | 15m |',
        links: [{ label: 'Error Budget Board', url: 'https://example.com/dashboards/errors' }],
        updatedAt: DEMO_UPDATED_AT,
      },
      {
        id: 'page-cache-stampede',
        title: 'Redis Cache Stampede Mitigation',
        summary:
          'Techniques used by the demo catalog cache to survive cold-start and mass-expiry events.',
        categoryIds: ['env-production', 'prov-bare-metal', 'svc-cache'],
        projectIds: ['proj-storefront', 'proj-media'],
        nodeIds: ['data-cache', 'data-sessions', 'mesh-api', 'mesh-search'],
        docsMarkdown:
          '# Redis Cache Stampede Mitigation\n\n## Defenses in place\n- TTL jitter of `±25%` on every catalog key\n- Single-flight locks keyed by cache key\n- Probabilistic early refresh at `85%` of TTL\n- Request coalescing inside `API-CORE`\n\n## Recovery drill\n1. Flush one shard of `CACHE-CATALOG`\n2. Watch `API-CORE` p99 and SQL read QPS\n3. Confirm single-flight locks prevent duplicate rebuilds\n\n> Expected outcome: p99 stays below `300ms` with no SQL saturation.',
        links: [{ label: 'Cache Runbook Board', url: 'https://example.com/runbooks/cache' }],
        updatedAt: DEMO_UPDATED_AT,
      },
    ],
  };
}
