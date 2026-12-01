import { hasRequiredScope, type ApiTokenScope, type VerifiedApiToken } from '../auth/tokens';
import type { CmsDocPage, CmsProject, CmsState } from '../cms/types';
import { readCmsState, writeCmsState } from '../cms/store';
import { getDb } from '../db';
import { auditLogs } from '../db/schema';
import { classifyEdgeLayer } from '../engine/types';
import {
  collectLiveTelemetryBatch,
  listTelemetrySources,
  testTelemetrySourceById,
} from '../telemetry/server';
import { validateTargetUrl } from '../telemetry/server/ssrf';
import type {
  NodeCloudflareBinding,
  NodeGlancesBinding,
  NodePortainerBinding,
  NodeProbeBinding,
  NodeTelemetryBinding,
  NodeType,
  NodeZabbixBinding,
  TelemetrySourceKind,
  TopologyEdge,
  TopologyGroup,
  TopologyNode,
} from '../telemetry/types';
import {
  boundsFromFrame,
  getZoneFrame,
  placeNodeFreeAuto,
  placeNodeInZoneAuto,
  placeZoneAuto,
  snapToGrid,
  type ZoneFrame,
} from './layout';

/**
 * Zero-dependency JSON-RPC 2.0 Streamable HTTP MCP handler.
 *
 * Every read/write goes to the real instance database (`readCmsState` /
 * `writeCmsState`), never the public demo dataset. Responses are shaped so no
 * secret material (encrypted blobs, password hashes, token hashes) can ever be
 * serialized.
 */

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_INFO = { name: 'isoPulse', version: '1.0.0' } as const;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
} as const;

const RATE_LIMIT_MAX_REQUESTS = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;

const DEFAULT_ZONE_COLOR = '#2C3036';
const DOC_SEARCH_LIMIT = 25;
const DOC_EXCERPT_RADIUS = 120;

const NODE_TYPES: readonly NodeType[] = [
  'internet',
  'cdn',
  'lb',
  'frontend',
  'server',
  'db',
  'cache',
  'storage',
];

const EDGE_LAYERS: readonly string[] = ['traffic', 'database', 'storage'];

type JsonRecord = Record<string, unknown>;
type JsonSchema = Record<string, unknown>;
type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

interface RateLimitWindow {
  count: number;
  resetAt: number;
}

interface ToolOutcome {
  result: unknown;
  summary: string;
}

interface McpToolDefinition {
  name: string;
  description: string;
  scope: ApiTokenScope;
  inputSchema: JsonSchema;
}

interface McpToolListEntry {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: {
    requiredScope: ApiTokenScope;
    readOnlyHint: boolean;
  };
}

interface DocSearchHit {
  kind: 'project' | 'page' | 'node';
  id: string;
  title: string;
  excerpt: string;
}

interface McpAuditEntry {
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  summary: string;
}

/** JSON-RPC error carrying the protocol code used by the transport. */
class McpError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'McpError';
    this.code = code;
  }
}

const rateLimitWindows = new Map<string, RateLimitWindow>();

/** Test hook: clears per-token rate limit windows. */
export function resetMcpRateLimiterForTests(): void {
  rateLimitWindows.clear();
}

function takeRateLimitSlot(tokenId: string): boolean {
  const now = Date.now();
  const current = rateLimitWindows.get(tokenId);

  if (!current || current.resetAt <= now) {
    rateLimitWindows.set(tokenId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (current.count >= RATE_LIMIT_MAX_REQUESTS) return false;

  current.count += 1;
  return true;
}

/**
 * MCP mutations are attributed to the API token, not to a browser session.
 * `recordAudit` is shaped around `AuthUser` (it always fills `actor_user_id`),
 * so token actors write the same audit row directly with a `mcp:<name>` actor.
 */
async function writeAuditLog(entry: McpAuditEntry): Promise<void> {
  const db = await getDb();
  await db.insert(auditLogs).values({
    actorUserId: entry.actorUserId,
    actorUsername: entry.actorUsername,
    action: entry.action,
    summary: entry.summary,
    createdAt: new Date().toISOString(),
  });
}

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidParams(message: string): McpError {
  return new McpError(-32602, message);
}

function readRequiredString(args: JsonRecord, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidParams(`"${key}" must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalString(args: JsonRecord, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidParams(`"${key}" must be a string`);
  return value.trim();
}

function readRequiredText(args: JsonRecord, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidParams(`"${key}" must be a non-empty string`);
  }
  return value;
}

function readOptionalText(args: JsonRecord, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidParams(`"${key}" must be a string`);
  return value;
}

function readOptionalNumber(args: JsonRecord, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidParams(`"${key}" must be a finite number`);
  }
  return value;
}

function readOptionalBoolean(args: JsonRecord, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw invalidParams(`"${key}" must be a boolean`);
  return value;
}

function readOptionalStringArray(args: JsonRecord, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalidParams(`"${key}" must be an array of strings`);

  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw invalidParams(`"${key}" must be an array of non-empty strings`);
    }
    result.push(entry.trim());
  }
  return result;
}

function readOptionalColor(args: JsonRecord, key: string): string | undefined {
  const value = readOptionalString(args, key);
  if (value === undefined) return undefined;
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw invalidParams(`"${key}" must be a #RRGGBB hex color`);
  }
  return value;
}

function readNodeType(args: JsonRecord, key: string): NodeType {
  const value = readRequiredString(args, key);
  for (const type of NODE_TYPES) {
    if (type === value) return type;
  }
  throw invalidParams(`"${key}" must be one of: ${NODE_TYPES.join(', ')}`);
}

function ensureNode(nodes: TopologyNode[], id: string): TopologyNode {
  const node = nodes.find((entry) => entry.id === id);
  if (!node) throw invalidParams(`Unknown node: ${id}`);
  return node;
}

function parseProbeBinding(value: unknown): NodeProbeBinding {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry.probe" must be an object');

  const url = readRequiredString(value, 'url');
  const probe: NodeProbeBinding = { url };

  const expectedStatus = readOptionalNumber(value, 'expectedStatus');
  if (expectedStatus !== undefined) {
    if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
      throw invalidParams('"telemetry.probe.expectedStatus" must be an HTTP status code');
    }
    probe.expectedStatus = expectedStatus;
  }

  const checkTls = readOptionalBoolean(value, 'checkTls');
  if (checkTls !== undefined) probe.checkTls = checkTls;

  return probe;
}

function parseGlancesBinding(value: unknown): NodeGlancesBinding {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry.glances" must be an object');

  const binding: NodeGlancesBinding = { sourceId: readRequiredString(value, 'sourceId') };
  const containerName = readOptionalString(value, 'containerName');
  if (containerName !== undefined) binding.containerName = containerName;
  return binding;
}

function parsePortainerBinding(value: unknown): NodePortainerBinding {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry.portainer" must be an object');

  return {
    sourceId: readRequiredString(value, 'sourceId'),
    serviceName: readRequiredString(value, 'serviceName'),
  };
}

function parseCloudflareBinding(value: unknown): NodeCloudflareBinding {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry.cloudflare" must be an object');

  const binding: NodeCloudflareBinding = { sourceId: readRequiredString(value, 'sourceId') };
  const zoneTag = readOptionalString(value, 'zoneTag');
  if (zoneTag !== undefined) binding.zoneTag = zoneTag;
  const hostname = readOptionalString(value, 'hostname');
  if (hostname !== undefined) binding.hostname = hostname;
  const lbPoolId = readOptionalString(value, 'lbPoolId');
  if (lbPoolId !== undefined) binding.lbPoolId = lbPoolId;
  return binding;
}

function parseZabbixItemMap(value: unknown): NonNullable<NodeZabbixBinding['itemMap']> {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry.zabbix.itemMap" must be an object');

  const itemMap: NonNullable<NodeZabbixBinding['itemMap']> = {};
  const cpuKey = readOptionalString(value, 'cpuKey');
  if (cpuKey !== undefined) itemMap.cpuKey = cpuKey;
  const memKey = readOptionalString(value, 'memKey');
  if (memKey !== undefined) itemMap.memKey = memKey;
  const netInKey = readOptionalString(value, 'netInKey');
  if (netInKey !== undefined) itemMap.netInKey = netInKey;
  const netOutKey = readOptionalString(value, 'netOutKey');
  if (netOutKey !== undefined) itemMap.netOutKey = netOutKey;
  return itemMap;
}

function parseZabbixBinding(value: unknown): NodeZabbixBinding {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry.zabbix" must be an object');

  const binding: NodeZabbixBinding = {
    sourceId: readRequiredString(value, 'sourceId'),
    hostId: readRequiredString(value, 'hostId'),
  };
  if (value.itemMap !== undefined && value.itemMap !== null) {
    binding.itemMap = parseZabbixItemMap(value.itemMap);
  }
  return binding;
}

function parseTelemetryBinding(value: unknown): NodeTelemetryBinding {
  if (!isJsonRecord(value)) throw invalidParams('"telemetry" must be an object');

  const binding: NodeTelemetryBinding = {};
  if (value.probe !== undefined && value.probe !== null) {
    binding.probe = parseProbeBinding(value.probe);
  }
  if (value.glances !== undefined && value.glances !== null) {
    binding.glances = parseGlancesBinding(value.glances);
  }
  if (value.portainer !== undefined && value.portainer !== null) {
    binding.portainer = parsePortainerBinding(value.portainer);
  }
  if (value.cloudflare !== undefined && value.cloudflare !== null) {
    binding.cloudflare = parseCloudflareBinding(value.cloudflare);
  }
  if (value.zabbix !== undefined && value.zabbix !== null) {
    binding.zabbix = parseZabbixBinding(value.zabbix);
  }

  return binding;
}

function stringField(description: string): JsonSchema {
  return { type: 'string', description };
}

function numberField(description: string): JsonSchema {
  return { type: 'number', description };
}

function stringListField(description: string): JsonSchema {
  return { type: 'array', description, items: { type: 'string' } };
}

function objectSchema(properties: JsonSchema, required: string[]): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}

function telemetryField(): JsonSchema {
  return {
    type: 'object',
    description: 'Real telemetry bindings. Credentials live in the source, never here.',
    additionalProperties: false,
    properties: {
      probe: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string' },
          expectedStatus: { type: 'number' },
          checkTls: { type: 'boolean' },
        },
        required: ['url'],
      },
      glances: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sourceId: { type: 'string' },
          containerName: { type: 'string' },
        },
        required: ['sourceId'],
      },
      portainer: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sourceId: { type: 'string' },
          serviceName: { type: 'string' },
        },
        required: ['sourceId', 'serviceName'],
      },
      cloudflare: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sourceId: { type: 'string' },
          zoneTag: { type: 'string' },
          hostname: { type: 'string' },
          lbPoolId: { type: 'string' },
        },
        required: ['sourceId'],
      },
      zabbix: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sourceId: { type: 'string' },
          hostId: { type: 'string' },
          itemMap: {
            type: 'object',
            additionalProperties: false,
            properties: {
              cpuKey: { type: 'string' },
              memKey: { type: 'string' },
              netInKey: { type: 'string' },
              netOutKey: { type: 'string' },
            },
          },
        },
        required: ['sourceId', 'hostId'],
      },
    },
  };
}

const TOOLS: McpToolDefinition[] = [
  {
    name: 'get_topology',
    scope: 'read',
    description:
      'Read the real instance topology (zones, nodes and edges) as persisted in SQLite. Optionally filter by project or zone.',
    inputSchema: objectSchema(
      {
        projectId: stringField('Only return nodes linked to this project id.'),
        groupId: stringField('Only return nodes and the zone with this id.'),
      },
      [],
    ),
  },
  {
    name: 'get_live_metrics',
    scope: 'read',
    description:
      'Collect one live telemetry batch for the real topology using the configured sources. Secrets are never included.',
    inputSchema: objectSchema({}, []),
  },
  {
    name: 'search_docs',
    scope: 'read',
    description:
      'Full-text search across project docs, documentation pages/runbooks and node documentation.',
    inputSchema: objectSchema(
      {
        query: stringField('Case-insensitive text to look for.'),
      },
      ['query'],
    ),
  },
  {
    name: 'list_sources',
    scope: 'read',
    description:
      'List configured telemetry sources with their secret-free public metadata (no secret values are returned).',
    inputSchema: objectSchema({}, []),
  },
  {
    name: 'upsert_zone',
    scope: 'write',
    description:
      'Create or update a CAD zone. New zones are auto-placed two units right of the existing ones when x/z are omitted.',
    inputSchema: objectSchema(
      {
        id: stringField('Stable zone id.'),
        label: stringField('Human readable zone label.'),
        x: numberField('Zone center X. Auto-placed when omitted.'),
        z: numberField('Zone center Z. Defaults to 0 when auto-placed.'),
        width: numberField('Zone width in grid units. Defaults to 8.'),
        depth: numberField('Zone depth in grid units. Defaults to 6.'),
        color: stringField('Zone border color as #RRGGBB.'),
        categoryIds: stringListField('Category ids assigned to the zone.'),
      },
      ['id', 'label'],
    ),
  },
  {
    name: 'upsert_node',
    scope: 'write',
    description:
      'Create or update a topology node. When x or z is omitted the node is auto-placed inside its zone (expanding the zone if full) or in free space.',
    inputSchema: objectSchema(
      {
        id: stringField('Stable node id.'),
        label: stringField('Human readable node label.'),
        type: {
          type: 'string',
          enum: [...NODE_TYPES],
          description: 'Node type.',
        },
        groupId: stringField('Zone id that contains the node.'),
        x: numberField('Node X. Auto-placed when omitted.'),
        z: numberField('Node Z. Auto-placed when omitted.'),
        ip: stringField('Management IP address.'),
        hostname: stringField('DNS hostname.'),
        color: stringField('Node body color as #RRGGBB.'),
        docs: stringField('Markdown documentation for the node.'),
        categoryIds: stringListField('Category ids assigned to the node.'),
      },
      ['id', 'label', 'type'],
    ),
  },
  {
    name: 'delete_node',
    scope: 'write',
    description: 'Delete a node and every edge connected to it.',
    inputSchema: objectSchema({ id: stringField('Node id to delete.') }, ['id']),
  },
  {
    name: 'connect_nodes',
    scope: 'write',
    description:
      'Connect two existing nodes with an edge. Duplicate edges (in either direction) are reused instead of duplicated.',
    inputSchema: objectSchema(
      {
        from: stringField('Source node id.'),
        to: stringField('Target node id.'),
        id: stringField('Optional edge id; defaults to edge-<from>-<to>.'),
        layer: {
          type: 'string',
          enum: [...EDGE_LAYERS],
          description: 'Visual layer hint (traffic, database or storage).',
        },
        label: stringField('Optional edge label.'),
      },
      ['from', 'to'],
    ),
  },
  {
    name: 'upsert_project',
    scope: 'write',
    description:
      'Create or update a project. When nodeIds is provided the project link is synchronised onto those nodes.',
    inputSchema: objectSchema(
      {
        id: stringField('Stable project id.'),
        name: stringField('Project display name.'),
        code: stringField('Short project code.'),
        description: stringField('Project summary.'),
        color: stringField('Optional accent color (visual only).'),
        nodeIds: stringListField('Node ids linked to the project.'),
        docs: stringField('Project Markdown documentation.'),
      },
      ['id', 'name'],
    ),
  },
  {
    name: 'upsert_runbook',
    scope: 'write',
    description: 'Create or update a Markdown runbook / documentation page.',
    inputSchema: objectSchema(
      {
        id: stringField('Stable page id.'),
        title: stringField('Page title.'),
        content: stringField('Markdown body.'),
        projectId: stringField('Project the runbook belongs to.'),
        nodeId: stringField('Node the runbook belongs to.'),
        tags: stringListField('Optional tags (accepted for API parity).'),
      },
      ['id', 'title', 'content'],
    ),
  },
  {
    name: 'bind_node_telemetry',
    scope: 'write',
    description:
      'Attach probe/glances/portainer/cloudflare/zabbix telemetry bindings to a node. Referenced telemetry sources must exist.',
    inputSchema: objectSchema(
      {
        nodeId: stringField('Node id.'),
        telemetry: telemetryField(),
      },
      ['nodeId', 'telemetry'],
    ),
  },
  {
    name: 'test_source',
    scope: 'admin',
    description:
      'Run the existing SSRF-safe connectivity test for a telemetry source and record its status.',
    inputSchema: objectSchema({ sourceId: stringField('Telemetry source id.') }, ['sourceId']),
  },
];

function toToolListEntry(tool: McpToolDefinition): McpToolListEntry {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      requiredScope: tool.scope,
      readOnlyHint: tool.scope === 'read',
    },
  };
}

async function runGetTopology(args: JsonRecord): Promise<ToolOutcome> {
  const projectId = readOptionalString(args, 'projectId');
  const groupId = readOptionalString(args, 'groupId');
  const state = await readCmsState();

  let nodes = state.topology.nodes;
  if (groupId !== undefined) {
    nodes = nodes.filter((node) => node.groupId === groupId);
  }
  if (projectId !== undefined) {
    nodes = nodes.filter((node) => node.projectIds?.includes(projectId) === true);
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const groupIds = new Set(nodes.map((node) => node.groupId));
  const groups = state.topology.groups.filter(
    (group) =>
      (groupId === undefined || group.id === groupId) &&
      (projectId === undefined || groupIds.has(group.id)),
  );
  const edges = state.topology.edges.filter(
    (edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to),
  );

  return {
    result: { groups, nodes, edges, updatedAt: state.updatedAt },
    summary: `Read topology (${nodes.length} nodes, ${edges.length} edges)`,
  };
}

async function runGetLiveMetrics(): Promise<ToolOutcome> {
  const state = await readCmsState();
  const batch = await collectLiveTelemetryBatch(state.topology);
  const nodes = batch.nodes ?? [];
  const edges = batch.edges ?? [];

  return {
    result: {
      mode: batch.mode ?? 'live',
      generatedAt: batch.generatedAt ?? Date.now(),
      nodes,
      edges,
    },
    summary: `Read live metrics (${nodes.length} nodes, ${edges.length} edges)`,
  };
}

function buildExcerpt(text: string, needle: string): string {
  const index = text.toLowerCase().indexOf(needle);
  if (index < 0) return text.slice(0, DOC_EXCERPT_RADIUS * 2).trim();

  const start = Math.max(0, index - DOC_EXCERPT_RADIUS);
  const end = Math.min(text.length, index + needle.length + DOC_EXCERPT_RADIUS);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

async function runSearchDocs(args: JsonRecord): Promise<ToolOutcome> {
  const query = readRequiredString(args, 'query');
  const needle = query.toLowerCase();
  const state = await readCmsState();
  const hits: DocSearchHit[] = [];

  for (const project of state.projects) {
    const haystack = `${project.name}\n${project.description ?? ''}\n${project.docsMarkdown}`;
    if (!haystack.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: 'project',
      id: project.id,
      title: project.name,
      excerpt: buildExcerpt(project.docsMarkdown, needle),
    });
  }

  for (const page of state.pages ?? []) {
    const haystack = `${page.title}\n${page.summary ?? ''}\n${page.docsMarkdown}`;
    if (!haystack.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: 'page',
      id: page.id,
      title: page.title,
      excerpt: buildExcerpt(page.docsMarkdown, needle),
    });
  }

  for (const node of state.topology.nodes) {
    const docs = node.docsMarkdown ?? '';
    const haystack = `${node.label}\n${docs}`;
    if (!haystack.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: 'node',
      id: node.id,
      title: `${node.label} (${node.id})`,
      excerpt: buildExcerpt(docs, needle),
    });
  }

  return {
    result: { query, total: hits.length, results: hits.slice(0, DOC_SEARCH_LIMIT) },
    summary: `Searched docs for "${query}" (${hits.length} hits)`,
  };
}

async function runListSources(): Promise<ToolOutcome> {
  const sources = await listTelemetrySources(true);
  return {
    result: { sources },
    summary: `Listed ${sources.length} telemetry sources`,
  };
}

async function runUpsertZone(args: JsonRecord): Promise<ToolOutcome> {
  const id = readRequiredString(args, 'id');
  const label = readRequiredString(args, 'label');
  const state = await readCmsState();

  const existingIndex = state.topology.groups.findIndex((group) => group.id === id);
  const existing = existingIndex >= 0 ? state.topology.groups[existingIndex] : undefined;

  const width = readOptionalNumber(args, 'width') ?? existing?.bounds[2] ?? 8;
  const depth = readOptionalNumber(args, 'depth') ?? existing?.bounds[3] ?? 6;
  if (width <= 0 || depth <= 0) {
    throw invalidParams('"width" and "depth" must be positive numbers');
  }

  const providedX = readOptionalNumber(args, 'x');
  const providedZ = readOptionalNumber(args, 'z');
  const existingFrame = existing ? getZoneFrame(existing) : null;
  const fallback = existingFrame ?? placeZoneAuto(state.topology.groups, width, depth);

  const frame: ZoneFrame = {
    x: snapToGrid(providedX ?? fallback.x),
    z: snapToGrid(providedZ ?? fallback.z),
    width: snapToGrid(width),
    depth: snapToGrid(depth),
  };

  const color = readOptionalColor(args, 'color') ?? existing?.color ?? DEFAULT_ZONE_COLOR;
  const categoryIds = readOptionalStringArray(args, 'categoryIds') ?? existing?.categoryIds;

  const group: TopologyGroup = { id, label, color, bounds: boundsFromFrame(frame) };
  if (categoryIds !== undefined) group.categoryIds = categoryIds;
  if (existing?.description !== undefined) group.description = existing.description;

  const groups = state.topology.groups.slice();
  if (existingIndex >= 0) {
    groups[existingIndex] = group;
  } else {
    groups.push(group);
  }

  await writeCmsState({ ...state, topology: { ...state.topology, groups } });

  return {
    result: { group, created: existingIndex < 0 },
    summary: `${existingIndex < 0 ? 'Created' : 'Updated'} zone ${id} (${label})`,
  };
}

async function runUpsertNode(args: JsonRecord): Promise<ToolOutcome> {
  const id = readRequiredString(args, 'id');
  const label = readRequiredString(args, 'label');
  const type = readNodeType(args, 'type');
  const groupId = readOptionalString(args, 'groupId');
  const state = await readCmsState();

  const existingIndex = state.topology.nodes.findIndex((node) => node.id === id);
  const existing = existingIndex >= 0 ? state.topology.nodes[existingIndex] : undefined;

  const groups = state.topology.groups.slice();
  const nodesWithoutSelf = state.topology.nodes.filter((node) => node.id !== id);

  const requestedGroupId = groupId ?? existing?.groupId;
  let group: TopologyGroup | null = null;
  let groupIndex = -1;
  if (requestedGroupId !== undefined && requestedGroupId.length > 0) {
    groupIndex = groups.findIndex((entry) => entry.id === requestedGroupId);
    group = groupIndex >= 0 ? groups[groupIndex] : null;
    if (group === null && groupId !== undefined) {
      throw invalidParams(`Unknown zone: ${requestedGroupId}`);
    }
  }

  const providedX = readOptionalNumber(args, 'x');
  const providedZ = readOptionalNumber(args, 'z');
  let x = providedX;
  let z = providedZ;

  if (x === undefined || z === undefined) {
    if (group !== null) {
      const placed = placeNodeInZoneAuto(nodesWithoutSelf, group);
      if (placed.updatedGroup !== group) groups[groupIndex] = placed.updatedGroup;
      x = x ?? placed.x;
      z = z ?? placed.z;
    } else {
      const placed = placeNodeFreeAuto(nodesWithoutSelf);
      x = x ?? placed.x;
      z = z ?? placed.z;
    }
  }

  const color = readOptionalColor(args, 'color') ?? existing?.color;
  const ip = readOptionalString(args, 'ip') ?? existing?.ip;
  const hostname = readOptionalString(args, 'hostname') ?? existing?.hostname;
  const docs = readOptionalText(args, 'docs') ?? existing?.docsMarkdown;
  const categoryIds = readOptionalStringArray(args, 'categoryIds') ?? existing?.categoryIds;

  const node: TopologyNode = {
    id,
    label,
    type,
    groupId: group?.id ?? existing?.groupId ?? '',
    position: [snapToGrid(x), snapToGrid(z)],
  };
  if (color !== undefined) node.color = color;
  if (ip !== undefined) node.ip = ip;
  if (hostname !== undefined) node.hostname = hostname;
  if (docs !== undefined) node.docsMarkdown = docs;
  if (categoryIds !== undefined) node.categoryIds = categoryIds;
  if (existing?.projectIds !== undefined) node.projectIds = existing.projectIds;
  if (existing?.links !== undefined) node.links = existing.links;
  if (existing?.telemetry !== undefined) node.telemetry = existing.telemetry;

  const nodes = state.topology.nodes.slice();
  if (existingIndex >= 0) {
    nodes[existingIndex] = node;
  } else {
    nodes.push(node);
  }

  await writeCmsState({ ...state, topology: { ...state.topology, nodes, groups } });

  return {
    result: { node, created: existingIndex < 0 },
    summary: `${existingIndex < 0 ? 'Created' : 'Updated'} node ${id} (${label})`,
  };
}

async function runDeleteNode(args: JsonRecord): Promise<ToolOutcome> {
  const id = readRequiredString(args, 'id');
  const state = await readCmsState();

  if (!state.topology.nodes.some((node) => node.id === id)) {
    throw invalidParams(`Unknown node: ${id}`);
  }

  const nodes = state.topology.nodes.filter((node) => node.id !== id);
  const removedEdges = state.topology.edges
    .filter((edge) => edge.from === id || edge.to === id)
    .map((edge) => edge.id);
  const edges = state.topology.edges.filter((edge) => edge.from !== id && edge.to !== id);

  await writeCmsState({ ...state, topology: { ...state.topology, nodes, edges } });

  return {
    result: { deleted: id, removedEdges },
    summary: `Deleted node ${id} and ${removedEdges.length} edge(s)`,
  };
}

async function runConnectNodes(args: JsonRecord): Promise<ToolOutcome> {
  const from = readRequiredString(args, 'from');
  const to = readRequiredString(args, 'to');
  if (from === to) throw invalidParams('"from" and "to" must be different nodes');

  const layerHint = readOptionalString(args, 'layer');
  if (layerHint !== undefined && !EDGE_LAYERS.includes(layerHint)) {
    throw invalidParams(`"layer" must be one of: ${EDGE_LAYERS.join(', ')}`);
  }
  // Labels are accepted for API parity; `TopologyEdge` only persists id/from/to.
  readOptionalString(args, 'label');

  const state = await readCmsState();
  const fromNode = ensureNode(state.topology.nodes, from);
  const toNode = ensureNode(state.topology.nodes, to);
  const layer = layerHint ?? classifyEdgeLayer(fromNode, toNode);

  const duplicate = state.topology.edges.find(
    (edge) => (edge.from === from && edge.to === to) || (edge.from === to && edge.to === from),
  );
  if (duplicate) {
    return {
      result: { edge: duplicate, created: false, layer },
      summary: `Reused existing edge ${duplicate.id} (${from} <-> ${to})`,
    };
  }

  const edgeId = readOptionalString(args, 'id') ?? `edge-${from}-${to}`;
  if (state.topology.edges.some((edge) => edge.id === edgeId)) {
    throw invalidParams(`An edge with id "${edgeId}" already exists`);
  }

  const edge: TopologyEdge = { id: edgeId, from, to };
  await writeCmsState({
    ...state,
    topology: { ...state.topology, edges: [...state.topology.edges, edge] },
  });

  return {
    result: { edge, created: true, layer },
    summary: `Connected ${from} -> ${to}`,
  };
}

async function runUpsertProject(args: JsonRecord): Promise<ToolOutcome> {
  const id = readRequiredString(args, 'id');
  const name = readRequiredString(args, 'name');
  const state = await readCmsState();

  const existingIndex = state.projects.findIndex((project) => project.id === id);
  const existing = existingIndex >= 0 ? state.projects[existingIndex] : undefined;
  const nodeIds = readOptionalStringArray(args, 'nodeIds');

  if (nodeIds !== undefined) {
    for (const nodeId of nodeIds) ensureNode(state.topology.nodes, nodeId);
  }

  const code = readOptionalString(args, 'code') ?? existing?.code ?? id.toUpperCase();
  const description = readOptionalText(args, 'description') ?? existing?.description;
  const docs = readOptionalText(args, 'docs') ?? existing?.docsMarkdown ?? '';

  const project: CmsProject = {
    id,
    name,
    code,
    categoryIds: existing?.categoryIds ?? [],
    docsMarkdown: docs,
  };
  if (description !== undefined) project.description = description;
  if (existing?.repoUrl !== undefined) project.repoUrl = existing.repoUrl;
  if (existing?.links !== undefined) project.links = existing.links;

  const projects = state.projects.slice();
  if (existingIndex >= 0) {
    projects[existingIndex] = project;
  } else {
    projects.push(project);
  }

  const nodes = state.topology.nodes.map((node) => {
    if (nodeIds === undefined) return node;

    const current = node.projectIds ?? [];
    const linked = current.includes(id);
    const shouldLink = nodeIds.includes(node.id);
    if (linked === shouldLink) return node;

    const projectIds = shouldLink ? [...current, id] : current.filter((entry) => entry !== id);
    return { ...node, projectIds };
  });

  await writeCmsState({ ...state, projects, topology: { ...state.topology, nodes } });

  return {
    result: { project, linkedNodes: nodeIds ?? [] },
    summary: `${existingIndex < 0 ? 'Created' : 'Updated'} project ${id} (${name})`,
  };
}

async function runUpsertRunbook(args: JsonRecord): Promise<ToolOutcome> {
  const id = readRequiredString(args, 'id');
  const title = readRequiredString(args, 'title');
  const content = readRequiredText(args, 'content');
  const projectId = readOptionalString(args, 'projectId');
  const nodeId = readOptionalString(args, 'nodeId');
  // `tags` is accepted for API parity; `CmsDocPage` has no tag column.
  readOptionalStringArray(args, 'tags');

  const state = await readCmsState();
  const pages = state.pages ?? [];
  const existingIndex = pages.findIndex((page) => page.id === id);
  const existing = existingIndex >= 0 ? pages[existingIndex] : undefined;

  if (projectId !== undefined && !state.projects.some((entry) => entry.id === projectId)) {
    throw invalidParams(`Unknown project: ${projectId}`);
  }
  if (nodeId !== undefined) ensureNode(state.topology.nodes, nodeId);

  const page: CmsDocPage = {
    id,
    title,
    categoryIds: existing?.categoryIds ?? [],
    projectIds: projectId !== undefined ? [projectId] : (existing?.projectIds ?? []),
    nodeIds: nodeId !== undefined ? [nodeId] : (existing?.nodeIds ?? []),
    docsMarkdown: content,
    updatedAt: new Date().toISOString(),
  };
  if (existing?.summary !== undefined) page.summary = existing.summary;
  if (existing?.links !== undefined) page.links = existing.links;

  const nextPages = pages.slice();
  if (existingIndex >= 0) {
    nextPages[existingIndex] = page;
  } else {
    nextPages.push(page);
  }

  await writeCmsState({ ...state, pages: nextPages });

  return {
    result: { page, created: existingIndex < 0 },
    summary: `${existingIndex < 0 ? 'Created' : 'Updated'} runbook ${id} (${title})`,
  };
}

function assertSourceKind(
  sourceKinds: Map<string, TelemetrySourceKind>,
  sourceId: string,
  expected: TelemetrySourceKind,
  binding: string,
): void {
  const kind = sourceKinds.get(sourceId);
  if (kind === undefined) throw invalidParams(`Unknown telemetry source: ${sourceId}`);
  if (kind !== expected) {
    throw invalidParams(`Telemetry source "${sourceId}" is not a ${binding} source`);
  }
}

async function runBindNodeTelemetry(
  args: JsonRecord,
  auth: VerifiedApiToken,
): Promise<ToolOutcome> {
  const nodeId = readRequiredString(args, 'nodeId');
  const telemetry = parseTelemetryBinding(args.telemetry);

  if (telemetry.probe !== undefined) {
    // A probe URL makes the server issue an outbound request on every poll, so
    // binding one is an admin-only action and must pass the anti-SSRF guard at
    // write time (SEC-05), not only when the probe is later executed.
    if (!hasRequiredScope(auth.scope, 'admin')) {
      throw new McpError(-32003, 'Admin scope required to bind active probe URLs');
    }

    const validation = await validateTargetUrl(telemetry.probe.url);
    if (!validation.ok) {
      throw invalidParams(
        `Unsafe telemetry probe URL: ${validation.error ?? 'blocked by the anti-SSRF policy'}`,
      );
    }
  }

  const state = await readCmsState();

  const index = state.topology.nodes.findIndex((node) => node.id === nodeId);
  if (index < 0) throw invalidParams(`Unknown node: ${nodeId}`);

  const sources = await listTelemetrySources(true);
  const sourceKinds = new Map<string, TelemetrySourceKind>();
  for (const source of sources) sourceKinds.set(source.id, source.kind);

  if (telemetry.glances !== undefined) {
    assertSourceKind(sourceKinds, telemetry.glances.sourceId, 'glances', 'glances');
  }
  if (telemetry.portainer !== undefined) {
    assertSourceKind(sourceKinds, telemetry.portainer.sourceId, 'portainer', 'portainer');
  }
  if (telemetry.cloudflare !== undefined) {
    assertSourceKind(sourceKinds, telemetry.cloudflare.sourceId, 'cloudflare', 'cloudflare');
  }
  if (telemetry.zabbix !== undefined) {
    assertSourceKind(sourceKinds, telemetry.zabbix.sourceId, 'zabbix', 'zabbix');
  }

  const nodes = state.topology.nodes.slice();
  nodes[index] = { ...nodes[index], telemetry };
  await writeCmsState({ ...state, topology: { ...state.topology, nodes } });

  return {
    result: { nodeId, telemetry },
    summary: `Bound telemetry to node ${nodeId}`,
  };
}

async function runTestSource(args: JsonRecord): Promise<ToolOutcome> {
  const sourceId = readRequiredString(args, 'sourceId');
  const result = await testTelemetrySourceById(sourceId);
  if (result === null) throw invalidParams(`Unknown telemetry source: ${sourceId}`);

  return {
    result: { sourceId, ...result },
    summary: `Tested telemetry source ${sourceId} (${result.status})`,
  };
}

function runTool(name: string, args: JsonRecord, auth: VerifiedApiToken): Promise<ToolOutcome> {
  switch (name) {
    case 'get_topology':
      return runGetTopology(args);
    case 'get_live_metrics':
      return runGetLiveMetrics();
    case 'search_docs':
      return runSearchDocs(args);
    case 'list_sources':
      return runListSources();
    case 'upsert_zone':
      return runUpsertZone(args);
    case 'upsert_node':
      return runUpsertNode(args);
    case 'delete_node':
      return runDeleteNode(args);
    case 'connect_nodes':
      return runConnectNodes(args);
    case 'upsert_project':
      return runUpsertProject(args);
    case 'upsert_runbook':
      return runUpsertRunbook(args);
    case 'bind_node_telemetry':
      return runBindNodeTelemetry(args, auth);
    case 'test_source':
      return runTestSource(args);
    default:
      throw invalidParams(`Unknown tool: ${name}`);
  }
}

async function handleToolsCall(params: unknown, auth: VerifiedApiToken): Promise<unknown> {
  if (!isJsonRecord(params)) throw invalidParams('tools/call requires an object params payload');

  const name = readRequiredString(params, 'name');
  const tool = TOOLS.find((entry) => entry.name === name);
  if (!tool) throw invalidParams(`Unknown tool: ${name}`);
  if (!hasRequiredScope(auth.scope, tool.scope)) {
    throw new McpError(-32003, 'Insufficient token scope');
  }

  const rawArguments = params.arguments;
  let args: JsonRecord = {};
  if (rawArguments !== undefined && rawArguments !== null) {
    if (!isJsonRecord(rawArguments)) throw invalidParams('"arguments" must be an object');
    args = rawArguments;
  }

  const outcome = await runTool(name, args, auth);

  if (tool.scope !== 'read') {
    await writeAuditLog({
      actorUserId: null,
      actorUsername: `mcp:${auth.name}`,
      action: `mcp.${name}`,
      summary: outcome.summary,
    });
  }

  return { content: [{ type: 'text', text: JSON.stringify(outcome.result, null, 2) }] };
}

const MCP_RESOURCES = [
  {
    uri: 'isopulse://topology',
    name: 'isoPulse topology',
    description: 'Zones, nodes and edges of the real instance topology.',
    mimeType: 'application/json',
  },
  {
    uri: 'isopulse://metrics',
    name: 'isoPulse live metrics',
    description: 'Latest live telemetry batch for the real topology (secret-free).',
    mimeType: 'application/json',
  },
  {
    uri: 'isopulse://docs',
    name: 'isoPulse documentation',
    description: 'Project docs, runbooks and node documentation in Markdown.',
    mimeType: 'application/json',
  },
] as const;

function collectDocs(state: CmsState): unknown {
  return {
    projects: state.projects.map((project) => ({
      id: project.id,
      name: project.name,
      docsMarkdown: project.docsMarkdown,
      links: project.links ?? [],
    })),
    pages: (state.pages ?? []).map((page) => ({
      id: page.id,
      title: page.title,
      summary: page.summary ?? null,
      docsMarkdown: page.docsMarkdown,
      links: page.links ?? [],
    })),
    nodes: state.topology.nodes
      .filter((node) => (node.docsMarkdown ?? '').length > 0)
      .map((node) => ({
        id: node.id,
        label: node.label,
        docsMarkdown: node.docsMarkdown ?? '',
      })),
  };
}

async function readResource(uri: string): Promise<unknown> {
  const state = await readCmsState();

  switch (uri) {
    case 'isopulse://topology':
      return state.topology;
    case 'isopulse://metrics': {
      const batch = await collectLiveTelemetryBatch(state.topology);
      return {
        mode: batch.mode ?? 'live',
        generatedAt: batch.generatedAt ?? Date.now(),
        nodes: batch.nodes ?? [],
        edges: batch.edges ?? [],
      };
    }
    case 'isopulse://docs':
      return collectDocs(state);
    default:
      throw invalidParams(`Unknown resource: ${uri}`);
  }
}

async function handleResourcesRead(params: unknown): Promise<unknown> {
  if (!isJsonRecord(params))
    throw invalidParams('resources/read requires an object params payload');
  const uri = readRequiredString(params, 'uri');
  const data = await readResource(uri);

  return {
    contents: [
      {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function emptyAcceptedResponse(): Response {
  return new Response(null, { status: 202, headers: JSON_HEADERS });
}

function resultResponse(id: JsonRpcId, result: unknown): Response {
  return jsonResponse({ jsonrpc: '2.0', id, result });
}

function errorResponse(id: JsonRpcId, code: number, message: string, status = 200): Response {
  return jsonResponse({ jsonrpc: '2.0', id, error: { code, message } }, status);
}

function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  if (!isJsonRecord(value)) return false;
  if (value.jsonrpc !== '2.0') return false;
  if (typeof value.method !== 'string' || value.method.length === 0) return false;

  const id = value.id;
  return id === undefined || id === null || typeof id === 'string' || typeof id === 'number';
}

/**
 * Handles one JSON-RPC 2.0 MCP request. Returns a ready HTTP response:
 * `200` for results/errors, `202` for notifications and `429` when the token
 * exceeds 60 requests per minute.
 */
export async function handleMcpJsonRpc(body: unknown, auth: VerifiedApiToken): Promise<Response> {
  if (!takeRateLimitSlot(auth.id)) {
    return errorResponse(null, -32005, 'Rate limit exceeded: 60 requests per minute', 429);
  }

  if (Array.isArray(body)) {
    return errorResponse(null, -32600, 'Batch JSON-RPC requests are not supported');
  }
  if (!isJsonRpcRequest(body)) {
    return errorResponse(null, -32600, 'Invalid JSON-RPC 2.0 request');
  }

  const request = body;
  const id = request.id ?? null;

  try {
    if (request.method === 'notifications/initialized') {
      return emptyAcceptedResponse();
    }
    if (id === null) {
      // JSON-RPC notifications are fire-and-forget.
      return emptyAcceptedResponse();
    }

    switch (request.method) {
      case 'initialize':
        return resultResponse(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          serverInfo: MCP_SERVER_INFO,
        });
      case 'ping':
        return resultResponse(id, {});
      case 'tools/list':
        return resultResponse(id, {
          tools: TOOLS.filter((tool) => hasRequiredScope(auth.scope, tool.scope)).map(
            toToolListEntry,
          ),
        });
      case 'tools/call':
        return resultResponse(id, await handleToolsCall(request.params, auth));
      case 'resources/list':
        return resultResponse(id, { resources: MCP_RESOURCES });
      case 'resources/read':
        return resultResponse(id, await handleResourcesRead(request.params));
      default:
        return errorResponse(id, -32601, `Method not found: ${request.method}`);
    }
  } catch (error) {
    if (error instanceof McpError) {
      return errorResponse(id, error.code, error.message);
    }
    const message = error instanceof Error ? error.message : 'Internal error';
    return errorResponse(id, -32603, message);
  }
}
