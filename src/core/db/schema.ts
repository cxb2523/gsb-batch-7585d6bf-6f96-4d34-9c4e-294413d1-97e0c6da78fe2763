import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const cmsDocuments = sqliteTable('cms_documents', {
  id: text('id').primaryKey(),
  version: integer('version').notNull().default(1),
  payloadJson: text('payload_json').notNull(),
  updatedAt: text('updated_at').notNull(),
  updatedBy: text('updated_by'),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().$type<'admin' | 'editor' | 'viewer'>(),
  passwordHash: text('password_hash').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: integer('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const auditLogs = sqliteTable('audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  actorUserId: text('actor_user_id'),
  actorUsername: text('actor_username').notNull(),
  action: text('action').notNull(),
  summary: text('summary').notNull(),
  createdAt: text('created_at').notNull(),
});

export const apiTokens = sqliteTable('api_tokens', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  scope: text('scope').notNull().$type<'read' | 'write' | 'admin'>(),
  createdBy: text('created_by').notNull(),
  lastUsedAt: text('last_used_at'),
  expiresAt: text('expires_at'),
  revokedAt: text('revoked_at'),
  createdAt: text('created_at').notNull(),
});

export const telemetrySources = sqliteTable('telemetry_sources', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind')
    .notNull()
    .$type<'active_probe' | 'glances' | 'portainer' | 'cloudflare' | 'zabbix'>(),
  enabled: integer('enabled').notNull().default(1),
  pollIntervalSec: integer('poll_interval_sec').notNull().default(15),
  configJson: text('config_json').notNull(),
  secretEnc: text('secret_enc'),
  lastStatus: text('last_status').$type<'ok' | 'degraded' | 'error' | null>(),
  lastError: text('last_error'),
  lastCheckedAt: text('last_checked_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});
