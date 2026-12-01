import type { NodeMetricUpdate, NodeStatus } from '../../types';
import { resolveStoredSecret } from '../secrets';
import type { RawTelemetrySource, SourceTestResult } from '../sources-store';
import { safeFetch } from '../ssrf';

const DOCKER_ENDPOINT_TYPE = 1;
const ENDPOINT_STATUS_UP = 1;

export interface PortainerNodeBinding {
  nodeId: string;
  serviceName: string;
}

interface PortainerConfig {
  baseUrl: string;
  endpointId: number | null;
}

interface PortainerEndpointInfo {
  id: number;
  name: string;
  type: number;
  status: number;
}

interface SwarmServiceSummary {
  id: string;
  name: string;
  image: string;
  desiredReplicas: number;
  runningTasks: number;
}

interface PortainerContainerSummary {
  names: string[];
  serviceLabel: string | null;
  state: string;
  image: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function readConfig(source: RawTelemetrySource): PortainerConfig {
  const baseUrlValue = source.config.baseUrl;
  const baseUrl = typeof baseUrlValue === 'string' ? baseUrlValue.trim().replace(/\/+$/, '') : '';
  if (baseUrl.length === 0) throw new Error('Portainer source is missing baseUrl');

  const endpointValue = source.config.endpointId;
  let endpointId: number | null = null;
  if (typeof endpointValue === 'number' && Number.isInteger(endpointValue) && endpointValue > 0) {
    endpointId = endpointValue;
  } else if (typeof endpointValue === 'string' && /^\d+$/.test(endpointValue.trim())) {
    const parsed = Number(endpointValue);
    if (Number.isInteger(parsed) && parsed > 0) endpointId = parsed;
  }

  return { baseUrl, endpointId };
}

function readApiKey(source: RawTelemetrySource): string {
  const apiKey = resolveStoredSecret(source.storedSecret);
  if (apiKey === null) {
    throw new Error(
      'Portainer API key is not configured. Add an encrypted secret or a ${PORTAINER_API_KEY} environment reference.',
    );
  }
  return apiKey;
}

async function fetchJson(config: PortainerConfig, apiKey: string, path: string): Promise<unknown> {
  const response = await safeFetch(`${config.baseUrl}${path}`, {
    headers: {
      Accept: 'application/json',
      'X-API-Key': apiKey,
      'User-Agent': 'isoPulse-portainer/1.0',
    },
    timeoutMs: 3000,
  });

  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Body already consumed.
    }
    throw new Error(`Portainer HTTP ${response.status} on ${path}`);
  }

  const payload: unknown = await response.json();
  return payload;
}

function parseEndpoints(payload: unknown): PortainerEndpointInfo[] {
  if (!Array.isArray(payload)) return [];
  const endpoints: PortainerEndpointInfo[] = [];
  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = toNumber(record.Id) ?? toNumber(record.id);
    if (id === null) continue;
    endpoints.push({
      id,
      name: asString(record.Name) ?? asString(record.name) ?? `endpoint-${id}`,
      type: toNumber(record.Type) ?? toNumber(record.type) ?? 0,
      status: toNumber(record.Status) ?? toNumber(record.status) ?? 0,
    });
  }
  return endpoints;
}

async function resolveEndpointId(config: PortainerConfig, apiKey: string): Promise<number> {
  if (config.endpointId !== null) return config.endpointId;

  const endpoints = parseEndpoints(await fetchJson(config, apiKey, '/api/endpoints'));
  if (endpoints.length === 0) throw new Error('No Docker endpoints found in Portainer');

  const dockerEndpoints = endpoints.filter((endpoint) => endpoint.type === DOCKER_ENDPOINT_TYPE);
  const candidates = dockerEndpoints.length > 0 ? dockerEndpoints : endpoints;
  const active =
    candidates.find((endpoint) => endpoint.status === ENDPOINT_STATUS_UP) ?? candidates[0];
  if (!active) throw new Error('No Docker endpoint available in Portainer');

  return active.id;
}

function parseTasksByService(payload: unknown): Map<string, number> {
  const runningByService = new Map<string, number>();
  if (!Array.isArray(payload)) return runningByService;

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;
    const serviceId = asString(record.ServiceID) ?? asString(record.ServiceId);
    if (!serviceId) continue;

    const status = asRecord(record.Status);
    const state = asString(status?.State) ?? asString(record.DesiredState) ?? '';
    if (state === 'running') {
      runningByService.set(serviceId, (runningByService.get(serviceId) ?? 0) + 1);
    }
  }
  return runningByService;
}

function parseServices(
  payload: unknown,
  runningByService: Map<string, number>,
): SwarmServiceSummary[] {
  if (!Array.isArray(payload)) return [];
  const services: SwarmServiceSummary[] = [];

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;

    const id = asString(record.ID) ?? asString(record.Id);
    const spec = asRecord(record.Spec);
    const name = asString(spec?.Name) ?? asString(record.ServiceName) ?? asString(record.Name);
    if (!id || !name) continue;

    const taskTemplate = asRecord(spec?.TaskTemplate);
    const containerSpec = asRecord(taskTemplate?.ContainerSpec);
    const image = asString(containerSpec?.Image) ?? '';

    const mode = asRecord(spec?.Mode) ?? asRecord(record.ServiceMode);
    const replicated = asRecord(mode?.Replicated);
    const desiredReplicas = toNumber(replicated?.Replicas) ?? 1;

    services.push({
      id,
      name,
      image,
      desiredReplicas,
      runningTasks: runningByService.get(id) ?? 0,
    });
  }

  return services;
}

async function loadServices(
  config: PortainerConfig,
  apiKey: string,
  endpointId: number,
): Promise<SwarmServiceSummary[] | null> {
  try {
    const [servicesPayload, tasksPayload] = await Promise.all([
      fetchJson(config, apiKey, `/api/endpoints/${endpointId}/docker/services`),
      fetchJson(config, apiKey, `/api/endpoints/${endpointId}/docker/tasks`),
    ]);
    return parseServices(servicesPayload, parseTasksByService(tasksPayload));
  } catch {
    // A non-Swarm endpoint rejects /services; containers remain the fallback.
    return null;
  }
}

function parseContainers(payload: unknown): PortainerContainerSummary[] {
  if (!Array.isArray(payload)) return [];
  const containers: PortainerContainerSummary[] = [];

  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record) continue;

    const names: string[] = [];
    if (Array.isArray(record.Names)) {
      for (const rawName of record.Names) {
        if (typeof rawName !== 'string') continue;
        names.push(rawName.startsWith('/') ? rawName.slice(1) : rawName);
      }
    }

    const labels = asRecord(record.Labels);
    const serviceLabel =
      asString(labels?.['com.docker.swarm.service.name']) ??
      asString(labels?.['com.docker.compose.service']);

    containers.push({
      names,
      serviceLabel,
      state: asString(record.State) ?? 'unknown',
      image: asString(record.Image) ?? '',
    });
  }

  return containers;
}

async function loadContainers(
  config: PortainerConfig,
  apiKey: string,
  endpointId: number,
): Promise<PortainerContainerSummary[] | null> {
  try {
    const payload = await fetchJson(
      config,
      apiKey,
      `/api/endpoints/${endpointId}/docker/containers/json?all=1`,
    );
    return parseContainers(payload);
  } catch {
    return null;
  }
}

function serviceNameMatches(bindingName: string, candidate: string): boolean {
  const wanted = bindingName.trim();
  if (wanted.length === 0) return false;
  if (candidate === wanted) return true;
  return candidate.endsWith(`_${wanted}`) || candidate.endsWith(`/${wanted}`);
}

function findService(
  services: SwarmServiceSummary[],
  serviceName: string,
): SwarmServiceSummary | null {
  return services.find((service) => serviceNameMatches(serviceName, service.name)) ?? null;
}

function findContainer(
  containers: PortainerContainerSummary[],
  serviceName: string,
): PortainerContainerSummary | null {
  return (
    containers.find((container) => {
      if (container.serviceLabel && serviceNameMatches(serviceName, container.serviceLabel)) {
        return true;
      }
      return container.names.some((name) => serviceNameMatches(serviceName, name));
    }) ?? null
  );
}

function swarmStatus(service: SwarmServiceSummary): NodeStatus {
  const { runningTasks, desiredReplicas } = service;
  if (desiredReplicas > 0 && runningTasks >= desiredReplicas) return 'healthy';
  if (runningTasks > 0 && runningTasks < desiredReplicas) return 'degraded';
  return 'down';
}

/**
 * Polls a Portainer endpoint once and maps every bound node to its Swarm
 * service state or standalone container state.
 */
export async function collectPortainerMetrics(
  source: RawTelemetrySource,
  bindings: PortainerNodeBinding[],
): Promise<NodeMetricUpdate[]> {
  if (bindings.length === 0) return [];

  const config = readConfig(source);
  const apiKey = readApiKey(source);
  const endpointId = await resolveEndpointId(config, apiKey);

  const [services, containers] = await Promise.all([
    loadServices(config, apiKey, endpointId),
    loadContainers(config, apiKey, endpointId),
  ]);

  if (services === null && containers === null) {
    throw new Error(`Portainer endpoint #${endpointId} is unreachable`);
  }

  const timestamp = Date.now();
  const updates: NodeMetricUpdate[] = [];

  for (const binding of bindings) {
    const service = services === null ? null : findService(services, binding.serviceName);
    if (service) {
      updates.push({
        nodeId: binding.nodeId,
        status: swarmStatus(service),
        metadata: {
          replicas: `${service.runningTasks}/${service.desiredReplicas}`,
          image: service.image,
          runtime: 'swarm',
        },
        sourceId: source.id,
        origin: 'measured',
        timestamp,
      });
      continue;
    }

    const container = containers === null ? null : findContainer(containers, binding.serviceName);
    if (container) {
      updates.push({
        nodeId: binding.nodeId,
        status: container.state === 'running' ? 'healthy' : 'down',
        metadata: {
          containerState: container.state,
          image: container.image,
          runtime: 'container',
        },
        sourceId: source.id,
        origin: 'measured',
        timestamp,
      });
      continue;
    }

    updates.push({
      nodeId: binding.nodeId,
      status: 'down',
      metadata: {
        replicas: '0/0',
        match: 'not-found',
        runtime: 'unknown',
      },
      sourceId: source.id,
      origin: 'measured',
      timestamp,
    });
  }

  return updates;
}

export async function testPortainerSource(source: RawTelemetrySource): Promise<SourceTestResult> {
  const startedAt = Date.now();
  try {
    const config = readConfig(source);
    const apiKey = readApiKey(source);
    const endpointId = await resolveEndpointId(config, apiKey);

    const [services, containers] = await Promise.all([
      loadServices(config, apiKey, endpointId),
      loadContainers(config, apiKey, endpointId),
    ]);

    if (services === null && containers === null) {
      throw new Error(`Portainer endpoint #${endpointId} is unreachable`);
    }

    const serviceCount = services?.length ?? 0;
    const containerCount = containers?.length ?? 0;
    const latencyMs = Date.now() - startedAt;
    const degraded = services === null || containers === null;

    return {
      ok: true,
      status: degraded ? 'degraded' : 'ok',
      latencyMs: round(latencyMs),
      message: `Portainer Endpoint #${endpointId} · ${serviceCount} services, ${containerCount} containers`,
      details: {
        endpointId,
        services: serviceCount,
        containers: containerCount,
      },
    };
  } catch (error) {
    return {
      ok: false,
      status: 'error',
      latencyMs: Date.now() - startedAt,
      message: errorMessage(error),
    };
  }
}
