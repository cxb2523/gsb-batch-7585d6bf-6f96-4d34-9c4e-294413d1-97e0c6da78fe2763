import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiTokenScope, VerifiedApiToken } from '../../src/core/auth/tokens';
import {
  boundsFromFrame,
  placeNodeFreeAuto,
  placeNodeInZoneAuto,
  placeZoneAuto,
  snapToGrid,
} from '../../src/core/mcp/layout';
import type { CmsState } from '../../src/core/cms/types';
import type { TopologyGroup, TopologyNode } from '../../src/core/telemetry/types';

const MANAGED_ENV_KEYS = [
  'ISOPULSE_DB_FILE',
  'ISOPULSE_PUBLIC_DEMO_DB_FILE',
  'ISOPULSE_DATA_FILE',
  'ISOPULSE_SECRET_KEY',
  'ISOPULSE_MCP_ENABLED',
  'ISOPULSE_MCP_TOKEN',
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};
let db!: typeof import('../../src/core/db');
let schema!: typeof import('../../src/core/db/schema');
let tokens!: typeof import('../../src/core/auth/tokens');
let store!: typeof import('../../src/core/cms/store');
let telemetry!: typeof import('../../src/core/telemetry/server');
let server!: typeof import('../../src/core/mcp/server');
let dbFile = '';

const MIN_NODE_DISTANCE = 1.8;
const EPSILON = 1e-6;

function snapshotEnv(): void {
  envSnapshot = {};
  for (const key of MANAGED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) envSnapshot[key] = value;
    delete process.env[key];
  }
}

function restoreEnv(): void {
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
    const value = envSnapshot[key];
    if (value !== undefined) process.env[key] = value;
  }
  envSnapshot = {};
}

async function removeDbFiles(filePath: string): Promise<void> {
  await Promise.all(
    ['', '-wal', '-shm'].map(async (suffix) => {
      const candidate = `${filePath}${suffix}`;
      if (existsSync(candidate)) {
        await rm(candidate, { force: true });
      }
    }),
  );
}

beforeEach(async () => {
  snapshotEnv();
  dbFile = path.join(os.tmpdir(), `isopulse-mcp-unit-${randomUUID()}.db`);
  process.env.ISOPULSE_DB_FILE = dbFile;
  process.env.ISOPULSE_PUBLIC_DEMO_DB_FILE = `${dbFile}-demo`;
  // Never read the repository's data/cms-state.json during tests.
  process.env.ISOPULSE_DATA_FILE = path.join(
    os.tmpdir(),
    `isopulse-mcp-legacy-${randomUUID()}.json`,
  );
  process.env.ISOPULSE_SECRET_KEY = 'unit-test-mcp-secret-key-0123456789';
  process.env.ISOPULSE_MCP_ENABLED = 'true';

  vi.resetModules();
  db = await import('../../src/core/db');
  schema = await import('../../src/core/db/schema');
  tokens = await import('../../src/core/auth/tokens');
  store = await import('../../src/core/cms/store');
  telemetry = await import('../../src/core/telemetry/server');
  server = await import('../../src/core/mcp/server');
  server.resetMcpRateLimiterForTests();
});

afterEach(async () => {
  db.closeDb();
  await removeDbFiles(dbFile);
  await removeDbFiles(`${dbFile}-demo`);
  restoreEnv();
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`Expected ${label} to be an object`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Expected ${label} to be a string`);
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Expected ${label} to be a finite number`);
  }
  return value;
}

function makeGroup(id: string, bounds: [number, number, number, number]): TopologyGroup {
  return { id, label: id.toUpperCase(), color: '#2C3036', bounds };
}

function makeNode(id: string, position: [number, number], groupId = 'zone-test'): TopologyNode {
  return { id, label: id, type: 'server', groupId, position };
}

function distance(left: { x: number; z: number }, right: { x: number; z: number }): number {
  return Math.hypot(left.x - right.x, left.z - right.z);
}

interface RpcOutcome {
  status: number;
  payload: unknown;
}

async function rpc(auth: VerifiedApiToken, body: unknown): Promise<RpcOutcome> {
  const response = await server.handleMcpJsonRpc(body, auth);
  const text = await response.text();
  const payload: unknown = text.length === 0 ? null : JSON.parse(text);
  return { status: response.status, payload };
}

function rpcBody(id: number, method: string, params?: unknown): Record<string, unknown> {
  const body: Record<string, unknown> = { jsonrpc: '2.0', id, method };
  if (params !== undefined) body.params = params;
  return body;
}

async function createVerifiedToken(
  scope: ApiTokenScope,
  name: string,
): Promise<{ auth: VerifiedApiToken; rawToken: string }> {
  const created = await tokens.createApiToken({ name, scope, createdBy: 'unit-test' });
  const auth = await tokens.verifyBearerToken(`Bearer ${created.rawToken}`);
  if (auth === null) throw new Error('Expected the freshly created token to verify');
  return { auth, rawToken: created.rawToken };
}

function rpcResult(payload: unknown): Record<string, unknown> {
  return requireRecord(requireRecord(payload, 'JSON-RPC payload').result, 'JSON-RPC result');
}

function rpcError(payload: unknown): { code: number; message: string } {
  const error = requireRecord(requireRecord(payload, 'JSON-RPC payload').error, 'JSON-RPC error');
  return {
    code: requireNumber(error.code, 'error.code'),
    message: requireString(error.message, 'error.message'),
  };
}

function toolPayload(payload: unknown): unknown {
  const content = rpcResult(payload).content;
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error('Expected tools/call content array');
  }
  const entries: unknown[] = content;
  const text = requireString(requireRecord(entries[0], 'content entry').text, 'content text');
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function toolNames(payload: unknown): string[] {
  const rawTools = rpcResult(payload).tools;
  if (!Array.isArray(rawTools)) throw new Error('Expected tools array');
  const entries: unknown[] = rawTools;
  return entries.map((entry) =>
    requireString(requireRecord(entry, 'tool entry').name, 'tool name'),
  );
}

function findNode(state: CmsState, id: string): TopologyNode {
  const node = state.topology.nodes.find((entry) => entry.id === id);
  if (!node) throw new Error(`Expected node ${id} to exist`);
  return node;
}

function findGroup(state: CmsState, id: string): TopologyGroup {
  const group = state.topology.groups.find((entry) => entry.id === id);
  if (!group) throw new Error(`Expected group ${id} to exist`);
  return group;
}

function containsPoint(
  bounds: [number, number, number, number],
  point: { x: number; z: number },
): boolean {
  const [minX, minZ, width, depth] = bounds;
  return (
    point.x >= minX - EPSILON &&
    point.x <= minX + width + EPSILON &&
    point.z >= minZ - EPSILON &&
    point.z <= minZ + depth + EPSILON
  );
}

describe('MCP feature flag', () => {
  it('isMcpEnabled only accepts the literal "true"', () => {
    delete process.env.ISOPULSE_MCP_ENABLED;
    expect(tokens.isMcpEnabled()).toBe(false);

    process.env.ISOPULSE_MCP_ENABLED = 'true';
    expect(tokens.isMcpEnabled()).toBe(true);

    process.env.ISOPULSE_MCP_ENABLED = 'TRUE';
    expect(tokens.isMcpEnabled()).toBe(false);

    process.env.ISOPULSE_MCP_ENABLED = '1';
    expect(tokens.isMcpEnabled()).toBe(false);

    process.env.ISOPULSE_MCP_ENABLED = 'false';
    expect(tokens.isMcpEnabled()).toBe(false);
  });
});

describe('API token scopes', () => {
  it('orders read < write < admin', () => {
    expect(tokens.hasRequiredScope('read', 'read')).toBe(true);
    expect(tokens.hasRequiredScope('read', 'write')).toBe(false);
    expect(tokens.hasRequiredScope('read', 'admin')).toBe(false);

    expect(tokens.hasRequiredScope('write', 'read')).toBe(true);
    expect(tokens.hasRequiredScope('write', 'write')).toBe(true);
    expect(tokens.hasRequiredScope('write', 'admin')).toBe(false);

    expect(tokens.hasRequiredScope('admin', 'read')).toBe(true);
    expect(tokens.hasRequiredScope('admin', 'write')).toBe(true);
    expect(tokens.hasRequiredScope('admin', 'admin')).toBe(true);
  });

  it('validates token scopes', () => {
    expect(tokens.isApiTokenScope('read')).toBe(true);
    expect(tokens.isApiTokenScope('write')).toBe(true);
    expect(tokens.isApiTokenScope('admin')).toBe(true);
    expect(tokens.isApiTokenScope('root')).toBe(false);
    expect(tokens.isApiTokenScope(null)).toBe(false);
  });
});

describe('API token persistence', () => {
  it('returns an isp_live_ raw token and stores only its SHA-256 hash', async () => {
    const created = await tokens.createApiToken({
      name: 'Persistence Agent',
      scope: 'write',
      createdBy: 'unit-test',
    });

    expect(created.rawToken.startsWith('isp_live_')).toBe(true);
    expect(created.token.id.startsWith('tok-')).toBe(true);
    expect(created.token.prefix).toBe(created.rawToken.slice(0, 16));
    expect(created.token.scope).toBe('write');

    const database = await db.getDb();
    const rows = await database.select().from(schema.apiTokens);
    expect(rows).toHaveLength(1);
    const stored = rows.find((row) => row.id === created.token.id);
    if (!stored) throw new Error('Expected the token row to be stored');

    const expectedHash = createHash('sha256').update(created.rawToken).digest('hex');
    expect(stored.tokenHash).toBe(expectedHash);
    expect(stored.tokenHash).not.toBe(created.rawToken);
    expect(JSON.stringify(rows)).not.toContain(created.rawToken);
  });

  it('lists tokens without ever serialising tokenHash or the raw token', async () => {
    const created = await tokens.createApiToken({
      name: 'Listing Agent',
      scope: 'read',
      createdBy: 'unit-test',
    });
    const expectedHash = createHash('sha256').update(created.rawToken).digest('hex');

    const listed = await tokens.listApiTokens();
    expect(listed).toHaveLength(1);
    const entry = listed[0];
    if (!entry) throw new Error('Expected a listed token');

    expect(entry.name).toBe('Listing Agent');
    expect(entry.lastUsedAt).toBeNull();
    expect(Object.keys(entry)).not.toContain('tokenHash');
    expect(JSON.stringify(listed)).not.toContain(created.rawToken);
    expect(JSON.stringify(listed)).not.toContain(expectedHash);
  });

  it('rejects invalid token input', async () => {
    await expect(
      tokens.createApiToken({ name: '   ', scope: 'read', createdBy: 'unit-test' }),
    ).rejects.toThrow(/Name is required/);
    await expect(
      tokens.createApiToken({ name: 'x'.repeat(81), scope: 'read', createdBy: 'unit-test' }),
    ).rejects.toThrow(/80 characters/);
    await expect(
      tokens.createApiToken({ name: 'No Creator', scope: 'read', createdBy: '   ' }),
    ).rejects.toThrow(/Creator is required/);
  });
});

describe('Bearer token verification', () => {
  it('validates a database token and records lastUsedAt', async () => {
    const created = await tokens.createApiToken({
      name: 'Verify Agent',
      scope: 'write',
      createdBy: 'unit-test',
    });

    const verified = await tokens.verifyBearerToken(`Bearer ${created.rawToken}`);
    expect(verified).toEqual({
      id: created.token.id,
      name: 'Verify Agent',
      scope: 'write',
      source: 'db',
    });

    const listed = await tokens.listApiTokens();
    const entry = listed.find((token) => token.id === created.token.id);
    if (!entry) throw new Error('Expected the verified token in the list');
    expect(typeof entry.lastUsedAt).toBe('string');
    expect(entry.lastUsedAt).not.toBeNull();

    // The scheme is case-insensitive and tolerates surrounding whitespace.
    expect(await tokens.verifyBearerToken(`  bEaReR   ${created.rawToken}  `)).not.toBeNull();
  });

  it('rejects malformed, unknown, revoked and expired tokens', async () => {
    expect(await tokens.verifyBearerToken(null)).toBeNull();
    expect(await tokens.verifyBearerToken('')).toBeNull();
    expect(await tokens.verifyBearerToken('Basic abc123')).toBeNull();
    expect(await tokens.verifyBearerToken('Bearer ')).toBeNull();
    expect(await tokens.verifyBearerToken(`Bearer isp_live_${'0'.repeat(48)}`)).toBeNull();

    const revoked = await tokens.createApiToken({
      name: 'Revoked Agent',
      scope: 'read',
      createdBy: 'unit-test',
    });
    expect(await tokens.verifyBearerToken(`Bearer ${revoked.rawToken}`)).not.toBeNull();
    expect(await tokens.revokeApiToken(revoked.token.id)).toBe(true);
    expect(await tokens.verifyBearerToken(`Bearer ${revoked.rawToken}`)).toBeNull();
    expect(await tokens.revokeApiToken(revoked.token.id)).toBe(false);

    const expired = await tokens.createApiToken({
      name: 'Expired Agent',
      scope: 'read',
      createdBy: 'unit-test',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(await tokens.verifyBearerToken(`Bearer ${expired.rawToken}`)).toBeNull();
  });

  it('supports the ISOPULSE_MCP_TOKEN env fallback with admin scope', async () => {
    process.env.ISOPULSE_MCP_TOKEN = 'env-static-token-value';

    const verified = await tokens.verifyBearerToken('Bearer env-static-token-value');
    expect(verified).toEqual({
      id: 'env-mcp-token',
      name: 'env-mcp',
      scope: 'admin',
      source: 'env',
    });

    expect(await tokens.verifyBearerToken('Bearer env-static-token-wrong')).toBeNull();
    // Env fallback does not create database rows.
    const database = await db.getDb();
    expect(await database.select().from(schema.apiTokens)).toHaveLength(0);
  });
});

describe('MCP auto-layout', () => {
  it('snaps coordinates to the 0.5 grid and normalises negative zero', () => {
    expect(snapToGrid(0)).toBe(0);
    expect(snapToGrid(0.24)).toBe(0);
    expect(snapToGrid(0.25)).toBe(0.5);
    expect(snapToGrid(1.74)).toBe(1.5);
    expect(snapToGrid(1.75)).toBe(2);
    expect(snapToGrid(-0.2)).toBe(0);
    expect(snapToGrid(2.5)).toBe(2.5);
    expect(Object.is(snapToGrid(-0.2), 0)).toBe(true);
  });

  it('places zones to the right of every existing zone without overlap', () => {
    const empty = placeZoneAuto([]);
    expect(empty).toEqual({ x: 0, z: 0, width: 8, depth: 6 });

    const first = makeGroup('zone-a', boundsFromFrame(empty));
    const secondFrame = placeZoneAuto([first]);
    const second = makeGroup('zone-b', boundsFromFrame(secondFrame));

    const firstRight = first.bounds[0] + first.bounds[2];
    expect(second.bounds[0] - firstRight).toBeCloseTo(2, 6);
    expect(second.bounds[0]).toBeGreaterThanOrEqual(firstRight);

    const thirdFrame = placeZoneAuto([first, second], 6, 4);
    const third = makeGroup('zone-c', boundsFromFrame(thirdFrame));
    expect(third.bounds[0] - (second.bounds[0] + second.bounds[2])).toBeCloseTo(2, 6);
    expect(third.bounds[2]).toBe(6);
    expect(third.bounds[3]).toBe(4);
  });

  it('places multiple nodes inside a zone with spacing and expands it when full', () => {
    const original = makeGroup('zone-test', [-4, -3, 8, 6]);
    const placed: TopologyNode[] = [];
    let current = original;

    for (let index = 0; index < 14; index += 1) {
      const result = placeNodeInZoneAuto(placed, current);
      current = result.updatedGroup;
      placed.push(makeNode(`node-${index}`, [result.x, result.z]));
    }

    expect(placed).toHaveLength(14);
    for (let left = 0; left < placed.length; left += 1) {
      const leftNode = placed[left];
      if (!leftNode) throw new Error('Expected a placed node');
      for (let right = left + 1; right < placed.length; right += 1) {
        const rightNode = placed[right];
        if (!rightNode) throw new Error('Expected a placed node');
        const gap = distance(
          { x: leftNode.position[0], z: leftNode.position[1] },
          { x: rightNode.position[0], z: rightNode.position[1] },
        );
        expect(gap).toBeGreaterThanOrEqual(MIN_NODE_DISTANCE - EPSILON);
      }
    }

    for (const node of placed) {
      expect(containsPoint(current.bounds, { x: node.position[0], z: node.position[1] })).toBe(
        true,
      );
    }

    const grewWidth = current.bounds[2] > original.bounds[2];
    const grewDepth = current.bounds[3] > original.bounds[3];
    expect(grewWidth || grewDepth).toBe(true);
  });

  it('places free nodes without colliding with existing nodes', () => {
    expect(placeNodeFreeAuto([])).toEqual({ x: 0, z: 0 });

    const existing = [makeNode('free-a', [0, 0]), makeNode('free-b', [2, 0])];
    const free = placeNodeFreeAuto(existing);
    for (const node of existing) {
      const gap = distance({ x: free.x, z: free.z }, { x: node.position[0], z: node.position[1] });
      expect(gap).toBeGreaterThanOrEqual(MIN_NODE_DISTANCE - EPSILON);
    }
  });
});

describe('MCP JSON-RPC handshake', () => {
  it('answers initialize and ping', async () => {
    const { auth } = await createVerifiedToken('read', 'Handshake Agent');

    const initialize = await rpc(auth, rpcBody(1, 'initialize'));
    expect(initialize.status).toBe(200);
    const initResult = rpcResult(initialize.payload);
    expect(initResult.protocolVersion).toBe(server.MCP_PROTOCOL_VERSION);
    const serverInfo = requireRecord(initResult.serverInfo, 'serverInfo');
    expect(serverInfo.name).toBe('isoPulse');
    const capabilities = requireRecord(initResult.capabilities, 'capabilities');
    expect(isRecord(capabilities.tools)).toBe(true);
    expect(isRecord(capabilities.resources)).toBe(true);

    const ping = await rpc(auth, rpcBody(2, 'ping'));
    expect(ping.status).toBe(200);
    expect(rpcResult(ping.payload)).toEqual({});

    const notification = await rpc(auth, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notification.status).toBe(202);
  });

  it('lists tools filtered by the token scope', async () => {
    const readAuth = await createVerifiedToken('read', 'Read Agent');
    const readTools = toolNames((await rpc(readAuth.auth, rpcBody(1, 'tools/list'))).payload);
    expect(readTools).toContain('get_topology');
    expect(readTools).toContain('list_sources');
    expect(readTools).not.toContain('upsert_node');
    expect(readTools).not.toContain('test_source');

    const writeAuth = await createVerifiedToken('write', 'Write Agent');
    const writeTools = toolNames((await rpc(writeAuth.auth, rpcBody(1, 'tools/list'))).payload);
    expect(writeTools).toContain('upsert_node');
    expect(writeTools).toContain('connect_nodes');
    expect(writeTools).not.toContain('test_source');

    const adminAuth = await createVerifiedToken('admin', 'Admin Agent');
    const adminTools = toolNames((await rpc(adminAuth.auth, rpcBody(1, 'tools/list'))).payload);
    expect(adminTools).toContain('test_source');
    expect(adminTools.length).toBeGreaterThan(writeTools.length);
  });

  it('lists resources and reads the topology and docs resources', async () => {
    const { auth } = await createVerifiedToken('read', 'Resources Agent');

    const list = await rpc(auth, rpcBody(1, 'resources/list'));
    expect(list.status).toBe(200);
    const rawResources = rpcResult(list.payload).resources;
    if (!Array.isArray(rawResources)) throw new Error('Expected resources array');
    const resources: unknown[] = rawResources;
    const uris = resources.map((entry) =>
      requireString(requireRecord(entry, 'resource entry').uri, 'resource uri'),
    );
    expect(uris).toEqual(['isopulse://topology', 'isopulse://metrics', 'isopulse://docs']);

    const topology = await rpc(auth, rpcBody(2, 'resources/read', { uri: 'isopulse://topology' }));
    expect(topology.status).toBe(200);
    const topologyContents = rpcResult(topology.payload).contents;
    if (!Array.isArray(topologyContents)) throw new Error('Expected contents array');
    const topologyEntries: unknown[] = topologyContents;
    const topologyText = requireString(
      requireRecord(topologyEntries[0], 'topology content').text,
      'topology text',
    );
    const topologyPayload = requireRecord(JSON.parse(topologyText), 'topology payload');
    expect(Array.isArray(topologyPayload.groups)).toBe(true);
    expect(Array.isArray(topologyPayload.nodes)).toBe(true);
    expect(Array.isArray(topologyPayload.edges)).toBe(true);

    const docs = await rpc(auth, rpcBody(3, 'resources/read', { uri: 'isopulse://docs' }));
    const docsContents = rpcResult(docs.payload).contents;
    if (!Array.isArray(docsContents)) throw new Error('Expected docs contents array');
    const docsEntries: unknown[] = docsContents;
    const docsText = requireString(requireRecord(docsEntries[0], 'docs content').text, 'docs text');
    const docsPayload = requireRecord(JSON.parse(docsText), 'docs payload');
    expect(Array.isArray(docsPayload.projects)).toBe(true);
    expect(Array.isArray(docsPayload.pages)).toBe(true);
    expect(Array.isArray(docsPayload.nodes)).toBe(true);
  });

  it('rejects unknown methods and rejects write tools for read tokens with -32003', async () => {
    const { auth } = await createVerifiedToken('read', 'Restricted Agent');

    const unknown = await rpc(auth, rpcBody(1, 'tools/nope'));
    expect(unknown.status).toBe(200);
    expect(rpcError(unknown.payload).code).toBe(-32601);

    const forbidden = await rpc(
      auth,
      rpcBody(2, 'tools/call', {
        name: 'upsert_node',
        arguments: { id: 'read-forbidden', label: 'Read Forbidden', type: 'server' },
      }),
    );
    expect(forbidden.status).toBe(200);
    expect(rpcError(forbidden.payload).code).toBe(-32003);
    expect(rpcError(forbidden.payload).message).toMatch(/scope/i);

    const state = await store.readCmsState();
    expect(state.topology.nodes.some((node) => node.id === 'read-forbidden')).toBe(false);
  });
});

describe('MCP write tools', () => {
  it('creates zones, auto-places nodes and dedupes edges while auditing writes', async () => {
    const { auth } = await createVerifiedToken('write', 'Write Agent');

    const zone = await rpc(
      auth,
      rpcBody(1, 'tools/call', {
        name: 'upsert_zone',
        arguments: { id: 'zone-mcp', label: 'MCP ZONE' },
      }),
    );
    expect(zone.status).toBe(200);
    const zonePayload = requireRecord(toolPayload(zone.payload), 'zone payload');
    expect(zonePayload.created).toBe(true);
    const zoneGroup = requireRecord(zonePayload.group, 'zone group');
    expect(zoneGroup.id).toBe('zone-mcp');
    expect(requireString(zoneGroup.label, 'zone label')).toBe('MCP ZONE');

    const nodeA = await rpc(
      auth,
      rpcBody(2, 'tools/call', {
        name: 'upsert_node',
        arguments: { id: 'node-mcp-a', label: 'MCP NODE A', type: 'server', groupId: 'zone-mcp' },
      }),
    );
    expect(nodeA.status).toBe(200);
    const nodeAPayload = requireRecord(
      requireRecord(toolPayload(nodeA.payload), 'node payload').node,
      'node A',
    );

    const nodeB = await rpc(
      auth,
      rpcBody(3, 'tools/call', {
        name: 'upsert_node',
        arguments: { id: 'node-mcp-b', label: 'MCP NODE B', type: 'cache', groupId: 'zone-mcp' },
      }),
    );
    expect(nodeB.status).toBe(200);
    const nodeBPayload = requireRecord(
      requireRecord(toolPayload(nodeB.payload), 'node payload').node,
      'node B',
    );

    const state = await store.readCmsState();
    const zoneBounds = findGroup(state, 'zone-mcp').bounds;
    const placedA = findNode(state, 'node-mcp-a').position;
    const placedB = findNode(state, 'node-mcp-b').position;
    expect(containsPoint(zoneBounds, { x: placedA[0], z: placedA[1] })).toBe(true);
    expect(containsPoint(zoneBounds, { x: placedB[0], z: placedB[1] })).toBe(true);
    expect(
      distance({ x: placedA[0], z: placedA[1] }, { x: placedB[0], z: placedB[1] }),
    ).toBeGreaterThanOrEqual(MIN_NODE_DISTANCE - EPSILON);
    expect(nodeAPayload.id).toBe('node-mcp-a');
    expect(nodeBPayload.id).toBe('node-mcp-b');

    const firstEdge = await rpc(
      auth,
      rpcBody(4, 'tools/call', {
        name: 'connect_nodes',
        arguments: { from: 'node-mcp-a', to: 'node-mcp-b' },
      }),
    );
    expect(firstEdge.status).toBe(200);
    const firstEdgePayload = requireRecord(toolPayload(firstEdge.payload), 'edge payload');
    expect(firstEdgePayload.created).toBe(true);
    const edge = requireRecord(firstEdgePayload.edge, 'edge');
    expect(requireString(edge.id, 'edge id')).toBe('edge-node-mcp-a-node-mcp-b');

    const duplicate = await rpc(
      auth,
      rpcBody(5, 'tools/call', {
        name: 'connect_nodes',
        arguments: { from: 'node-mcp-b', to: 'node-mcp-a' },
      }),
    );
    expect(duplicate.status).toBe(200);
    expect(requireRecord(toolPayload(duplicate.payload), 'duplicate payload').created).toBe(false);

    const afterEdges = await store.readCmsState();
    const matchingEdges = afterEdges.topology.edges.filter(
      (entry) => entry.from === 'node-mcp-a' || entry.to === 'node-mcp-a',
    );
    expect(matchingEdges).toHaveLength(1);

    const database = await db.getDb();
    const logs = await database.select().from(schema.auditLogs);
    const tokenLogs = logs.filter((entry) => entry.actorUsername === 'mcp:Write Agent');
    const actions = tokenLogs.map((entry) => entry.action);
    expect(actions).toContain('mcp.upsert_zone');
    expect(actions).toContain('mcp.upsert_node');
    expect(actions).toContain('mcp.connect_nodes');
  });

  it('manages projects, runbooks and full-text doc search', async () => {
    const { auth } = await createVerifiedToken('write', 'Docs Agent');

    const node = await rpc(
      auth,
      rpcBody(1, 'tools/call', {
        name: 'upsert_node',
        arguments: { id: 'node-docs', label: 'DOCS NODE', type: 'server' },
      }),
    );
    expect(node.status).toBe(200);

    const project = await rpc(
      auth,
      rpcBody(2, 'tools/call', {
        name: 'upsert_project',
        arguments: {
          id: 'proj-mcp',
          name: 'MCP Project',
          code: 'MCP',
          nodeIds: ['node-docs'],
        },
      }),
    );
    expect(project.status).toBe(200);
    const projectPayload = requireRecord(toolPayload(project.payload), 'project payload');
    const projectRecord = requireRecord(projectPayload.project, 'project');
    expect(projectRecord.id).toBe('proj-mcp');
    expect(projectRecord.code).toBe('MCP');
    const linkedNodes = projectPayload.linkedNodes;
    if (!Array.isArray(linkedNodes)) throw new Error('Expected linkedNodes array');
    expect(linkedNodes).toContain('node-docs');

    const runbook = await rpc(
      auth,
      rpcBody(3, 'tools/call', {
        name: 'upsert_runbook',
        arguments: {
          id: 'page-mcp',
          title: 'MCP Runbook',
          content: '# MCP Runbook\n\nUniqueMcpDocMarker lives here.',
          projectId: 'proj-mcp',
          nodeId: 'node-docs',
        },
      }),
    );
    expect(runbook.status).toBe(200);
    expect(requireRecord(toolPayload(runbook.payload), 'runbook payload').created).toBe(true);

    const search = await rpc(
      auth,
      rpcBody(4, 'tools/call', {
        name: 'search_docs',
        arguments: { query: 'UniqueMcpDocMarker' },
      }),
    );
    expect(search.status).toBe(200);
    const searchPayload = requireRecord(toolPayload(search.payload), 'search payload');
    const total = requireNumber(searchPayload.total, 'search total');
    expect(total).toBeGreaterThanOrEqual(1);
    const rawResults = searchPayload.results;
    if (!Array.isArray(rawResults)) throw new Error('Expected search results array');
    const results: unknown[] = rawResults;
    const firstHit = requireRecord(results[0], 'search hit');
    expect(firstHit.id).toBe('page-mcp');
    expect(firstHit.kind).toBe('page');

    const state = await store.readCmsState();
    expect(state.projects.some((entry) => entry.id === 'proj-mcp')).toBe(true);
    expect(findNode(state, 'node-docs').projectIds).toContain('proj-mcp');
    expect((state.pages ?? []).some((entry) => entry.id === 'page-mcp')).toBe(true);
  });

  it('delete_node removes the node and cascades its edges', async () => {
    const { auth } = await createVerifiedToken('write', 'Delete Agent');

    const createdA = await rpc(
      auth,
      rpcBody(1, 'tools/call', {
        name: 'upsert_node',
        arguments: { id: 'node-del-a', label: 'NODE-DEL-A', type: 'server' },
      }),
    );
    expect(createdA.status).toBe(200);

    const createdB = await rpc(
      auth,
      rpcBody(2, 'tools/call', {
        name: 'upsert_node',
        arguments: { id: 'node-del-b', label: 'NODE-DEL-B', type: 'server' },
      }),
    );
    expect(createdB.status).toBe(200);

    const edge = await rpc(
      auth,
      rpcBody(3, 'tools/call', {
        name: 'connect_nodes',
        arguments: { from: 'node-del-a', to: 'node-del-b' },
      }),
    );
    expect(edge.status).toBe(200);

    const deleted = await rpc(
      auth,
      rpcBody(4, 'tools/call', { name: 'delete_node', arguments: { id: 'node-del-a' } }),
    );
    expect(deleted.status).toBe(200);
    const deletedPayload = requireRecord(toolPayload(deleted.payload), 'delete payload');
    expect(deletedPayload.deleted).toBe('node-del-a');
    const removedEdges = deletedPayload.removedEdges;
    if (!Array.isArray(removedEdges)) throw new Error('Expected removedEdges array');
    expect(removedEdges).toContain('edge-node-del-a-node-del-b');

    const state = await store.readCmsState();
    expect(state.topology.nodes.some((node) => node.id === 'node-del-a')).toBe(false);
    expect(
      state.topology.edges.some(
        (entry) => entry.from === 'node-del-a' || entry.to === 'node-del-a',
      ),
    ).toBe(false);

    const missing = await rpc(
      auth,
      rpcBody(5, 'tools/call', { name: 'delete_node', arguments: { id: 'node-del-a' } }),
    );
    expect(missing.status).toBe(200);
    expect(rpcError(missing.payload).code).toBe(-32602);
  });
});

describe('MCP secret hygiene', () => {
  it('list_sources never exposes secretEnc or the plaintext secret', async () => {
    const secret = 'mcp-plaintext-secret-do-not-leak-9f3c1a';
    const created = await telemetry.createTelemetrySource(
      {
        name: 'MCP Glances',
        kind: 'glances',
        pollIntervalSec: 30,
        config: { baseUrl: 'http://127.0.0.1:9001' },
        secret,
      },
      null,
    );
    expect(created.hasSecret).toBe(true);
    expect(created.secretMode).toBe('encrypted');

    const { auth } = await createVerifiedToken('read', 'Sources Agent');
    const response = await rpc(auth, rpcBody(1, 'tools/call', { name: 'list_sources' }));
    expect(response.status).toBe(200);

    const payload = requireRecord(toolPayload(response.payload), 'sources payload');
    const rawSources = payload.sources;
    if (!Array.isArray(rawSources)) throw new Error('Expected sources array');
    const sources: unknown[] = rawSources;
    expect(sources).toHaveLength(1);
    const source = requireRecord(sources[0], 'source');
    expect(source.name).toBe('MCP Glances');
    expect(source.hasSecret).toBe(true);
    expect(source.secretMode).toBe('encrypted');

    const serialized = JSON.stringify(sources);
    expect(serialized).not.toContain('secretEnc');
    expect(serialized).not.toContain('secret_enc');
    expect(serialized).not.toContain('enc:v1');
    expect(serialized).not.toContain(secret);
  });
});

describe('MCP rate limiting', () => {
  it('allows 60 requests per minute and resets through the test hook', async () => {
    const { auth } = await createVerifiedToken('read', 'Rate Agent');
    const allowed = await Promise.all(
      Array.from({ length: 60 }, (_, index) => rpc(auth, rpcBody(index + 1, 'ping'))),
    );
    for (const outcome of allowed) {
      expect(outcome.status).toBe(200);
    }

    const limited = await rpc(auth, rpcBody(61, 'ping'));
    expect(limited.status).toBe(429);
    expect(rpcError(limited.payload).code).toBe(-32005);

    server.resetMcpRateLimiterForTests();
    const recovered = await rpc(auth, rpcBody(62, 'ping'));
    expect(recovered.status).toBe(200);
  });
});
