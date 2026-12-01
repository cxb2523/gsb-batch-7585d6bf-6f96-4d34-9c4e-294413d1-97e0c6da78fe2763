import { eq } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { recordAudit, type AuthUser } from '../auth';
import { getDb, getDemoDb } from '../db';
import { cmsDocuments } from '../db/schema';
import { createPublicDemoCmsState } from './demo-seed';
import type { CmsState, LayoutPositionsPatch } from './types';

const DEFAULT_DOC_ID = 'default';
const DEMO_DOC_ID = 'demo';

/**
 * Anonymous visitors get the isolated showcase dataset only when public demo
 * mode is enabled and auth is enforcing a session. Authenticated users always
 * read the real instance database, as does every non-public deployment.
 */
export function shouldUsePublicDemoDb(authEnabled: boolean, user: AuthUser | null): boolean {
  const publicDemoEnabled =
    process.env.ISOPULSE_PUBLIC_LANDING === 'true' || process.env.ISOPULSE_PUBLIC_DEMO === 'true';
  return publicDemoEnabled && authEnabled && user === null;
}

function resolveDataFile(): string {
  const custom = process.env.ISOPULSE_DATA_FILE;
  if (custom && custom.trim().length > 0) {
    return path.resolve(custom.trim());
  }
  return path.resolve(process.cwd(), 'data', 'cms-state.json');
}

export function createDefaultCmsState(): CmsState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    categories: [
      {
        id: 'env-prod',
        name: 'Production',
        dimension: 'environment',
        color: '#34D399',
        description: 'Live customer-facing workloads',
      },
      {
        id: 'env-dev',
        name: 'Development',
        dimension: 'environment',
        color: '#E5A00D',
        description: 'Pre-production and QA workloads',
      },
      {
        id: 'prov-cloudflare',
        name: 'Cloudflare',
        dimension: 'provider',
        color: '#8F96A0',
        description: 'Edge CDN, WAF and Global Load Balancing',
      },
      {
        id: 'prov-azure',
        name: 'Azure',
        dimension: 'provider',
        color: '#8F96A0',
        description: 'Azure Blob Storage and cloud services',
      },
      {
        id: 'prov-onprem',
        name: 'Core Cluster',
        dimension: 'provider',
        color: '#8F96A0',
        description: 'Primary compute & data cluster',
      },
      { id: 'svc-cdn', name: 'CDN / WAF', dimension: 'service', color: '#717882' },
      { id: 'svc-lb', name: 'Load Balancer', dimension: 'service', color: '#717882' },
      { id: 'svc-frontend', name: 'Frontend', dimension: 'service', color: '#717882' },
      { id: 'svc-backend', name: 'App Server', dimension: 'service', color: '#717882' },
      { id: 'svc-cache', name: 'Distributed Cache', dimension: 'service', color: '#717882' },
      { id: 'svc-db', name: 'Database', dimension: 'service', color: '#717882' },
      { id: 'svc-storage', name: 'Blob Storage', dimension: 'service', color: '#717882' },
      {
        id: 'gen-ubuntu',
        name: 'Ubuntu 24.04 LTS',
        dimension: 'general',
        color: '#38BDF8',
        description: 'Operating system',
      },
      {
        id: 'gen-docker',
        name: 'Docker',
        dimension: 'general',
        color: '#60A5FA',
        description: 'Container runtime',
      },
    ],
    projects: [
      {
        id: 'proj-ecommerce',
        name: 'E-Commerce Storefront',
        code: 'ECOM-WEB',
        repoUrl: 'https://github.com/org/ecommerce-platform',
        description:
          'Public storefront, checkout API, distributed Redis session cache and media assets.',
        categoryIds: ['env-prod', 'prov-cloudflare', 'prov-azure'],
        docsMarkdown:
          '# E-Commerce Storefront\n\nPrimary revenue-critical platform served behind **Cloudflare CDN/WAF** and **Cloudflare LB**.\n\n## Runbook\n- Purge CDN cache on release: `cf-cli purge --zone prod`\n- Check Redis cluster hit ratio before scaling `APP-NODE-01/02`\n- Static catalog assets live in `AZURE-BLOB-01`',
        links: [
          { label: 'Grafana Dashboard', url: 'https://grafana.internal/d/ecom-prod' },
          { label: 'Cloudflare Zone', url: 'https://dash.cloudflare.com' },
        ],
      },
      {
        id: 'proj-backoffice',
        name: 'ERP & Backoffice Portal',
        code: 'ERP-ADMIN',
        repoUrl: 'https://github.com/org/erp-backoffice',
        description:
          'Internal operations portal sharing the core PostgreSQL database and dev sandbox.',
        categoryIds: ['env-prod', 'env-dev', 'prov-onprem'],
        docsMarkdown:
          '# ERP & Backoffice\n\nInternal administration suite connected to `PG-PRIMARY` and `APP-NODE-02`.\n\n## Notes\n- Nightly sync jobs run at `02:00 UTC`\n- Dev staging runs on `DEV-APP-01`',
      },
    ],
    pages: [
      {
        id: 'page-incident-runbook',
        title: 'Production Incident Runbook',
        summary:
          'Standard triage checklist for 5xx spikes across Cloudflare Edge, LB and Core Cluster.',
        categoryIds: ['env-prod', 'prov-cloudflare'],
        projectIds: ['proj-ecommerce'],
        nodeIds: ['cf-edge', 'lb-01', 'app-01'],
        docsMarkdown:
          '# Production Incident Runbook\n\n> Always verify whether errors originate at Cloudflare WAF or inside the Core Cluster before restarting nodes.\n\n## Triage Steps\n- Check `CF-EDGE-WAF` blocked RPS vs origin 5xx rate\n- Inspect `CF-LB-INGRESS` health-check status for `APP-NODE-01` and `APP-NODE-02`\n- Verify `PG-PRIMARY` connection pool saturation and `REDIS-CLUSTER` hit ratio\n\n## Escalation Matrix\n| Layer | Owner | Target SLA |\n| :--- | :--- | :--- |\n| Edge / WAF | Platform Infra | 15m |\n| Core API | Backend Team | 30m |\n| PostgreSQL / Redis | Data Ops | 15m |',
        links: [{ label: 'Status Page', url: 'https://status.example.com' }],
        updatedAt: new Date().toISOString(),
      },
    ],
    topology: {
      groups: [
        {
          id: 'edge',
          label: 'CLOUDFLARE EDGE',
          color: '#2C3036',
          bounds: [-8, -2.5, 4, 5],
          categoryIds: ['env-prod', 'prov-cloudflare'],
          description: 'Global CDN, WAF and TLS termination',
        },
        {
          id: 'dmz',
          label: 'DMZ / FRONTEND',
          color: '#2C3036',
          bounds: [-3, -4, 4.5, 8],
          categoryIds: ['env-prod', 'prov-cloudflare', 'prov-onprem'],
          description: 'Load balancing and SSR frontends',
        },
        {
          id: 'core',
          label: 'CORE CLUSTER (PROD)',
          color: '#2C3036',
          bounds: [2.5, -4.5, 9, 9],
          categoryIds: ['env-prod', 'prov-onprem', 'prov-azure'],
          description: 'Application tier, distributed cache, PostgreSQL and Azure Blob Storage',
        },
        {
          id: 'dev-zone',
          label: 'DEV SANDBOX',
          color: '#2C3036',
          bounds: [2.5, 5.5, 5, 3.5],
          categoryIds: ['env-dev', 'prov-onprem'],
          description: 'Development and integration environment',
        },
      ],
      nodes: [
        {
          id: 'cf-edge',
          label: 'CF-EDGE-WAF',
          type: 'cdn',
          groupId: 'edge',
          position: [-6, 0],
          ip: '104.21.48.12',
          hostname: 'edge.store.example.com',
          categoryIds: ['env-prod', 'prov-cloudflare', 'svc-cdn'],
          projectIds: ['proj-ecommerce'],
          docsMarkdown:
            '## Cloudflare Edge / WAF\n- Anycast POPs with **Managed WAF Ruleset** enabled\n- Rate limit: `2000 req/min` per IP on `/api/checkout`',
        },
        {
          id: 'lb-01',
          label: 'CF-LB-INGRESS',
          type: 'lb',
          groupId: 'dmz',
          position: [-1.2, -1.6],
          ip: '172.67.140.4',
          hostname: 'lb-eu-01.internal',
          categoryIds: ['env-prod', 'prov-cloudflare', 'svc-lb'],
          projectIds: ['proj-ecommerce', 'proj-backoffice'],
          docsMarkdown:
            '## Cloudflare Load Balancer\n- Active-active steering between `APP-NODE-01` and `APP-NODE-02`\n- Health check interval: `15s` on `/healthz`',
        },
        {
          id: 'fe-01',
          label: 'FRONTEND-SSR-01',
          type: 'frontend',
          groupId: 'dmz',
          position: [-1.2, 1.8],
          ip: '10.10.2.14',
          hostname: 'web-ssr-01.dmz',
          categoryIds: ['env-prod', 'prov-onprem', 'svc-frontend'],
          projectIds: ['proj-ecommerce'],
          docsMarkdown:
            '## Storefront SSR Frontend\n- Nuxt / Astro edge-cached storefront\n- Pulls media assets directly from `AZURE-BLOB-01`',
        },
        {
          id: 'app-01',
          label: 'APP-NODE-01',
          type: 'server',
          groupId: 'core',
          position: [4.5, -2.2],
          ip: '10.20.4.11',
          hostname: 'app-01.core.local',
          categoryIds: ['env-prod', 'prov-onprem', 'svc-backend'],
          projectIds: ['proj-ecommerce'],
          docsMarkdown:
            '## Primary API Node\n- Runs ASP.NET Core 9 API workers\n- Connected to `PG-PRIMARY` and `REDIS-CLUSTER`',
        },
        {
          id: 'app-02',
          label: 'APP-NODE-02',
          type: 'server',
          groupId: 'core',
          position: [4.5, 2.2],
          ip: '10.20.4.12',
          hostname: 'app-02.core.local',
          categoryIds: ['env-prod', 'prov-onprem', 'svc-backend'],
          projectIds: ['proj-ecommerce', 'proj-backoffice'],
          docsMarkdown:
            '## Secondary API + Backoffice Node\n- Serves both storefront failover traffic and ERP backoffice endpoints',
        },
        {
          id: 'pg-primary',
          label: 'PG-PRIMARY',
          type: 'db',
          groupId: 'core',
          position: [9.5, -2.5],
          ip: '10.20.8.10',
          hostname: 'pg-01.data.local',
          categoryIds: ['env-prod', 'prov-onprem', 'svc-db'],
          projectIds: ['proj-ecommerce', 'proj-backoffice'],
          docsMarkdown:
            '## PostgreSQL 16 Primary\n- Streaming WAL replication enabled\n- Automated snapshots every `6h`',
        },
        {
          id: 'redis-01',
          label: 'REDIS-CLUSTER',
          type: 'cache',
          groupId: 'core',
          position: [9.5, 0.2],
          ip: '10.20.8.21',
          hostname: 'redis-dist.data.local',
          categoryIds: ['env-prod', 'prov-onprem', 'svc-cache'],
          projectIds: ['proj-ecommerce'],
          docsMarkdown:
            '## Distributed Cache (Redis 7.2)\n- 3-shard distributed cluster for sessions, cart state and product catalog cache',
        },
        {
          id: 'azure-blob-01',
          label: 'AZURE-BLOB-01',
          type: 'storage',
          groupId: 'core',
          position: [9.5, 2.9],
          ip: '20.150.38.100',
          hostname: 'stprodmedia.blob.core.windows.net',
          categoryIds: ['env-prod', 'prov-azure', 'svc-storage'],
          projectIds: ['proj-ecommerce'],
          docsMarkdown:
            '## Azure Blob Storage\n- Hot tier container for product images, invoices and static exports\n- Fronted by `CF-EDGE-WAF`',
        },
        {
          id: 'dev-app-01',
          label: 'DEV-APP-01',
          type: 'server',
          groupId: 'dev-zone',
          position: [5, 7.25],
          ip: '10.99.1.15',
          hostname: 'dev-01.sandbox.local',
          categoryIds: ['env-dev', 'prov-onprem', 'svc-backend'],
          projectIds: ['proj-backoffice'],
          docsMarkdown:
            '## Development Sandbox\n- Ephemeral integration environment for QA & interns',
        },
      ],
      edges: [
        { id: 'e-cf-lb', from: 'cf-edge', to: 'lb-01' },
        { id: 'e-cf-fe', from: 'cf-edge', to: 'fe-01' },
        { id: 'e-fe-lb', from: 'fe-01', to: 'lb-01' },
        { id: 'e-lb-app1', from: 'lb-01', to: 'app-01' },
        { id: 'e-lb-app2', from: 'lb-01', to: 'app-02' },
        { id: 'e-app1-pg', from: 'app-01', to: 'pg-primary' },
        { id: 'e-app2-pg', from: 'app-02', to: 'pg-primary' },
        { id: 'e-app1-redis', from: 'app-01', to: 'redis-01' },
        { id: 'e-app2-redis', from: 'app-02', to: 'redis-01' },
        { id: 'e-app1-blob', from: 'app-01', to: 'azure-blob-01' },
        { id: 'e-dev-pg', from: 'dev-app-01', to: 'pg-primary' },
      ],
    },
  };
}

function isLegacyCmsPayload(value: unknown): value is Partial<CmsState> & {
  topology: CmsState['topology'];
} {
  if (!value || typeof value !== 'object' || !('topology' in value)) return false;
  const topology = value.topology;
  if (!topology || typeof topology !== 'object') return false;
  return (
    'nodes' in topology &&
    'edges' in topology &&
    'groups' in topology &&
    Array.isArray(topology.nodes) &&
    Array.isArray(topology.edges) &&
    Array.isArray(topology.groups)
  );
}

function parseCmsJson(raw: string): CmsState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isLegacyCmsPayload(parsed)) {
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        updatedAt:
          typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        topology: parsed.topology,
        categories: Array.isArray(parsed.categories) ? parsed.categories : [],
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        pages: Array.isArray(parsed.pages) ? parsed.pages : [],
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function readLegacyJsonSeed(): Promise<CmsState | null> {
  const filePath = resolveDataFile();
  try {
    const raw = await readFile(filePath, 'utf8');
    return parseCmsJson(raw);
  } catch {
    return null;
  }
}

async function readDemoCmsState(): Promise<CmsState> {
  const db = await getDemoDb();
  const [row] = await db
    .select()
    .from(cmsDocuments)
    .where(eq(cmsDocuments.id, DEMO_DOC_ID))
    .limit(1);

  if (row) {
    const parsed = parseCmsJson(row.payloadJson);
    if (parsed !== null) return parsed;
  }

  // The public demo dataset is synthetic: never migrate the instance JSON seed.
  const initial = createPublicDemoCmsState();
  const now = new Date().toISOString();
  const payload: CmsState = {
    ...initial,
    version: typeof initial.version === 'number' ? initial.version : 1,
    updatedAt: initial.updatedAt || now,
  };

  await db
    .insert(cmsDocuments)
    .values({
      id: DEMO_DOC_ID,
      version: payload.version,
      payloadJson: JSON.stringify(payload),
      updatedAt: payload.updatedAt,
      updatedBy: 'seed:demo',
    })
    .onConflictDoUpdate({
      target: cmsDocuments.id,
      set: {
        version: payload.version,
        payloadJson: JSON.stringify(payload),
        updatedAt: payload.updatedAt,
        updatedBy: 'seed:demo',
      },
    });

  return payload;
}

export async function readCmsState(options?: { demo?: boolean }): Promise<CmsState> {
  if (options?.demo === true) {
    return readDemoCmsState();
  }

  const db = await getDb();
  const [row] = await db
    .select()
    .from(cmsDocuments)
    .where(eq(cmsDocuments.id, DEFAULT_DOC_ID))
    .limit(1);

  if (row) {
    const parsed = parseCmsJson(row.payloadJson);
    if (parsed !== null) return parsed;
  }

  // First boot: migrate existing data/cms-state.json if present (leaving the JSON intact as backup)
  const legacy = await readLegacyJsonSeed();
  const initial = legacy ?? createDefaultCmsState();
  const now = new Date().toISOString();
  const payload: CmsState = {
    ...initial,
    version: typeof initial.version === 'number' ? initial.version : 1,
    updatedAt: initial.updatedAt || now,
  };

  await db
    .insert(cmsDocuments)
    .values({
      id: DEFAULT_DOC_ID,
      version: payload.version,
      payloadJson: JSON.stringify(payload),
      updatedAt: payload.updatedAt,
      updatedBy: legacy ? 'migration:json' : 'seed',
    })
    .onConflictDoUpdate({
      target: cmsDocuments.id,
      set: {
        version: payload.version,
        payloadJson: JSON.stringify(payload),
        updatedAt: payload.updatedAt,
        updatedBy: legacy ? 'migration:json' : 'seed',
      },
    });

  if (legacy) {
    await recordAudit(
      null,
      'cms.migrate',
      `Migrated ${payload.topology.nodes.length} nodes from legacy JSON to SQLite`,
    );
  }

  return payload;
}

export async function writeCmsState(
  state: CmsState,
  actor: AuthUser | null = null,
  auditSummary?: string,
): Promise<CmsState> {
  const db = await getDb();
  const now = new Date().toISOString();

  const next: CmsState = {
    ...state,
    version: typeof state.version === 'number' ? state.version : 1,
    updatedAt: now,
    pages: Array.isArray(state.pages) ? state.pages : [],
  };

  await db
    .insert(cmsDocuments)
    .values({
      id: DEFAULT_DOC_ID,
      version: next.version,
      payloadJson: JSON.stringify(next),
      updatedAt: now,
      updatedBy: actor?.username ?? 'local',
    })
    .onConflictDoUpdate({
      target: cmsDocuments.id,
      set: {
        version: next.version,
        payloadJson: JSON.stringify(next),
        updatedAt: now,
        updatedBy: actor?.username ?? 'local',
      },
    });

  await recordAudit(
    actor,
    auditSummary ? 'cms.positions' : 'cms.save',
    auditSummary ??
      `Saved topology (${next.topology.nodes.length} nodes, ${next.topology.edges.length} edges, ${next.projects.length} projects)`,
  );

  return next;
}

export async function patchLayoutPositions(
  patch: LayoutPositionsPatch,
  actor: AuthUser | null = null,
): Promise<CmsState> {
  const current = await readCmsState();
  let movedNodes = 0;
  let movedGroups = 0;

  if (Array.isArray(patch.nodes) && patch.nodes.length > 0) {
    const nodePos = new Map(patch.nodes.map((n) => [n.id, n.position]));
    for (const node of current.topology.nodes) {
      const nextPos = nodePos.get(node.id);
      if (
        nextPos &&
        nextPos.length === 2 &&
        Number.isFinite(nextPos[0]) &&
        Number.isFinite(nextPos[1])
      ) {
        node.position = [nextPos[0], nextPos[1]];
        movedNodes += 1;
      }
    }
  }

  if (Array.isArray(patch.groups) && patch.groups.length > 0) {
    const groupBounds = new Map(patch.groups.map((g) => [g.id, g.bounds]));
    for (const group of current.topology.groups) {
      const nextBounds = groupBounds.get(group.id);
      if (nextBounds && nextBounds.length === 4 && nextBounds.every((v) => Number.isFinite(v))) {
        group.bounds = [nextBounds[0], nextBounds[1], nextBounds[2], nextBounds[3]];
        movedGroups += 1;
      }
    }
  }

  return writeCmsState(
    current,
    actor,
    `Updated layout positions (${movedNodes} nodes, ${movedGroups} groups)`,
  );
}
