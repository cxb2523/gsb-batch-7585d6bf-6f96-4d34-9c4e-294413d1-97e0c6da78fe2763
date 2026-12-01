import type { APIRoute } from 'astro';
import {
  deleteTelemetrySource,
  getTelemetrySourceById,
  updateTelemetrySource,
} from '../../../core/telemetry/server';
import type { TelemetrySourceKind } from '../../../core/telemetry/types';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

/** Structural mirror of `Partial<TelemetrySourceWriteInput>` from core/telemetry/server. */
interface SourcePatch {
  name?: string;
  kind?: TelemetrySourceKind;
  enabled?: boolean;
  pollIntervalSec?: number;
  config?: Record<string, string | number | boolean>;
  secret?: string;
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTelemetrySourceKind(value: unknown): value is TelemetrySourceKind {
  return (
    value === 'active_probe' ||
    value === 'glances' ||
    value === 'portainer' ||
    value === 'cloudflare' ||
    value === 'zabbix'
  );
}

function parseConfig(value: unknown): Record<string, string | number | boolean> | null {
  if (!isRecord(value)) return null;

  const config: Record<string, string | number | boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      config[key] = entry;
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      config[key] = entry;
    } else {
      return null;
    }
  }
  return config;
}

function parseSourcePatch(raw: unknown): ParseResult<SourcePatch> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Invalid telemetry source payload' };
  }

  const patch: SourcePatch = {};

  if (raw.name !== undefined) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (name.length === 0 || name.length > 120) {
      return { ok: false, error: 'Name must be between 1 and 120 characters' };
    }
    patch.name = name;
  }

  if (raw.kind !== undefined) {
    if (!isTelemetrySourceKind(raw.kind)) {
      return {
        ok: false,
        error: 'Kind must be active_probe, glances, portainer, cloudflare, or zabbix',
      };
    }
    patch.kind = raw.kind;
  }

  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      return { ok: false, error: 'Enabled must be a boolean' };
    }
    patch.enabled = raw.enabled;
  }

  if (raw.pollIntervalSec !== undefined) {
    const interval = raw.pollIntervalSec;
    if (
      typeof interval !== 'number' ||
      !Number.isInteger(interval) ||
      interval < 5 ||
      interval > 300
    ) {
      return { ok: false, error: 'Poll interval must be an integer between 5 and 300 seconds' };
    }
    patch.pollIntervalSec = interval;
  }

  if (raw.config !== undefined) {
    const config = parseConfig(raw.config);
    if (config === null) {
      return { ok: false, error: 'Config must be an object of string, number, or boolean values' };
    }
    patch.config = config;
  }

  if (raw.secret !== undefined) {
    if (typeof raw.secret !== 'string') {
      return { ok: false, error: 'Secret must be a string' };
    }
    // An empty string clears the stored secret; omitting `secret` keeps it.
    patch.secret = raw.secret;
  }

  return { ok: true, value: patch };
}

function isAdmin(locals: App.Locals): boolean {
  return !locals.authEnabled || locals.user?.role === 'admin';
}

export const GET: APIRoute = async ({ params, locals }) => {
  if (!isAdmin(locals)) {
    return new Response(JSON.stringify({ error: 'Admin role required' }), {
      status: 403,
      headers: JSON_HEADERS,
    });
  }

  const id = params.id;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  }

  try {
    const source = await getTelemetrySourceById(id);
    if (!source) {
      return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    return new Response(JSON.stringify({ source }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load telemetry source';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};

export const PUT: APIRoute = async ({ request, params, locals }) => {
  const id = params.id;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }

  const parsed = parseSourcePatch(raw);
  if (!parsed.ok) {
    return new Response(JSON.stringify({ error: parsed.error }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  try {
    const source = await updateTelemetrySource(id, parsed.value, locals.user);
    if (!source) {
      return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    return new Response(JSON.stringify({ source }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update telemetry source';
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: JSON_HEADERS });
  }
};

export const DELETE: APIRoute = async ({ params, locals }) => {
  const id = params.id;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  }

  try {
    const deleted = await deleteTelemetrySource(id, locals.user);
    if (!deleted) {
      return new Response(JSON.stringify({ error: 'Telemetry source not found' }), {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    return new Response(JSON.stringify({ deleted: true }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to delete telemetry source';
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: JSON_HEADERS });
  }
};
