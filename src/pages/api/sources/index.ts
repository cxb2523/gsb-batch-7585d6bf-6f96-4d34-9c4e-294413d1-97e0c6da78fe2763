import type { APIRoute } from 'astro';
import {
  createTelemetrySource,
  isEncryptionKeyConfigured,
  listTelemetrySources,
} from '../../../core/telemetry/server';
import type { TelemetrySourceKind } from '../../../core/telemetry/types';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

/** Structural mirror of `TelemetrySourceWriteInput` from core/telemetry/server. */
interface SourceWriteInput {
  name: string;
  kind: TelemetrySourceKind;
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

function parseSourceInput(raw: unknown): ParseResult<SourceWriteInput> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Invalid telemetry source payload' };
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length === 0 || name.length > 120) {
    return { ok: false, error: 'Name is required and must be 120 characters or fewer' };
  }

  if (!isTelemetrySourceKind(raw.kind)) {
    return {
      ok: false,
      error: 'Kind must be active_probe, glances, portainer, cloudflare, or zabbix',
    };
  }

  const input: SourceWriteInput = { name, kind: raw.kind };

  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      return { ok: false, error: 'Enabled must be a boolean' };
    }
    input.enabled = raw.enabled;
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
    input.pollIntervalSec = interval;
  }

  if (raw.config !== undefined) {
    const config = parseConfig(raw.config);
    if (config === null) {
      return { ok: false, error: 'Config must be an object of string, number, or boolean values' };
    }
    input.config = config;
  }

  if (raw.secret !== undefined) {
    if (typeof raw.secret !== 'string') {
      return { ok: false, error: 'Secret must be a string' };
    }
    // An empty string clears a stored secret (on update) and means "no secret" on create.
    input.secret = raw.secret;
  }

  return { ok: true, value: input };
}

export const GET: APIRoute = async ({ locals }) => {
  const isAdmin = !locals.authEnabled || locals.user?.role === 'admin';

  try {
    const sources = await listTelemetrySources(isAdmin);
    return new Response(
      JSON.stringify({ sources, encryptionKeyConfigured: isEncryptionKeyConfigured() }),
      {
        status: 200,
        headers: JSON_HEADERS,
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to list telemetry sources';
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: JSON_HEADERS });
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }

  const parsed = parseSourceInput(raw);
  if (!parsed.ok) {
    return new Response(JSON.stringify({ error: parsed.error }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  try {
    const source = await createTelemetrySource(parsed.value, locals.user);
    return new Response(JSON.stringify({ source }), { status: 201, headers: JSON_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create telemetry source';
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: JSON_HEADERS });
  }
};
