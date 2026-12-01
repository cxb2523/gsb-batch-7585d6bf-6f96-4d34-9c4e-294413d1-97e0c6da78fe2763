import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, getDemoDb } from '../../src/core/db';
import { cmsDocuments } from '../../src/core/db/schema';
import {
  createDefaultCmsState,
  patchLayoutPositions,
  readCmsState,
  writeCmsState,
} from '../../src/core/cms/store';
import type { CmsCategory, CmsDocPage, CmsProject, CmsState } from '../../src/core/cms/types';
import {
  createTelemetrySource,
  getTelemetrySourceById,
} from '../../src/core/telemetry/server/sources-store';

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`);
  }
  return value;
}

function findCategory(state: CmsState, id: string): CmsCategory {
  return requireValue(
    state.categories.find((category) => category.id === id),
    `category ${id}`,
  );
}

function findProject(state: CmsState, id: string): CmsProject {
  return requireValue(
    state.projects.find((project) => project.id === id),
    `project ${id}`,
  );
}

function findNode(state: CmsState, id: string) {
  return requireValue(
    state.topology.nodes.find((node) => node.id === id),
    `node ${id}`,
  );
}

function findGroup(state: CmsState, id: string) {
  return requireValue(
    state.topology.groups.find((group) => group.id === id),
    `group ${id}`,
  );
}

let tmpDir = '';
let instanceDbFile = '';
let demoDbFile = '';
let legacyJsonFile = '';

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'isopulse-cms-'));
  instanceDbFile = path.join(tmpDir, 'isopulse.db');
  demoDbFile = path.join(tmpDir, 'isopulse-demo.db');
  legacyJsonFile = path.join(tmpDir, 'legacy-cms-state.json');

  process.env.ISOPULSE_DB_FILE = instanceDbFile;
  process.env.ISOPULSE_PUBLIC_DEMO_DB_FILE = demoDbFile;
  // Never read the repository's data/cms-state.json during tests.
  process.env.ISOPULSE_DATA_FILE = legacyJsonFile;
  process.env.ISOPULSE_SECRET_KEY = 'unit-test-cms-secret-key-0123456789';
  delete process.env.ISOPULSE_PUBLIC_LANDING;
  delete process.env.ISOPULSE_PUBLIC_DEMO;
});

afterEach(async () => {
  closeDb();
  if (tmpDir.length > 0) {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

describe('CMS categories across all four dimensions', () => {
  it('creates, updates and deletes categories in environment, provider, service and general', async () => {
    const initial = createDefaultCmsState();
    const created: CmsCategory[] = [
      { id: 'cat-env-qa', name: 'QA', dimension: 'environment', color: '#101010' },
      { id: 'cat-prov-aws', name: 'AWS', dimension: 'provider', color: '#202020' },
      { id: 'cat-svc-worker', name: 'Worker', dimension: 'service', color: '#303030' },
      { id: 'cat-gen-nodejs', name: 'Node.js 22', dimension: 'general', color: '#404040' },
    ];

    const withCreated: CmsState = {
      ...initial,
      categories: [...initial.categories, ...created],
    };
    await writeCmsState(withCreated);

    const afterCreate = await readCmsState();
    for (const category of created) {
      expect(findCategory(afterCreate, category.id)).toEqual(category);
    }
    const dimensions = new Set(afterCreate.categories.map((category) => category.dimension));
    expect(dimensions).toEqual(new Set(['environment', 'provider', 'service', 'general']));

    const updatedQa: CmsCategory = {
      ...requireValue(created[0], 'qa category'),
      name: 'Quality Assurance',
      color: '#ABCDEF',
      description: 'Pre-release validation ring',
    };
    const withoutAws = afterCreate.categories.filter((category) => category.id !== 'cat-prov-aws');
    const withUpdated = withoutAws.map((category) =>
      category.id === updatedQa.id ? updatedQa : category,
    );

    await writeCmsState({ ...afterCreate, categories: withUpdated });

    const afterUpdate = await readCmsState();
    expect(findCategory(afterUpdate, 'cat-env-qa')).toEqual(updatedQa);
    expect(afterUpdate.categories.some((category) => category.id === 'cat-prov-aws')).toBe(false);
    expect(afterUpdate.categories.filter((category) => category.id === updatedQa.id)).toHaveLength(
      1,
    );

    const afterDelete = afterUpdate.categories.filter(
      (category) => category.id !== 'cat-gen-nodejs',
    );
    await writeCmsState({ ...afterUpdate, categories: afterDelete });

    const finalState = await readCmsState();
    expect(finalState.categories.some((category) => category.id === 'cat-gen-nodejs')).toBe(false);
    expect(findCategory(finalState, 'cat-svc-worker')).toEqual(
      requireValue(created[2], 'worker category'),
    );
  });
});

describe('CMS projects, runbooks and telemetry bindings', () => {
  it('roundtrips N:M project/node/category assignments and runbook pages', async () => {
    const base = createDefaultCmsState();
    const project: CmsProject = {
      id: 'proj-observability',
      name: 'Observability Platform',
      code: 'OBS-CORE',
      repoUrl: 'https://github.com/example/observability',
      description: 'Metrics, traces and log pipeline shared by several nodes.',
      categoryIds: ['env-prod', 'prov-onprem', 'gen-ubuntu'],
      docsMarkdown: '# Observability\n\nShared pipeline for **all** production nodes.',
      links: [{ label: 'Grafana', url: 'https://grafana.internal' }],
    };

    const page: CmsDocPage = {
      id: 'page-observability-runbook',
      title: 'Observability Runbook',
      summary: 'Triage steps for the shared telemetry pipeline.',
      categoryIds: ['env-prod', 'svc-backend'],
      projectIds: [project.id, 'proj-ecommerce'],
      nodeIds: ['app-01', 'app-02'],
      docsMarkdown: '## Triage\n- Check collector pods\n- Verify `PG-PRIMARY` latency',
      links: [{ label: 'Status', url: 'https://status.internal' }],
      updatedAt: '2026-01-02T03:04:05.000Z',
    };

    const nodes = base.topology.nodes.map((node) => {
      if (node.id === 'app-01') {
        return { ...node, projectIds: [...(node.projectIds ?? []), project.id] };
      }
      if (node.id === 'app-02') {
        return { ...node, projectIds: [...(node.projectIds ?? []), project.id] };
      }
      return node;
    });

    const state: CmsState = {
      ...base,
      projects: [...base.projects, project],
      pages: [...(base.pages ?? []), page],
      topology: { ...base.topology, nodes },
    };

    await writeCmsState(state);
    const read = await readCmsState();

    expect(findProject(read, project.id)).toEqual(project);
    expect(findNode(read, 'app-01').projectIds).toEqual(['proj-ecommerce', project.id]);
    expect(findNode(read, 'app-02').projectIds).toEqual([
      'proj-ecommerce',
      'proj-backoffice',
      project.id,
    ]);

    const readPage = requireValue(
      read.pages?.find((entry) => entry.id === page.id),
      'runbook page',
    );
    expect(readPage).toEqual(page);
  });

  it('persists probe, glances and portainer telemetry bindings on nodes', async () => {
    const base = createDefaultCmsState();
    const nodes = base.topology.nodes.map((node) => {
      if (node.id === 'app-01') {
        return {
          ...node,
          telemetry: {
            probe: {
              url: 'https://app-01.example.com/health',
              expectedStatus: 200,
              checkTls: true,
            },
            glances: { sourceId: 'src-glances-01', containerName: 'app-01' },
            portainer: { sourceId: 'src-portainer-01', serviceName: 'app-01' },
          },
        };
      }
      if (node.id === 'pg-primary') {
        return {
          ...node,
          telemetry: { probe: { url: 'tcp://10.20.8.10:5432' } },
        };
      }
      if (node.id === 'redis-01') {
        return {
          ...node,
          telemetry: { glances: { sourceId: 'src-glances-02' } },
        };
      }
      return node;
    });

    await writeCmsState({ ...base, topology: { ...base.topology, nodes } });
    const read = await readCmsState();

    expect(findNode(read, 'app-01').telemetry).toEqual({
      probe: {
        url: 'https://app-01.example.com/health',
        expectedStatus: 200,
        checkTls: true,
      },
      glances: { sourceId: 'src-glances-01', containerName: 'app-01' },
      portainer: { sourceId: 'src-portainer-01', serviceName: 'app-01' },
    });
    expect(findNode(read, 'pg-primary').telemetry).toEqual({
      probe: { url: 'tcp://10.20.8.10:5432' },
    });
    expect(findNode(read, 'redis-01').telemetry).toEqual({
      glances: { sourceId: 'src-glances-02' },
    });
    expect(findNode(read, 'cf-edge').telemetry).toBeUndefined();
  });
});

describe('CMS layout position patches', () => {
  it('moves nodes and group bounds without losing categories, projects or telemetry', async () => {
    const base = createDefaultCmsState();
    const telemetryBound = base.topology.nodes.map((node) =>
      node.id === 'app-01'
        ? {
            ...node,
            telemetry: {
              probe: { url: 'https://app-01.example.com/health' },
              portainer: { sourceId: 'src-portainer-01', serviceName: 'app-01' },
            },
          }
        : node,
    );

    await writeCmsState({ ...base, topology: { ...base.topology, nodes: telemetryBound } });
    const before = await readCmsState();
    const categoriesBefore = before.categories.length;
    const projectsBefore = before.projects.length;
    const bindingBefore = findNode(before, 'app-01').telemetry;

    await patchLayoutPositions({
      nodes: [
        { id: 'app-01', position: [7.25, -3.5] },
        { id: 'lb-01', position: [-4.5, 1.25] },
      ],
      groups: [{ id: 'core', bounds: [1, -5, 12, 10] }],
    });

    const after = await readCmsState();
    expect(findNode(after, 'app-01').position).toEqual([7.25, -3.5]);
    expect(findNode(after, 'lb-01').position).toEqual([-4.5, 1.25]);
    expect(findGroup(after, 'core').bounds).toEqual([1, -5, 12, 10]);

    // Untouched geometry survives the patch.
    expect(findNode(after, 'app-02').position).toEqual(findNode(before, 'app-02').position);
    expect(findGroup(after, 'edge').bounds).toEqual(findGroup(before, 'edge').bounds);

    expect(after.categories).toHaveLength(categoriesBefore);
    expect(after.categories).toEqual(before.categories);
    expect(after.projects).toHaveLength(projectsBefore);
    expect(after.projects).toEqual(before.projects);
    expect(findNode(after, 'app-01').projectIds).toEqual(findNode(before, 'app-01').projectIds);
    expect(findNode(after, 'app-01').telemetry).toEqual(bindingBefore);
    expect(findNode(after, 'app-01').telemetry).toEqual({
      probe: { url: 'https://app-01.example.com/health' },
      portainer: { sourceId: 'src-portainer-01', serviceName: 'app-01' },
    });
  });
});

describe('CMS demo and instance database isolation', () => {
  it('seeds the demo database only and never pollutes the instance database', async () => {
    const instanceState = createDefaultCmsState();
    instanceState.projects = [
      ...instanceState.projects,
      {
        id: 'proj-instance-marker',
        name: 'Instance Only Marker',
        code: 'INST-ONLY',
        categoryIds: ['env-prod'],
        docsMarkdown: '# Instance only',
      },
    ];
    await writeCmsState(instanceState);

    const demoState = await readCmsState({ demo: true });
    expect(demoState.topology.nodes).toHaveLength(16);
    expect(demoState.projects.some((project) => project.id === 'proj-instance-marker')).toBe(false);

    const instanceDb = await getDb();
    const instanceRows = await instanceDb.select().from(cmsDocuments);
    expect(instanceRows.map((row) => row.id)).toEqual(['default']);

    const demoDb = await getDemoDb();
    const demoRows = await demoDb.select().from(cmsDocuments);
    expect(demoRows.map((row) => row.id)).toEqual(['demo']);

    const rereadInstance = await readCmsState();
    expect(rereadInstance.topology.nodes).toHaveLength(instanceState.topology.nodes.length);
    expect(rereadInstance.topology.nodes).toHaveLength(9);
    expect(rereadInstance.projects.some((project) => project.id === 'proj-instance-marker')).toBe(
      true,
    );
    expect(rereadInstance.projects).toEqual(instanceState.projects);

    expect(instanceDbFile).not.toBe(demoDbFile);
  });

  it('does not modify the demo database when the instance state is written', async () => {
    const demoBefore = await readCmsState({ demo: true });
    const demoNodesBefore = structuredClone(demoBefore.topology.nodes);

    const instanceState = createDefaultCmsState();
    instanceState.categories = [
      ...instanceState.categories,
      { id: 'cat-instance-only', name: 'Instance Only', dimension: 'general', color: '#123456' },
    ];
    await writeCmsState(instanceState);

    const demoAfter = await readCmsState({ demo: true });
    expect(demoAfter.topology.nodes).toEqual(demoNodesBefore);
    expect(demoAfter.categories).toEqual(demoBefore.categories);
    expect(demoAfter.categories.some((category) => category.id === 'cat-instance-only')).toBe(
      false,
    );
    expect(demoAfter.updatedAt).toBe(demoBefore.updatedAt);

    const instanceAfter = await readCmsState();
    expect(instanceAfter.categories.some((category) => category.id === 'cat-instance-only')).toBe(
      true,
    );
    expect(instanceAfter.topology.nodes).toHaveLength(9);
  });
});

describe('CMS export safety', () => {
  it('never leaks telemetry_sources rows or secret material into CmsState', async () => {
    const secretToken = 'sk_live_portainer_do_not_export_9f3c1a';
    const createdSource = await createTelemetrySource(
      {
        name: 'Export Safety Portainer',
        kind: 'portainer',
        pollIntervalSec: 30,
        config: { baseUrl: 'http://127.0.0.1:9001' },
        secret: secretToken,
      },
      null,
    );

    expect(createdSource.hasSecret).toBe(true);
    expect(createdSource.secretMode).toBe('encrypted');
    const storedSource = requireValue(
      await getTelemetrySourceById(createdSource.id),
      'stored telemetry source',
    );
    expect(storedSource.hasSecret).toBe(true);

    const state = await readCmsState();
    const serialized = JSON.stringify(state);

    expect(serialized).not.toContain('telemetry_sources');
    expect(serialized).not.toContain('secret_enc');
    expect(serialized).not.toContain('secretEnc');
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain('enc:v1');
    expect(serialized).not.toContain(createdSource.id);
  });
});
