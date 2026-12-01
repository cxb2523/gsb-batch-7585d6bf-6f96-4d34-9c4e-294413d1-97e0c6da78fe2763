import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import * as schema from './schema';

export type AppDatabase = LibSQLDatabase<typeof schema>;

let clientInstance: Client | null = null;
let dbInstance: AppDatabase | null = null;
let initPromise: Promise<AppDatabase> | null = null;

let demoClientInstance: Client | null = null;
let demoDbInstance: AppDatabase | null = null;
let demoInitPromise: Promise<AppDatabase> | null = null;

export function resolveDbFilePath(): string {
  const custom = process.env.ISOPULSE_DB_FILE;
  if (custom && custom.trim().length > 0) {
    return path.resolve(custom.trim());
  }
  return path.resolve(process.cwd(), 'data', 'isopulse.db');
}

export function resolveDemoDbFilePath(): string {
  const custom = process.env.ISOPULSE_PUBLIC_DEMO_DB_FILE;
  if (custom && custom.trim().length > 0) {
    return path.resolve(custom.trim());
  }
  return path.resolve(process.cwd(), 'data', 'isopulse-demo.db');
}

async function createWritableClient(filePath: string): Promise<Client> {
  await mkdir(path.dirname(filePath), { recursive: true });

  const client = createClient({
    url: `file:${filePath}`,
  });

  await client.execute('PRAGMA journal_mode = WAL;');
  await client.execute('PRAGMA foreign_keys = ON;');
  await client.execute('PRAGMA busy_timeout = 5000;');

  return client;
}

async function createCmsDocumentsTable(client: Client): Promise<void> {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS cms_documents (
      id TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
  `);
}

async function initializeDb(): Promise<AppDatabase> {
  const client = await createWritableClient(resolveDbFilePath());

  await createCmsDocumentsTable(client);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id TEXT,
      actor_username TEXT NOT NULL,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL,
      created_by TEXT NOT NULL,
      last_used_at TEXT,
      expires_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );
  `);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS telemetry_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      poll_interval_sec INTEGER NOT NULL DEFAULT 15,
      config_json TEXT NOT NULL,
      secret_enc TEXT,
      last_status TEXT,
      last_error TEXT,
      last_checked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  clientInstance = client;
  dbInstance = drizzle(client, { schema });
  return dbInstance;
}

async function initializeDemoDb(): Promise<AppDatabase> {
  const client = await createWritableClient(resolveDemoDbFilePath());

  await createCmsDocumentsTable(client);

  demoClientInstance = client;
  demoDbInstance = drizzle(client, { schema });
  return demoDbInstance;
}

export async function getDb(): Promise<AppDatabase> {
  if (dbInstance !== null) return dbInstance;
  if (initPromise === null) {
    initPromise = initializeDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function getDemoDb(): Promise<AppDatabase> {
  if (demoDbInstance !== null) return demoDbInstance;
  if (demoInitPromise === null) {
    demoInitPromise = initializeDemoDb().catch((err) => {
      demoInitPromise = null;
      throw err;
    });
  }
  return demoInitPromise;
}

export function closeDb(): void {
  clientInstance?.close();
  clientInstance = null;
  dbInstance = null;
  initPromise = null;

  demoClientInstance?.close();
  demoClientInstance = null;
  demoDbInstance = null;
  demoInitPromise = null;
}
