import type { APIRoute } from 'astro';
import { isAuthEnabled, recordAudit } from '../../../core/auth';
import {
  checkBackupImportRateLimit,
  clearBackupImportFailures,
  MAX_BACKUP_BYTES,
  MIN_BACKUP_PASSPHRASE_LENGTH,
  recordBackupImportFailure,
  restoreEncryptedBackup,
} from '../../../core/cms/backup';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorResponse(message: string, status: number, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function truncateForAudit(message: string): string {
  const singleLine = message.replace(/\s+/g, ' ').trim();
  return singleLine.length > 160 ? `${singleLine.slice(0, 157)}...` : singleLine;
}

export const POST: APIRoute = async ({ request, locals, clientAddress }) => {
  const user = locals.user;

  // Defense in depth: middleware already enforces admin, but never trust a
  // direct handler invocation with an anonymous or non-admin actor in protected mode.
  if (isAuthEnabled()) {
    if (!user) {
      return errorResponse('Authentication required', 401);
    }
    if (user.role !== 'admin') {
      return errorResponse('Admin role required', 403);
    }
  }

  const rateKey = user ? `user:${user.id}` : `ip:${clientAddress || 'unknown'}`;

  const limit = checkBackupImportRateLimit(rateKey);
  if (!limit.allowed) {
    return errorResponse('Too many failed import attempts. Try again later.', 429, {
      'Retry-After': String(limit.retryAfterSec),
    });
  }

  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BACKUP_BYTES) {
    return errorResponse('Backup payload exceeds the 5 MB limit', 413);
  }

  let body: string;
  try {
    body = await request.text();
  } catch {
    return errorResponse('Unable to read request body', 400);
  }

  if (Buffer.byteLength(body, 'utf8') > MAX_BACKUP_BYTES) {
    return errorResponse('Backup payload exceeds the 5 MB limit', 413);
  }

  const fail = async (status: number, message: string): Promise<Response> => {
    recordBackupImportFailure(rateKey);
    await recordAudit(
      user,
      'backup.import_failed',
      `Encrypted backup import rejected: ${truncateForAudit(message)}`,
    );
    return errorResponse(message, status);
  };

  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return await fail(400, 'Invalid request payload: expected JSON');
  }

  if (!isRecord(raw)) {
    return await fail(400, 'Invalid request payload: expected an object');
  }

  const passphrase = typeof raw.passphrase === 'string' ? raw.passphrase : '';
  if (passphrase.trim().length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    return await fail(
      400,
      `Passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`,
    );
  }

  if (!isRecord(raw.backup)) {
    return await fail(400, 'Invalid backup file: expected an encrypted backup envelope');
  }

  try {
    const restored = await restoreEncryptedBackup(raw.backup, passphrase, user);
    clearBackupImportFailures(rateKey);
    await recordAudit(
      user,
      'backup.import',
      `Imported encrypted backup (${restored.nodes} nodes, ${restored.edges} edges, ${restored.groups} groups, ${restored.sources} sources)`,
    );
    return new Response(JSON.stringify({ ok: true, restored }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to import encrypted backup';
    return await fail(400, message);
  }
};
