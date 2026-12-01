import type { APIRoute } from 'astro';
import { isAuthEnabled, recordAudit } from '../../../core/auth';
import { createEncryptedBackup, MIN_BACKUP_PASSPHRASE_LENGTH } from '../../../core/cms/backup';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

const DOWNLOAD_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  'Content-Disposition': 'attachment; filename="isopulse-backup.enc.json"',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorResponse(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), { status, headers: JSON_HEADERS });
}

export const POST: APIRoute = async ({ request, locals }) => {
  // Defense in depth: middleware already enforces admin, but never trust a direct
  // handler invocation with an anonymous or non-admin actor in protected mode.
  if (isAuthEnabled()) {
    if (!locals.user) {
      return errorResponse('Authentication required', 401);
    }
    if (locals.user.role !== 'admin') {
      return errorResponse('Admin role required', 403);
    }
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }

  const passphrase = isRecord(raw) && typeof raw.passphrase === 'string' ? raw.passphrase : '';
  if (passphrase.trim().length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    return errorResponse(
      `Passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`,
      400,
    );
  }

  try {
    const envelope = await createEncryptedBackup(passphrase);
    await recordAudit(
      locals.user,
      'backup.export',
      'Exported encrypted backup (topology + telemetry sources)',
    );
    return new Response(JSON.stringify(envelope), { status: 200, headers: DOWNLOAD_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to export encrypted backup';
    return errorResponse(message, 500);
  }
};
