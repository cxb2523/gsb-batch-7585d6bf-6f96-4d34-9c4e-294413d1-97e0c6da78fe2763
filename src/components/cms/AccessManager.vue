<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { cmsAppCopy } from '../../core/i18n/app';

type CmsRole = 'admin' | 'editor' | 'viewer';
type TokenScope = 'read' | 'write' | 'admin';

interface AccessUser {
  id: string;
  username: string;
  displayName: string;
  role: CmsRole;
  createdAt: string;
  updatedAt: string;
}

interface AuditEntry {
  id: number;
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  summary: string;
  createdAt: string;
}

interface Feedback {
  tone: 'ok' | 'error';
  text: string;
}

interface UserDraft {
  username: string;
  displayName: string;
  role: CmsRole;
  password: string;
}

interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: TokenScope;
  createdBy: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface TokenDraft {
  name: string;
  scope: TokenScope;
}

const props = withDefaults(
  defineProps<{
    authEnabled: boolean;
    publicRead: boolean;
    currentUserId?: string | null;
    isAdmin?: boolean;
  }>(),
  {
    currentUserId: null,
    isAdmin: true,
  },
);

const ROLE_OPTIONS: CmsRole[] = ['admin', 'editor', 'viewer'];
const SCOPE_OPTIONS: TokenScope[] = ['read', 'write', 'admin'];

const locale = getClientLocaleFromLocation();
const t = cmsAppCopy[locale];

function tr(en: string, es: string): string {
  return locale === 'es' ? es : en;
}

const users = ref<AccessUser[]>([]);
const logs = ref<AuditEntry[]>([]);
const usersLoading = ref(true);
const logsLoading = ref(true);
const usersError = ref<string | null>(null);
const logsError = ref<string | null>(null);
const creating = ref(false);
const deletingId = ref<string | null>(null);
const feedback = ref<Feedback | null>(null);

const tokens = ref<ApiToken[]>([]);
const tokensLoading = ref(true);
const tokensError = ref<string | null>(null);
const mcpEnabled = ref(false);
const tokenCreating = ref(false);
const revokingTokenId = ref<string | null>(null);
const tokenFeedback = ref<Feedback | null>(null);
const revealedToken = ref<string | null>(null);
const tokenCopied = ref(false);
let copyResetTimer: number | undefined;

const draft = ref<UserDraft>({
  username: '',
  displayName: '',
  role: 'viewer',
  password: '',
});

const tokenDraft = ref<TokenDraft>({
  name: '',
  scope: 'read',
});

const userCount = computed(() => users.value.length);
const lastLogStamp = computed(() =>
  logs.value[0] === undefined ? '—' : formatTimestamp(logs.value[0].createdAt),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCmsRole(value: unknown): value is CmsRole {
  return value === 'admin' || value === 'editor' || value === 'viewer';
}

function isTokenScope(value: unknown): value is TokenScope {
  return value === 'read' || value === 'write' || value === 'admin';
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseUser(value: unknown): AccessUser | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'string' ||
    typeof value.username !== 'string' ||
    typeof value.displayName !== 'string' ||
    !isCmsRole(value.role)
  ) {
    return null;
  }
  return {
    id: value.id,
    username: value.username,
    displayName: value.displayName,
    role: value.role,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  };
}

function parseAuditEntry(value: unknown): AuditEntry | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'number' ||
    typeof value.actorUsername !== 'string' ||
    typeof value.action !== 'string' ||
    typeof value.summary !== 'string' ||
    typeof value.createdAt !== 'string'
  ) {
    return null;
  }
  return {
    id: value.id,
    actorUserId: readNullableString(value.actorUserId),
    actorUsername: value.actorUsername,
    action: value.action,
    summary: value.summary,
    createdAt: value.createdAt,
  };
}

function parseApiToken(value: unknown): ApiToken | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.prefix !== 'string' ||
    !isTokenScope(value.scope) ||
    typeof value.createdBy !== 'string' ||
    typeof value.createdAt !== 'string'
  ) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    prefix: value.prefix,
    scope: value.scope,
    createdBy: value.createdBy,
    lastUsedAt: readNullableString(value.lastUsedAt),
    expiresAt: readNullableString(value.expiresAt),
    revokedAt: readNullableString(value.revokedAt),
    createdAt: value.createdAt,
  };
}

interface TokensPayload {
  mcpEnabled: boolean;
  tokens: ApiToken[];
}

function parseTokensPayload(value: unknown): TokensPayload | null {
  if (!isRecord(value) || typeof value.mcpEnabled !== 'boolean') return null;
  if (!Array.isArray(value.tokens)) return null;
  return {
    mcpEnabled: value.mcpEnabled,
    tokens: value.tokens.map(parseApiToken).filter((token): token is ApiToken => token !== null),
  };
}

function readError(payload: unknown, fallback: string): string {
  if (isRecord(payload)) {
    if (typeof payload.error === 'string' && payload.error.length > 0) return payload.error;
    if (typeof payload.message === 'string' && payload.message.length > 0) return payload.message;
  }
  return fallback;
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatTimestamp(iso: string): string {
  if (iso.length === 0) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 19).replace('T', ' ');
  }
  return [
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  ].join(' ');
}

function roleTone(role: CmsRole): string {
  if (role === 'admin') return 'var(--brand-primary)';
  if (role === 'editor') return 'var(--status-nominal)';
  return 'var(--text-secondary)';
}

function actionTone(action: string): string {
  if (action.startsWith('auth.')) return 'var(--brand-primary)';
  if (action.startsWith('user.')) return 'var(--status-degraded)';
  if (action.startsWith('cms.')) return 'var(--status-nominal)';
  return 'var(--text-secondary)';
}

function scopeTone(scope: TokenScope): string {
  if (scope === 'admin') return 'var(--brand-primary)';
  if (scope === 'write') return 'var(--status-degraded)';
  return 'var(--text-secondary)';
}

function maskTokenPrefix(prefix: string): string {
  if (prefix.length === 0) return '—';
  if (prefix.includes('•')) return prefix;
  return `${prefix}••••`;
}

function statusTone(revokedAt: string | null): string {
  return revokedAt === null ? 'var(--status-healthy)' : 'var(--status-down)';
}

async function loadUsers(): Promise<void> {
  usersLoading.value = true;
  usersError.value = null;
  try {
    const response = await fetch('/api/users', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`GET /api/users failed (${response.status})`);
    const payload: unknown = await response.json();
    const rawUsers = isRecord(payload) ? payload.users : null;
    if (!Array.isArray(rawUsers)) throw new Error('Malformed /api/users payload');
    users.value = rawUsers.map(parseUser).filter((user): user is AccessUser => user !== null);
  } catch (error) {
    usersError.value = describeError(error, tr('USER LOAD FAILED', 'CARGA DE USUARIOS FALLIDA'));
  } finally {
    usersLoading.value = false;
  }
}

async function loadLogs(): Promise<void> {
  logsLoading.value = true;
  logsError.value = null;
  try {
    const response = await fetch('/api/audit?limit=60', {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`GET /api/audit failed (${response.status})`);
    const payload: unknown = await response.json();
    const rawLogs = isRecord(payload) ? payload.logs : null;
    if (!Array.isArray(rawLogs)) throw new Error('Malformed /api/audit payload');
    logs.value = rawLogs
      .map(parseAuditEntry)
      .filter((entry): entry is AuditEntry => entry !== null);
  } catch (error) {
    logsError.value = describeError(error, tr('AUDIT LOAD FAILED', 'CARGA DE AUDITORÍA FALLIDA'));
  } finally {
    logsLoading.value = false;
  }
}

async function loadTokens(): Promise<void> {
  tokensLoading.value = true;
  tokensError.value = null;
  try {
    const response = await fetch('/api/tokens', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`GET /api/tokens failed (${response.status})`);
    const payload: unknown = await response.json();
    const parsed = parseTokensPayload(payload);
    if (parsed === null) throw new Error('Malformed /api/tokens payload');
    mcpEnabled.value = parsed.mcpEnabled;
    tokens.value = parsed.tokens;
  } catch (error) {
    tokensError.value = describeError(error, t.access.tokens.loadFailed);
  } finally {
    tokensLoading.value = false;
  }
}

async function createUser(): Promise<void> {
  if (creating.value) return;
  const username = draft.value.username.trim();
  const displayName = draft.value.displayName.trim();
  const password = draft.value.password;
  feedback.value = null;

  if (username.length < 3) {
    feedback.value = {
      tone: 'error',
      text: tr('USERNAME REQUIRES 3-32 CHARACTERS', 'EL USUARIO REQUIERE DE 3 A 32 CARACTERES'),
    };
    return;
  }
  if (password.length < 8) {
    feedback.value = {
      tone: 'error',
      text: tr(
        'PASSWORD REQUIRES AT LEAST 8 CHARACTERS',
        'LA CONTRASEÑA REQUIERE AL MENOS 8 CARACTERES',
      ),
    };
    return;
  }

  creating.value = true;
  try {
    const response = await fetch('/api/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username,
        displayName: displayName.length > 0 ? displayName : username,
        role: draft.value.role,
        password,
      }),
    });
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      throw new Error(readError(payload, `POST /api/users failed (${response.status})`));
    }
    feedback.value = {
      tone: 'ok',
      text: tr(
        `USER ${username.toUpperCase()} CREATED`,
        `USUARIO ${username.toUpperCase()} CREADO`,
      ),
    };
    draft.value = {
      username: '',
      displayName: '',
      role: draft.value.role,
      password: '',
    };
    await Promise.all([loadUsers(), loadLogs()]);
  } catch (error) {
    feedback.value = {
      tone: 'error',
      text: describeError(
        error,
        tr('USER CREATE FAILED', 'CREACIÓN DE USUARIO FALLIDA'),
      ).toUpperCase(),
    };
  } finally {
    creating.value = false;
  }
}

async function deleteUser(user: AccessUser): Promise<void> {
  if (deletingId.value !== null || user.id === props.currentUserId) return;
  deletingId.value = user.id;
  feedback.value = null;
  try {
    const response = await fetch(`/api/users/${encodeURIComponent(user.id)}`, {
      method: 'DELETE',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      throw new Error(readError(payload, `DELETE /api/users failed (${response.status})`));
    }
    feedback.value = {
      tone: 'ok',
      text: tr(
        `USER ${user.username.toUpperCase()} DELETED`,
        `USUARIO ${user.username.toUpperCase()} BORRADO`,
      ),
    };
    await Promise.all([loadUsers(), loadLogs()]);
  } catch (error) {
    feedback.value = {
      tone: 'error',
      text: describeError(
        error,
        tr('USER DELETE FAILED', 'BORRADO DE USUARIO FALLIDO'),
      ).toUpperCase(),
    };
  } finally {
    deletingId.value = null;
  }
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

function dismissRevealedToken(): void {
  revealedToken.value = null;
  tokenCopied.value = false;
  if (copyResetTimer !== undefined) {
    window.clearTimeout(copyResetTimer);
    copyResetTimer = undefined;
  }
}

async function copyTokenToClipboard(): Promise<void> {
  const value = revealedToken.value;
  if (value === null) return;
  const copied = await writeClipboard(value);
  if (!copied) {
    tokenFeedback.value = { tone: 'error', text: t.access.tokens.copyFailed };
    return;
  }
  tokenFeedback.value = null;
  tokenCopied.value = true;
  if (copyResetTimer !== undefined) window.clearTimeout(copyResetTimer);
  copyResetTimer = window.setTimeout(() => {
    tokenCopied.value = false;
    copyResetTimer = undefined;
  }, 1600);
}

async function createToken(): Promise<void> {
  if (tokenCreating.value) return;
  const name = tokenDraft.value.name.trim();
  tokenFeedback.value = null;

  if (name.length === 0) {
    tokenFeedback.value = { tone: 'error', text: t.access.tokens.nameRequired };
    return;
  }

  tokenCreating.value = true;
  try {
    const response = await fetch('/api/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ name, scope: tokenDraft.value.scope }),
    });
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      throw new Error(readError(payload, `POST /api/tokens failed (${response.status})`));
    }
    const payload: unknown = await response.json();
    if (
      !isRecord(payload) ||
      typeof payload.rawToken !== 'string' ||
      payload.rawToken.length === 0 ||
      parseApiToken(payload.token) === null
    ) {
      throw new Error('Malformed /api/tokens payload');
    }
    dismissRevealedToken();
    revealedToken.value = payload.rawToken;
    tokenDraft.value = { name: '', scope: tokenDraft.value.scope };
    tokenFeedback.value = {
      tone: 'ok',
      text: tr(`TOKEN ${name.toUpperCase()} CREATED`, `TOKEN ${name.toUpperCase()} CREADO`),
    };
    await Promise.all([loadTokens(), loadLogs()]);
  } catch (error) {
    tokenFeedback.value = {
      tone: 'error',
      text: describeError(error, t.access.tokens.createFailed).toUpperCase(),
    };
  } finally {
    tokenCreating.value = false;
  }
}

async function revokeToken(token: ApiToken): Promise<void> {
  if (revokingTokenId.value !== null || token.revokedAt !== null) return;
  revokingTokenId.value = token.id;
  tokenFeedback.value = null;
  try {
    const response = await fetch(`/api/tokens/${encodeURIComponent(token.id)}`, {
      method: 'DELETE',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      throw new Error(readError(payload, `DELETE /api/tokens failed (${response.status})`));
    }
    tokenFeedback.value = {
      tone: 'ok',
      text: tr(
        `TOKEN ${token.name.toUpperCase()} REVOKED`,
        `TOKEN ${token.name.toUpperCase()} REVOCADO`,
      ),
    };
    await Promise.all([loadTokens(), loadLogs()]);
  } catch (error) {
    tokenFeedback.value = {
      tone: 'error',
      text: describeError(error, t.access.tokens.revokeFailed).toUpperCase(),
    };
  } finally {
    revokingTokenId.value = null;
  }
}

onMounted(() => {
  const requests: Promise<void>[] = [loadUsers(), loadLogs()];
  if (props.isAdmin) {
    requests.push(loadTokens());
  } else {
    tokensLoading.value = false;
  }
  void Promise.all(requests);
});

onBeforeUnmount(() => {
  if (copyResetTimer !== undefined) window.clearTimeout(copyResetTimer);
});
</script>

<template>
  <div class="flex h-full flex-col">
    <div
      class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2 sm:px-6"
    >
      <span
        class="flex items-center gap-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :style="{
            backgroundColor: authEnabled ? 'var(--status-healthy)' : 'var(--status-degraded)',
          }"
          aria-hidden="true"
        />
        <span v-if="authEnabled" class="text-[var(--text-primary)]">
          {{ tr('AUTH MODE: ENABLED', t.access.authEnabled) }}
        </span>
        <span v-else class="text-[var(--text-primary)]">
          {{
            tr(
              'AUTH MODE: DISABLED (SET ISOPULSE_AUTH_ENABLED=true IN .env)',
              t.access.authDisabled,
            )
          }}
        </span>
      </span>

      <span
        class="flex items-center gap-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :style="{
            backgroundColor: publicRead ? 'var(--status-healthy)' : 'var(--status-degraded)',
          }"
          aria-hidden="true"
        />
        <span class="text-[var(--text-primary)]">
          {{ publicRead ? t.access.publicReadOn : t.access.publicReadOff }}
        </span>
      </span>

      <span
        class="ml-auto hidden font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)] sm:block"
      >
        {{ tr('ADMIN CONSOLE', 'CONSOLA DE ADMINISTRACIÓN') }}
      </span>
    </div>

    <div
      class="grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto p-4 sm:p-6 lg:grid-cols-12"
    >
      <section
        class="flex flex-col rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] lg:col-span-5"
      >
        <header
          class="flex items-baseline justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5"
        >
          <p
            class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
          >
            {{ t.access.usersTitle }}
          </p>
          <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
            {{ userCount }}
          </span>
        </header>

        <form
          class="space-y-2 border-b border-[var(--border-subtle)] px-3 py-3"
          @submit.prevent="createUser"
        >
          <div>
            <label class="access-label" for="access-username">{{ t.access.username }}</label>
            <input
              id="access-username"
              v-model="draft.username"
              type="text"
              class="access-input"
              placeholder="operator.name"
              autocomplete="off"
              spellcheck="false"
            />
          </div>
          <div>
            <label class="access-label" for="access-display-name">{{ t.access.displayName }}</label>
            <input
              id="access-display-name"
              v-model="draft.displayName"
              type="text"
              class="access-input"
              placeholder="Operator Name"
              autocomplete="off"
            />
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="access-label" for="access-role">{{ t.access.role }}</label>
              <select id="access-role" v-model="draft.role" class="access-input">
                <option v-for="role in ROLE_OPTIONS" :key="role" :value="role">
                  {{ role.toUpperCase() }}
                </option>
              </select>
            </div>
            <div>
              <label class="access-label" for="access-password">{{ t.access.password }}</label>
              <input
                id="access-password"
                v-model="draft.password"
                type="password"
                class="access-input"
                :placeholder="tr('Min 8 chars', 'Mín. 8 caracteres')"
                autocomplete="new-password"
              />
            </div>
          </div>

          <p
            v-if="feedback"
            role="status"
            aria-live="polite"
            class="font-mono-tech text-[10px] leading-[1.4]"
            :style="{
              color: feedback.tone === 'ok' ? 'var(--status-healthy)' : 'var(--status-down)',
            }"
          >
            {{ feedback.text }}
          </p>

          <button type="submit" class="access-btn w-full justify-center" :disabled="creating">
            {{ creating ? tr('CREATING...', 'CREANDO...') : `+ ${t.access.createUser}` }}
          </button>
        </form>

        <div class="min-h-0 flex-1">
          <p
            v-if="usersLoading"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ tr('SYNCING USERS...', 'SINCRONIZANDO USUARIOS...') }}
          </p>
          <p
            v-else-if="usersError !== null"
            class="px-3 py-3 font-mono-tech text-[10px] leading-[1.5] text-[var(--status-down)]"
          >
            {{ usersError.toUpperCase() }}
          </p>
          <p
            v-else-if="users.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ tr('NO USERS REGISTERED.', 'SIN USUARIOS REGISTRADOS.') }}
          </p>

          <ul v-else class="divide-y divide-[var(--border-subtle)]">
            <li
              v-for="user in users"
              :key="user.id"
              class="flex items-center justify-between gap-2 px-3 py-2"
            >
              <div class="min-w-0">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span
                    class="access-tag shrink-0"
                    :style="{ borderColor: roleTone(user.role), color: roleTone(user.role) }"
                  >
                    {{ user.role.toUpperCase() }}
                  </span>
                  <p class="truncate font-mono-tech text-[11px] text-[var(--text-primary)]">
                    {{ user.username }}
                  </p>
                  <span
                    v-if="user.id === currentUserId"
                    class="shrink-0 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                  >
                    {{ t.access.you }}
                  </span>
                </div>
                <p class="truncate text-[11px] leading-[1.4] text-[var(--text-secondary)]">
                  {{ user.displayName }}
                </p>
              </div>
              <button
                type="button"
                class="access-link shrink-0 text-[var(--text-muted)] hover:text-[var(--status-down)]"
                :disabled="user.id === currentUserId || deletingId !== null"
                :aria-label="
                  tr(`Delete user ${user.username}`, `Eliminar usuario ${user.username}`)
                "
                @click="deleteUser(user)"
              >
                {{ deletingId === user.id ? '...' : t.access.del }}
              </button>
            </li>
          </ul>
        </div>
      </section>

      <section
        class="flex min-h-0 flex-col rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] lg:col-span-7"
      >
        <header
          class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5"
        >
          <div class="flex items-baseline gap-2">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
            >
              {{ t.access.auditTitle }}
            </p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{ logs.length }}
            </span>
          </div>
          <div class="flex items-center gap-2">
            <span
              class="hidden font-mono-tech text-[9px] uppercase tracking-[0.06em] tabular-nums text-[var(--text-muted)] sm:block"
            >
              {{ tr('LAST', 'ÚLTIMO') }} {{ lastLogStamp }}
            </span>
            <button type="button" class="access-btn" :disabled="logsLoading" @click="loadLogs">
              {{ logsLoading ? tr('SYNCING', 'SINCRONIZANDO') : t.access.refresh }}
            </button>
          </div>
        </header>

        <div class="min-h-0 flex-1 overflow-x-auto">
          <p
            v-if="logsLoading && logs.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ tr('SYNCING AUDIT LOG...', 'SINCRONIZANDO REGISTRO DE AUDITORÍA...') }}
          </p>
          <p
            v-else-if="logsError !== null"
            class="px-3 py-3 font-mono-tech text-[10px] leading-[1.5] text-[var(--status-down)]"
          >
            {{ logsError.toUpperCase() }}
          </p>
          <p
            v-else-if="logs.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ tr('NO AUDIT EVENTS RECORDED.', 'SIN EVENTOS DE AUDITORÍA REGISTRADOS.') }}
          </p>

          <table v-else class="w-full min-w-[560px] border-collapse text-left">
            <thead>
              <tr class="border-b border-[var(--border-subtle)]">
                <th class="access-th w-[148px]">{{ tr('TIME', 'HORA') }}</th>
                <th class="access-th w-[112px]">ACTOR</th>
                <th class="access-th w-[120px]">{{ tr('ACTION', 'ACCIÓN') }}</th>
                <th class="access-th">{{ tr('SUMMARY', 'RESUMEN') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="entry in logs"
                :key="entry.id"
                class="border-b border-[var(--border-subtle)] transition-colors duration-[120ms] ease-out last:border-b-0 hover:bg-[var(--bg-elevated)]"
              >
                <td
                  class="whitespace-nowrap px-3 py-1.5 font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]"
                >
                  {{ formatTimestamp(entry.createdAt) }}
                </td>
                <td
                  class="max-w-[112px] truncate px-3 py-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
                  :title="entry.actorUsername"
                >
                  {{ entry.actorUsername }}
                </td>
                <td class="px-3 py-1.5">
                  <span
                    class="access-tag"
                    :style="{
                      borderColor: actionTone(entry.action),
                      color: actionTone(entry.action),
                    }"
                  >
                    {{ entry.action }}
                  </span>
                </td>
                <td class="px-3 py-1.5 text-[11px] leading-[1.4] text-[var(--text-primary)]">
                  {{ entry.summary }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section
        class="flex min-h-0 flex-col rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] lg:col-span-12"
      >
        <header
          class="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[var(--border-subtle)] px-3 py-2.5"
        >
          <div class="flex flex-wrap items-baseline gap-2">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
            >
              {{ t.access.tokens.title }}
            </p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{ tokens.length }}
            </span>
            <span
              class="access-tag"
              :style="{
                borderColor: mcpEnabled ? 'var(--status-healthy)' : 'var(--text-muted)',
                color: mcpEnabled ? 'var(--status-healthy)' : 'var(--text-muted)',
              }"
            >
              {{ mcpEnabled ? t.access.tokens.mcpEnabled : t.access.tokens.mcpDisabled }}
            </span>
          </div>
          <p class="font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
            {{ t.access.tokens.mcpHint }}
          </p>
        </header>

        <form
          class="border-b border-[var(--border-subtle)] px-3 py-3"
          @submit.prevent="createToken"
        >
          <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px_auto] sm:items-end">
            <div>
              <label class="access-label" for="mcp-token-name">{{ t.access.tokens.name }}</label>
              <input
                id="mcp-token-name"
                v-model="tokenDraft.name"
                type="text"
                class="access-input"
                placeholder="grafana-readonly"
                autocomplete="off"
                spellcheck="false"
              />
            </div>
            <div>
              <label class="access-label" for="mcp-token-scope">{{ t.access.tokens.scope }}</label>
              <select id="mcp-token-scope" v-model="tokenDraft.scope" class="access-input">
                <option v-for="scope in SCOPE_OPTIONS" :key="scope" :value="scope">
                  {{ scope.toUpperCase() }}
                </option>
              </select>
            </div>
            <button
              type="submit"
              class="access-btn w-full justify-center sm:w-auto"
              :disabled="tokenCreating"
            >
              {{ tokenCreating ? t.access.tokens.creating : `+ ${t.access.tokens.create}` }}
            </button>
          </div>

          <p
            v-if="tokenFeedback"
            role="status"
            aria-live="polite"
            class="mt-2 font-mono-tech text-[10px] leading-[1.4]"
            :style="{
              color: tokenFeedback.tone === 'ok' ? 'var(--status-healthy)' : 'var(--status-down)',
            }"
          >
            {{ tokenFeedback.text }}
          </p>

          <div
            v-if="revealedToken !== null"
            class="mt-3 rounded-sm border border-[var(--brand-primary)] bg-[var(--bg-elevated)] px-2.5 py-2"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <p class="access-label !mb-1">{{ t.access.tokens.revealTitle }}</p>
                <div
                  class="flex items-center gap-2 rounded-sm border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 py-1"
                >
                  <code
                    class="min-w-0 flex-1 break-all font-mono-tech text-[11px] leading-[1.4] text-[var(--text-primary)]"
                  >
                    {{ revealedToken }}
                  </code>
                  <button
                    type="button"
                    class="access-copy shrink-0"
                    :style="{
                      borderColor: tokenCopied ? 'var(--brand-primary)' : undefined,
                      color: tokenCopied ? 'var(--brand-primary)' : undefined,
                    }"
                    :aria-label="t.access.tokens.copyAria"
                    :title="t.access.tokens.copyAria"
                    @click="copyTokenToClipboard"
                  >
                    <svg
                      v-if="!tokenCopied"
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="9" y="9" width="11" height="11" rx="1.5" />
                      <path d="M5 15V5a1 1 0 0 1 1-1h10" />
                    </svg>
                    <svg
                      v-else
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 13 4 4L19 7" />
                    </svg>
                    <span>{{ tokenCopied ? t.access.tokens.copied : t.access.tokens.copy }}</span>
                  </button>
                </div>
                <p
                  class="mt-1 font-mono-tech text-[9px] uppercase leading-[1.5] tracking-[0.06em] text-[var(--status-degraded)]"
                >
                  {{ t.access.tokens.revealWarning }}
                </p>
              </div>
              <button
                type="button"
                class="access-link shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                @click="dismissRevealedToken"
              >
                {{ t.access.tokens.dismiss }}
              </button>
            </div>
          </div>
        </form>

        <div class="min-h-0 flex-1 overflow-x-auto">
          <p
            v-if="tokensLoading && tokens.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ t.access.tokens.syncing }}
          </p>
          <p
            v-else-if="tokensError !== null"
            class="px-3 py-3 font-mono-tech text-[10px] leading-[1.5] text-[var(--status-down)]"
          >
            {{ tokensError.toUpperCase() }}
          </p>
          <p
            v-else-if="tokens.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ t.access.tokens.empty }}
          </p>

          <table v-else class="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr class="border-b border-[var(--border-subtle)]">
                <th class="access-th">{{ t.access.tokens.columnName }}</th>
                <th class="access-th w-[160px]">{{ t.access.tokens.columnPrefix }}</th>
                <th class="access-th w-[96px]">{{ t.access.tokens.columnScope }}</th>
                <th class="access-th w-[140px]">{{ t.access.tokens.columnCreatedBy }}</th>
                <th class="access-th w-[148px]">{{ t.access.tokens.columnLastUsed }}</th>
                <th class="access-th w-[96px]">{{ t.access.tokens.columnStatus }}</th>
                <th class="access-th w-[88px]" aria-hidden="true"></th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="token in tokens"
                :key="token.id"
                class="border-b border-[var(--border-subtle)] transition-colors duration-[120ms] ease-out last:border-b-0 hover:bg-[var(--bg-elevated)]"
              >
                <td class="max-w-[240px] truncate px-3 py-1.5" :title="token.name">
                  <span
                    class="font-mono-tech text-[11px]"
                    :class="
                      token.revokedAt === null
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)]'
                    "
                  >
                    {{ token.name }}
                  </span>
                </td>
                <td
                  class="px-3 py-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
                  :title="token.prefix"
                >
                  {{ maskTokenPrefix(token.prefix) }}
                </td>
                <td class="px-3 py-1.5">
                  <span
                    class="access-tag"
                    :style="{ borderColor: scopeTone(token.scope), color: scopeTone(token.scope) }"
                  >
                    {{ token.scope.toUpperCase() }}
                  </span>
                </td>
                <td
                  class="max-w-[140px] truncate px-3 py-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
                  :title="token.createdBy"
                >
                  {{ token.createdBy }}
                </td>
                <td
                  class="whitespace-nowrap px-3 py-1.5 font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]"
                >
                  {{
                    token.lastUsedAt === null
                      ? t.access.tokens.never
                      : formatTimestamp(token.lastUsedAt)
                  }}
                </td>
                <td class="px-3 py-1.5">
                  <span
                    class="access-tag"
                    :style="{
                      borderColor: statusTone(token.revokedAt),
                      color: statusTone(token.revokedAt),
                    }"
                  >
                    {{
                      token.revokedAt === null ? t.access.tokens.active : t.access.tokens.revoked
                    }}
                  </span>
                </td>
                <td class="px-3 py-1.5 text-right">
                  <button
                    v-if="token.revokedAt === null"
                    type="button"
                    class="access-link text-[var(--text-muted)] hover:text-[var(--status-down)]"
                    :disabled="revokingTokenId !== null"
                    :aria-label="tr(`Revoke token ${token.name}`, `Revocar token ${token.name}`)"
                    @click="revokeToken(token)"
                  >
                    {{
                      revokingTokenId === token.id
                        ? t.access.tokens.revoking
                        : t.access.tokens.revoke
                    }}
                  </button>
                  <span v-else class="font-mono-tech text-[9px] text-[var(--text-muted)]">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.access-label {
  display: block;
  margin-bottom: 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}

.access-input {
  display: block;
  width: 100%;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
  padding: 4px 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-primary);
  outline: none;
  transition: border-color 120ms ease-out;
}

.access-input:hover,
.access-input:focus {
  border-color: var(--border-strong);
}

.access-input::placeholder {
  color: var(--text-muted);
}

.access-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  padding: 0 8px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.access-btn:hover:enabled {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.access-btn:disabled {
  cursor: not-allowed;
  color: var(--text-muted);
  opacity: 0.6;
}

.access-tag {
  display: inline-flex;
  align-items: center;
  height: 16px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  padding: 0 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.access-link {
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  transition: color 120ms ease-out;
}

.access-copy {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  padding: 0 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out;
}

.access-copy:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.access-link:disabled {
  cursor: not-allowed;
  color: var(--text-muted);
  opacity: 0.4;
}

.access-th {
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-subtle);
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}
</style>
