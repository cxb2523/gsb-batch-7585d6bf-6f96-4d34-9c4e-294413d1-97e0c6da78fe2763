<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { cmsAppCopy } from '../../core/i18n/app';
import type { TelemetrySourceKind, TelemetrySourcePublic } from '../../core/telemetry/types';

interface Feedback {
  tone: 'ok' | 'error';
  text: string;
}

interface TestResult {
  tone: 'ok' | 'error' | 'degraded';
  text: string;
}

interface SourceDraft {
  name: string;
  kind: TelemetrySourceKind;
  pollIntervalSec: number;
  enabled: boolean;
  baseUrl: string;
  username: string;
  endpointId: string;
  zoneTag: string;
  accountId: string;
  autoProbeNodes: boolean;
}

type SourceConfig = Record<string, string | number | boolean>;

const locale = getClientLocaleFromLocation();
const t = cmsAppCopy[locale];

function tr(en: string, es: string): string {
  return locale === 'es' ? es : en;
}

const SOURCE_KINDS: Array<{ value: TelemetrySourceKind; label: string }> = [
  { value: 'glances', label: 'GLANCES' },
  { value: 'portainer', label: 'PORTAINER' },
  { value: 'active_probe', label: 'ACTIVE PROBE' },
  { value: 'cloudflare', label: t.sources.kindCloudflare },
  { value: 'zabbix', label: t.sources.kindZabbix },
];

const sources = ref<TelemetrySourcePublic[]>([]);
const encryptionKeyConfigured = ref(false);
const loading = ref(true);
const loadError = ref<string | null>(null);
const saving = ref(false);
const editingId = ref<string | null>(null);
const deletingId = ref<string | null>(null);
const togglingId = ref<string | null>(null);
const testingId = ref<string | null>(null);
const feedback = ref<Feedback | null>(null);
const secretInput = ref('');
const secretVisible = ref(false);
const clearSecret = ref(false);
const testResults = ref<Record<string, TestResult>>({});

function emptyDraft(): SourceDraft {
  return {
    name: '',
    kind: 'glances',
    pollIntervalSec: 15,
    enabled: true,
    baseUrl: '',
    username: '',
    endpointId: '',
    zoneTag: '',
    accountId: '',
    autoProbeNodes: false,
  };
}

const draft = ref<SourceDraft>(emptyDraft());

const totalCount = computed(() => sources.value.length);
const activeCount = computed(() => sources.value.filter((source) => source.enabled).length);
const editingSource = computed<TelemetrySourcePublic | null>(() => {
  if (editingId.value === null) return null;
  return sources.value.find((source) => source.id === editingId.value) ?? null;
});
const secretPlaceholder = computed(() => {
  if (editingId.value !== null && editingSource.value?.hasSecret === true) {
    return clearSecret.value
      ? tr('Secret will be cleared on save', 'El secreto se borrará al guardar')
      : tr(
          '•••••••• (leave blank to keep existing)',
          '•••••••• (deja vacío para mantener el actual)',
        );
  }
  return draft.value.kind === 'portainer'
    ? tr('${PORTAINER_API_KEY} or API token', '${PORTAINER_API_KEY} o token de API')
    : draft.value.kind === 'cloudflare'
      ? tr('${CLOUDFLARE_API_TOKEN} or API token', '${CLOUDFLARE_API_TOKEN} o token de API')
      : draft.value.kind === 'zabbix'
        ? tr('${ZABBIX_API_TOKEN} or API token', '${ZABBIX_API_TOKEN} o token de API')
        : tr(
            '${GLANCES_PASSWORD} or password (optional)',
            '${GLANCES_PASSWORD} o contraseña (opcional)',
          );
});

const secretFieldLabel = computed(() => {
  if (draft.value.kind === 'cloudflare') return t.sources.cloudflare.token;
  if (draft.value.kind === 'zabbix') return t.sources.zabbix.token;
  return t.sources.secret;
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSourceKind(value: unknown): value is TelemetrySourceKind {
  return (
    value === 'glances' ||
    value === 'portainer' ||
    value === 'active_probe' ||
    value === 'cloudflare' ||
    value === 'zabbix'
  );
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseConfig(value: unknown): SourceConfig {
  const config: SourceConfig = {};
  if (!isRecord(value)) return config;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
      config[key] = entry;
    }
  }
  return config;
}

function parseSource(value: unknown): TelemetrySourcePublic | null {
  if (!isRecord(value)) return null;
  const id = readString(value.id);
  const name = readString(value.name);
  if (id.length === 0 || name.length === 0 || !isSourceKind(value.kind)) return null;
  const secretMode =
    value.secretMode === 'env' || value.secretMode === 'encrypted' ? value.secretMode : 'none';
  const lastStatus =
    value.lastStatus === 'ok' || value.lastStatus === 'degraded' || value.lastStatus === 'error'
      ? value.lastStatus
      : null;
  return {
    id,
    name,
    kind: value.kind,
    enabled: value.enabled !== false,
    pollIntervalSec:
      typeof value.pollIntervalSec === 'number' && Number.isFinite(value.pollIntervalSec)
        ? value.pollIntervalSec
        : 15,
    config: parseConfig(value.config),
    hasSecret: value.hasSecret === true,
    secretMode,
    secretEnvRef: readNullableString(value.secretEnvRef),
    lastStatus,
    lastError: readNullableString(value.lastError),
    lastCheckedAt: readNullableString(value.lastCheckedAt),
    createdAt: readString(value.createdAt),
    updatedAt: readString(value.updatedAt),
  };
}

function readConfigString(config: SourceConfig, key: string): string {
  const value = config[key];
  return typeof value === 'string' ? value : '';
}

function readConfigBoolean(config: SourceConfig, key: string): boolean {
  return config[key] === true;
}

function autoProbeEnabled(config: SourceConfig): boolean {
  return (
    readConfigBoolean(config, 'autoProbeHostnames') ||
    readConfigBoolean(config, 'autoProbeNodes') ||
    readConfigBoolean(config, 'autoProbe')
  );
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function readError(payload: unknown, fallback: string): string {
  if (isRecord(payload)) {
    if (typeof payload.error === 'string' && payload.error.length > 0) return payload.error;
    if (typeof payload.message === 'string' && payload.message.length > 0) return payload.message;
  }
  return fallback;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatTimestamp(iso: string | null): string {
  if (iso === null || iso.length === 0) return tr('NEVER', 'NUNCA');
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 19).replace('T', ' ');
  return [
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  ].join(' ');
}

function kindLabel(kind: TelemetrySourceKind): string {
  return kind === 'active_probe' ? 'ACTIVE PROBE' : kind.toUpperCase();
}

function kindTone(kind: TelemetrySourceKind): string {
  if (kind === 'cloudflare') return 'var(--brand-primary)';
  if (kind === 'zabbix') return 'var(--status-degraded)';
  return 'var(--text-secondary)';
}

function secretLabel(source: TelemetrySourcePublic): string {
  if (source.secretMode === 'env') {
    return source.secretEnvRef !== null ? `ENV: ${source.secretEnvRef}` : tr('ENV REF', 'REF ENV');
  }
  if (source.secretMode === 'encrypted') return tr('ENCRYPTED', 'CIFRADO');
  return tr('NO SECRET', 'SIN SECRETO');
}

function secretTone(source: TelemetrySourcePublic): string {
  if (source.secretMode === 'encrypted') return 'var(--status-healthy)';
  if (source.secretMode === 'env') return 'var(--brand-primary)';
  return 'var(--text-muted)';
}

function statusTone(source: TelemetrySourcePublic): string {
  if (source.lastStatus === 'ok') return 'var(--status-healthy)';
  if (source.lastStatus === 'degraded') return 'var(--status-degraded)';
  if (source.lastStatus === 'error') return 'var(--status-down)';
  return 'var(--text-muted)';
}

function statusLabel(source: TelemetrySourcePublic): string {
  if (source.lastStatus === null) return tr('NEVER CHECKED', 'NUNCA COMPROBADO');
  if (source.lastStatus === 'ok') return 'OK';
  if (source.lastStatus === 'degraded') return tr('DEGRADED', 'DEGRADADO');
  return tr('ERROR', 'ERROR');
}

function configSummary(source: TelemetrySourcePublic): string {
  if (source.kind === 'active_probe') {
    return autoProbeEnabled(source.config)
      ? tr('AUTO-PROBE NODES: ON', 'SONDEO AUTOMÁTICO: SÍ')
      : tr('AUTO-PROBE NODES: OFF', 'SONDEO AUTOMÁTICO: NO');
  }
  if (source.kind === 'cloudflare') {
    const zoneTag = readConfigString(source.config, 'zoneTag');
    const accountId = readConfigString(source.config, 'accountId');
    const zone = zoneTag.length > 0 ? `ZONE ${zoneTag}` : tr('ZONE —', 'ZONA —');
    return accountId.length > 0 ? `${zone} // ACCOUNT ${accountId}` : zone;
  }
  if (source.kind === 'zabbix') {
    const baseUrl = readConfigString(source.config, 'baseUrl');
    return `${baseUrl} // JSON-RPC`;
  }
  const baseUrl = readConfigString(source.config, 'baseUrl');
  if (source.kind === 'glances') {
    const username = readConfigString(source.config, 'username');
    return username.length > 0 ? `${baseUrl} // ${username}` : baseUrl;
  }
  const endpointId = readConfigString(source.config, 'endpointId');
  return endpointId.length > 0
    ? `${baseUrl} // ENDPOINT ${endpointId}`
    : `${baseUrl} // ${tr('AUTO-DETECT', 'AUTO-DETECCIÓN')}`;
}

function clampPoll(value: number): number {
  if (!Number.isFinite(value)) return 15;
  return Math.min(300, Math.max(5, Math.round(value)));
}

function buildConfig(source: SourceDraft): SourceConfig {
  if (source.kind === 'active_probe') {
    return { autoProbeHostnames: source.autoProbeNodes };
  }
  if (source.kind === 'cloudflare') {
    const config: SourceConfig = { zoneTag: source.zoneTag.trim() };
    const accountId = source.accountId.trim();
    if (accountId.length > 0) config.accountId = accountId;
    return config;
  }
  if (source.kind === 'glances') {
    const config: SourceConfig = { baseUrl: source.baseUrl.trim() };
    const username = source.username.trim();
    if (username.length > 0) config.username = username;
    return config;
  }
  if (source.kind === 'zabbix') {
    return { baseUrl: source.baseUrl.trim() };
  }
  const config: SourceConfig = { baseUrl: source.baseUrl.trim() };
  const endpointId = source.endpointId.trim();
  if (endpointId.length > 0) config.endpointId = endpointId;
  return config;
}

function sourcePayload(
  name: string,
  kind: TelemetrySourceKind,
  enabled: boolean,
  pollIntervalSec: number,
  config: SourceConfig,
): Record<string, unknown> {
  return { name, kind, enabled, pollIntervalSec, config };
}

function isEnvReference(value: string): boolean {
  return value.startsWith('${');
}

function isValidEnvReference(value: string): boolean {
  return /^\$\{[A-Z0-9_]+\}$/.test(value);
}

function parseTestResult(payload: unknown, httpOk: boolean): TestResult {
  let status: string | null = null;
  let message = '';
  let latencyMs: number | null = null;
  let okFlag = httpOk;
  if (isRecord(payload)) {
    const nested = isRecord(payload.result) ? payload.result : null;
    if (typeof payload.lastStatus === 'string') status = payload.lastStatus;
    else if (typeof payload.status === 'string') status = payload.status;
    else if (nested !== null && typeof nested.lastStatus === 'string') status = nested.lastStatus;
    else if (nested !== null && typeof nested.status === 'string') status = nested.status;
    if (typeof payload.message === 'string') message = payload.message;
    else if (typeof payload.error === 'string') message = payload.error;
    else if (nested !== null && typeof nested.message === 'string') message = nested.message;
    if (typeof payload.latencyMs === 'number' && Number.isFinite(payload.latencyMs)) {
      latencyMs = payload.latencyMs;
    } else if (
      nested !== null &&
      typeof nested.latencyMs === 'number' &&
      Number.isFinite(nested.latencyMs)
    ) {
      latencyMs = nested.latencyMs;
    }
    if (payload.ok === true || payload.success === true) okFlag = true;
    else if (payload.ok === false || payload.success === false) okFlag = false;
    else if (nested !== null && typeof nested.ok === 'boolean') okFlag = nested.ok;
  }
  if (status === 'error' || status === 'down') okFlag = false;
  const tone: TestResult['tone'] =
    status === 'error' || status === 'down'
      ? 'error'
      : status === 'degraded'
        ? 'degraded'
        : okFlag || status === 'ok'
          ? 'ok'
          : 'error';
  const parts: string[] = [
    tone === 'ok'
      ? tr('TEST OK', 'PRUEBA OK')
      : tone === 'degraded'
        ? tr('DEGRADED', 'DEGRADADO')
        : tr('TEST FAILED', 'PRUEBA FALLIDA'),
  ];
  if (latencyMs !== null) parts.push(`${Math.round(latencyMs)} MS`);
  if (message.length > 0) parts.push(message.toUpperCase());
  return { tone, text: parts.join(' // ') };
}

async function loadSources(): Promise<void> {
  loading.value = true;
  loadError.value = null;
  try {
    const response = await fetch('/api/sources', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`GET /api/sources failed (${response.status})`);
    const payload: unknown = await response.json();
    const rawSources = isRecord(payload) ? payload.sources : null;
    if (!Array.isArray(rawSources)) throw new Error('Malformed /api/sources payload');
    sources.value = rawSources
      .map(parseSource)
      .filter((source): source is TelemetrySourcePublic => source !== null);
    encryptionKeyConfigured.value = isRecord(payload) && payload.encryptionKeyConfigured === true;
  } catch (error) {
    loadError.value = describeError(error, tr('SOURCE LOAD FAILED', 'CARGA DE FUENTES FALLIDA'));
  } finally {
    loading.value = false;
  }
}

function startEdit(source: TelemetrySourcePublic): void {
  editingId.value = source.id;
  secretInput.value = '';
  secretVisible.value = false;
  clearSecret.value = false;
  feedback.value = null;
  draft.value = {
    name: source.name,
    kind: source.kind,
    pollIntervalSec: clampPoll(source.pollIntervalSec),
    enabled: source.enabled,
    baseUrl: readConfigString(source.config, 'baseUrl'),
    username: readConfigString(source.config, 'username'),
    endpointId: readConfigString(source.config, 'endpointId'),
    zoneTag: readConfigString(source.config, 'zoneTag'),
    accountId: readConfigString(source.config, 'accountId'),
    autoProbeNodes:
      readConfigBoolean(source.config, 'autoProbeHostnames') ||
      readConfigBoolean(source.config, 'autoProbeNodes') ||
      readConfigBoolean(source.config, 'autoProbe'),
  };
}

function cancelEdit(): void {
  editingId.value = null;
  secretInput.value = '';
  secretVisible.value = false;
  clearSecret.value = false;
  feedback.value = null;
  draft.value = emptyDraft();
}

function markClearSecret(): void {
  clearSecret.value = true;
  secretInput.value = '';
}

function undoClearSecret(): void {
  clearSecret.value = false;
}

function onEnabledChange(event: Event): void {
  draft.value.enabled = (event.target as HTMLInputElement).checked;
}

function onKindChange(): void {
  secretInput.value = '';
  const source = editingSource.value;
  clearSecret.value = source?.hasSecret === true && source.kind !== draft.value.kind;
  if (draft.value.kind === 'cloudflare') draft.value.pollIntervalSec = 60;
}

function onAutoProbeChange(event: Event): void {
  draft.value.autoProbeNodes = (event.target as HTMLInputElement).checked;
}

function onSecretInput(): void {
  clearSecret.value = false;
}

async function saveSource(): Promise<void> {
  if (saving.value) return;
  feedback.value = null;

  const name = draft.value.name.trim();
  if (name.length === 0) {
    feedback.value = {
      tone: 'error',
      text: tr('SOURCE NAME IS REQUIRED', 'EL NOMBRE DE LA FUENTE ES OBLIGATORIO'),
    };
    return;
  }

  const kind = draft.value.kind;
  if (kind === 'glances' || kind === 'portainer' || kind === 'zabbix') {
    const baseUrl = draft.value.baseUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(baseUrl)) {
      feedback.value = {
        tone: 'error',
        text: tr(
          'BASE URL MUST START WITH HTTP:// OR HTTPS://',
          'LA URL BASE DEBE EMPEZAR POR HTTP:// O HTTPS://',
        ),
      };
      return;
    }
  }
  if (kind === 'cloudflare' && draft.value.zoneTag.trim().length === 0) {
    feedback.value = {
      tone: 'error',
      text: tr('ZONE ID IS REQUIRED FOR CLOUDFLARE', 'EL ZONE ID ES OBLIGATORIO PARA CLOUDFLARE'),
    };
    return;
  }

  const secret = secretInput.value.trim();
  if (secret.length > 0 && isEnvReference(secret) && !isValidEnvReference(secret)) {
    feedback.value = {
      tone: 'error',
      text: tr(
        'ENV REFERENCE MUST LOOK LIKE ${VAR_NAME}',
        'LA REFERENCIA DE ENTORNO DEBE SER ${VAR_NAME}',
      ),
    };
    return;
  }
  const editingHasSecret = editingSource.value?.hasSecret === true;
  const keepsExistingSecret =
    editingId.value !== null && editingHasSecret && secret.length === 0 && !clearSecret.value;
  const secretRequired = kind === 'portainer' || kind === 'cloudflare' || kind === 'zabbix';
  if (secretRequired && secret.length === 0 && !keepsExistingSecret) {
    feedback.value = {
      tone: 'error',
      text:
        kind === 'cloudflare'
          ? tr(
              'CLOUDFLARE REQUIRES AN API TOKEN OR ${ENV_VAR}',
              'CLOUDFLARE REQUIERE UN TOKEN DE API O ${ENV_VAR}',
            )
          : kind === 'zabbix'
            ? tr(
                'ZABBIX REQUIRES AN API TOKEN OR ${ENV_VAR}',
                'ZABBIX REQUIERE UN TOKEN DE API O ${ENV_VAR}',
              )
            : tr(
                'PORTAINER REQUIRES AN API KEY OR ${ENV_VAR}',
                'PORTAINER REQUIERE UNA API KEY O ${ENV_VAR}',
              ),
    };
    return;
  }

  saving.value = true;
  const payload = sourcePayload(
    name,
    kind,
    draft.value.enabled,
    clampPoll(draft.value.pollIntervalSec),
    buildConfig(draft.value),
  );
  if (secret.length > 0) payload.secret = secret;
  if (editingId.value !== null && clearSecret.value) {
    // `secret: ""` clears the vault entry; `clearSecret` is a forward-compatible hint.
    payload.secret = '';
    payload.clearSecret = true;
  }

  const isEdit = editingId.value !== null;
  const url = isEdit ? `/api/sources/${encodeURIComponent(editingId.value ?? '')}` : '/api/sources';
  try {
    const response = await fetch(url, {
      method: isEdit ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      throw new Error(
        readError(body, `${isEdit ? 'PUT' : 'POST'} /api/sources failed (${response.status})`),
      );
    }
    feedback.value = {
      tone: 'ok',
      text: isEdit
        ? tr('SOURCE UPDATED', 'FUENTE ACTUALIZADA')
        : tr('SOURCE CREATED', 'FUENTE CREADA'),
    };
    editingId.value = null;
    secretInput.value = '';
    secretVisible.value = false;
    clearSecret.value = false;
    draft.value = emptyDraft();
    await loadSources();
  } catch (error) {
    feedback.value = {
      tone: 'error',
      text: describeError(
        error,
        tr('SOURCE SAVE FAILED', 'GUARDADO DE FUENTE FALLIDO'),
      ).toUpperCase(),
    };
  } finally {
    saving.value = false;
  }
}

async function toggleSource(source: TelemetrySourcePublic): Promise<void> {
  if (togglingId.value !== null) return;
  togglingId.value = source.id;
  feedback.value = null;
  try {
    const response = await fetch(`/api/sources/${encodeURIComponent(source.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(
        sourcePayload(
          source.name,
          source.kind,
          !source.enabled,
          clampPoll(source.pollIntervalSec),
          source.config,
        ),
      ),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      throw new Error(readError(body, `PUT /api/sources failed (${response.status})`));
    }
    await loadSources();
  } catch (error) {
    feedback.value = {
      tone: 'error',
      text: describeError(
        error,
        tr('SOURCE TOGGLE FAILED', 'CAMBIO DE ESTADO FALLIDO'),
      ).toUpperCase(),
    };
  } finally {
    togglingId.value = null;
  }
}

async function deleteSource(source: TelemetrySourcePublic): Promise<void> {
  if (deletingId.value !== null) return;
  deletingId.value = source.id;
  feedback.value = null;
  try {
    const response = await fetch(`/api/sources/${encodeURIComponent(source.id)}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      throw new Error(readError(body, `DELETE /api/sources failed (${response.status})`));
    }
    if (editingId.value === source.id) cancelEdit();
    delete testResults.value[source.id];
    feedback.value = {
      tone: 'ok',
      text: tr(
        `SOURCE ${source.name.toUpperCase()} DELETED`,
        `FUENTE ${source.name.toUpperCase()} BORRADA`,
      ),
    };
    await loadSources();
  } catch (error) {
    feedback.value = {
      tone: 'error',
      text: describeError(
        error,
        tr('SOURCE DELETE FAILED', 'BORRADO DE FUENTE FALLIDO'),
      ).toUpperCase(),
    };
  } finally {
    deletingId.value = null;
  }
}

async function testSource(source: TelemetrySourcePublic): Promise<void> {
  if (testingId.value !== null) return;
  testingId.value = source.id;
  feedback.value = null;
  try {
    const response = await fetch(`/api/sources/${encodeURIComponent(source.id)}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
    });
    const body: unknown = await response.json().catch(() => null);
    testResults.value = {
      ...testResults.value,
      [source.id]: parseTestResult(body, response.ok),
    };
    await loadSources();
  } catch (error) {
    testResults.value = {
      ...testResults.value,
      [source.id]: {
        tone: 'error',
        text: describeError(
          error,
          tr('TEST REQUEST FAILED', 'PRUEBA DE CONEXIÓN FALLIDA'),
        ).toUpperCase(),
      },
    };
  } finally {
    testingId.value = null;
  }
}

function testTone(result: TestResult | undefined): string {
  if (result === undefined) return 'var(--text-muted)';
  if (result.tone === 'ok') return 'var(--status-healthy)';
  if (result.tone === 'degraded') return 'var(--status-degraded)';
  return 'var(--status-down)';
}

onMounted(() => {
  void loadSources();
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
          style="background-color: var(--brand-primary)"
          aria-hidden="true"
        />
        <span class="text-[var(--text-primary)]"
          >{{ tr('SOURCES', 'FUENTES') }}: {{ totalCount }}</span
        >
      </span>

      <span
        class="flex items-center gap-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :style="{
            backgroundColor: activeCount > 0 ? 'var(--status-healthy)' : 'var(--text-muted)',
          }"
          aria-hidden="true"
        />
        <span class="tabular-nums text-[var(--text-primary)]"
          >{{ t.sources.active }}: {{ activeCount }}</span
        >
      </span>

      <span
        class="flex items-center gap-1.5 font-mono-tech text-[10px] text-[var(--text-secondary)]"
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :style="{
            backgroundColor: encryptionKeyConfigured
              ? 'var(--status-healthy)'
              : 'var(--status-degraded)',
          }"
          aria-hidden="true"
        />
        <span v-if="encryptionKeyConfigured" class="text-[var(--text-primary)]">
          {{ `SECRET VAULT: ${t.sources.vaultReady}` }}
        </span>
        <span v-else class="text-[var(--text-primary)]">
          {{ `SECRET VAULT: ${t.sources.vaultEnvOnly}` }}
        </span>
      </span>

      <button type="button" class="source-btn ml-auto" :disabled="loading" @click="loadSources">
        {{ loading ? tr('SYNCING', 'SINCRONIZANDO') : tr('REFRESH', 'ACTUALIZAR') }}
      </button>
    </div>

    <p
      v-if="!encryptionKeyConfigured"
      class="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-1.5 font-mono-tech text-[9px] leading-[1.5] uppercase tracking-[0.06em] text-[var(--text-muted)] sm:px-6"
    >
      {{
        tr(
          'Secrets can be entered as ${PORTAINER_API_KEY} env references, or set ISOPULSE_SECRET_KEY to enable write-only AES-256-GCM encrypted storage.',
          'Los secretos pueden introducirse como referencias de entorno ${PORTAINER_API_KEY}, o definir ISOPULSE_SECRET_KEY para habilitar el almacenamiento cifrado AES-256-GCM de solo escritura.',
        )
      }}
    </p>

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
            {{ editingId === null ? t.sources.newSource : t.sources.editSource }}
          </p>
          <span
            v-if="editingSource !== null"
            class="max-w-[160px] truncate font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
          >
            {{ editingSource.name }}
          </span>
        </header>

        <form class="space-y-2.5 px-3 py-3" @submit.prevent="saveSource">
          <div class="grid grid-cols-2 gap-2">
            <div class="col-span-2">
              <label class="source-label" for="source-name">{{ t.sources.name }}</label>
              <input
                id="source-name"
                v-model="draft.name"
                type="text"
                class="source-input"
                placeholder="Glances Swarm Node 1"
                autocomplete="off"
                spellcheck="false"
              />
            </div>

            <div>
              <label class="source-label" for="source-kind">{{ t.sources.kind }}</label>
              <select
                id="source-kind"
                v-model="draft.kind"
                class="source-input"
                @change="onKindChange"
              >
                <option v-for="kind in SOURCE_KINDS" :key="kind.value" :value="kind.value">
                  {{ kind.label }}
                </option>
              </select>
            </div>

            <div>
              <label class="source-label" for="source-poll">{{ t.sources.pollInterval }}</label>
              <input
                id="source-poll"
                v-model.number="draft.pollIntervalSec"
                type="number"
                min="5"
                max="300"
                step="1"
                class="source-input tabular-nums"
              />
            </div>
          </div>

          <label class="flex items-center gap-2 pt-0.5">
            <input
              type="checkbox"
              class="source-checkbox"
              :checked="draft.enabled"
              @change="onEnabledChange"
            />
            <span class="source-label mb-0">{{ t.sources.enabled }}</span>
            <span
              class="font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
            >
              {{ draft.enabled ? tr('POLLING ACTIVE', 'SONDEO ACTIVO') : tr('PAUSED', 'PAUSADO') }}
            </span>
          </label>

          <template v-if="draft.kind === 'cloudflare'">
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="source-label" for="source-zone-tag">
                  {{ t.sources.cloudflare.zoneTag }}
                </label>
                <input
                  id="source-zone-tag"
                  v-model="draft.zoneTag"
                  type="text"
                  class="source-input tabular-nums"
                  placeholder="023e105f4ecef8ad9ca31a8372d0c353"
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
              <div>
                <label class="source-label" for="source-account-id">
                  {{ t.sources.cloudflare.accountId }}
                </label>
                <input
                  id="source-account-id"
                  v-model="draft.accountId"
                  type="text"
                  class="source-input tabular-nums"
                  placeholder="01a7362d577a6c3019a474fd6f485823"
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
            </div>
            <p class="source-hint">
              {{
                tr(
                  'Zone analytics use the Cloudflare GraphQL API. Account ID is only needed to read LB pool health.',
                  'Las analíticas de zona usan la API GraphQL de Cloudflare. El Account ID solo es necesario para leer la salud de los pools LB.',
                )
              }}
            </p>
          </template>

          <template v-else-if="draft.kind === 'zabbix'">
            <div>
              <label class="source-label" for="source-base-url">
                {{ t.sources.zabbix.baseUrl }}
              </label>
              <input
                id="source-base-url"
                v-model="draft.baseUrl"
                type="text"
                class="source-input tabular-nums"
                placeholder="https://zabbix.internal"
                autocomplete="off"
                spellcheck="false"
              />
            </div>
            <p class="source-hint">
              {{
                tr(
                  'isoPulse calls /api_jsonrpc.php and detects Zabbix 7 Bearer tokens versus Zabbix 6 auth automatically.',
                  'isoPulse llama a /api_jsonrpc.php y detecta automáticamente los tokens Bearer de Zabbix 7 frente a la autenticación de Zabbix 6.',
                )
              }}
            </p>
          </template>

          <template v-else-if="draft.kind === 'glances' || draft.kind === 'portainer'">
            <div>
              <label class="source-label" for="source-base-url">{{ t.sources.baseUrl }}</label>
              <input
                id="source-base-url"
                v-model="draft.baseUrl"
                type="text"
                class="source-input tabular-nums"
                :placeholder="
                  draft.kind === 'glances'
                    ? 'http://100.x.y.z:61208'
                    : 'https://portainer.local:9443'
                "
                autocomplete="off"
                spellcheck="false"
              />
            </div>

            <div>
              <label class="source-label" for="source-optional">
                {{ draft.kind === 'glances' ? t.sources.username : t.sources.endpointId }}
              </label>
              <input
                id="source-optional"
                v-if="draft.kind === 'glances'"
                v-model="draft.username"
                type="text"
                class="source-input"
                placeholder="glances"
                autocomplete="off"
                spellcheck="false"
              />
              <input
                id="source-optional"
                v-else
                v-model="draft.endpointId"
                type="text"
                class="source-input tabular-nums"
                :placeholder="tr('Auto-detect', 'Detección automática')"
                autocomplete="off"
                spellcheck="false"
              />
            </div>
          </template>

          <template v-else>
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                class="source-checkbox"
                :checked="draft.autoProbeNodes"
                @change="onAutoProbeChange"
              />
              <span class="source-label mb-0">{{ t.sources.autoProbe }}</span>
            </label>
            <p class="source-hint">
              {{
                tr(
                  'Explicit node probe bindings always run. Auto-probe only fills the gap for nodes with a hostname or IP and no explicit probe URL.',
                  'Los vínculos de sondeo explícitos siempre se ejecutan. El sondeo automático solo cubre nodos con hostname o IP y sin URL de sondeo explícita.',
                )
              }}
            </p>
          </template>

          <template v-if="draft.kind !== 'active_probe'">
            <div>
              <label class="source-label" for="source-secret">
                {{ secretFieldLabel }}
              </label>
              <div class="flex items-stretch gap-1">
                <input
                  id="source-secret"
                  v-model="secretInput"
                  :type="secretVisible ? 'text' : 'password'"
                  class="source-input min-w-0 flex-1"
                  :placeholder="secretPlaceholder"
                  autocomplete="new-password"
                  spellcheck="false"
                  @input="onSecretInput"
                />
                <button
                  type="button"
                  class="source-btn shrink-0"
                  :aria-pressed="secretVisible"
                  @click="secretVisible = !secretVisible"
                >
                  {{ secretVisible ? tr('HIDE', 'OCULTAR') : tr('SHOW', 'MOSTRAR') }}
                </button>
              </div>
            </div>

            <p class="source-hint" :class="{ 'text-[var(--status-degraded)]': clearSecret }">
              <template v-if="clearSecret">
                {{ tr('SECRET WILL BE CLEARED ON SAVE.', 'EL SECRETO SE BORRARÁ AL GUARDAR.') }}
                <button type="button" class="source-link" @click="undoClearSecret">
                  {{ tr('UNDO', 'DESHACER') }}
                </button>
              </template>
              <template v-else>
                {{
                  tr(
                    'Enter ${ENV_VAR} to resolve server-side, or a raw token to store write-only encrypted. Never returned to the browser.',
                    'Introduce ${ENV_VAR} para resolverlo en el servidor, o un token en claro para guardarlo cifrado de solo escritura. Nunca se devuelve al navegador.',
                  )
                }}
              </template>
            </p>

            <button
              v-if="editingId !== null && editingSource?.hasSecret === true && !clearSecret"
              type="button"
              class="source-link self-start text-[var(--text-muted)] hover:text-[var(--status-down)]"
              @click="markClearSecret"
            >
              {{ t.sources.clearSecret }}
            </button>
          </template>

          <p
            v-if="feedback !== null"
            role="status"
            aria-live="polite"
            class="font-mono-tech text-[10px] leading-[1.4]"
            :style="{
              color: feedback.tone === 'ok' ? 'var(--status-healthy)' : 'var(--status-down)',
            }"
          >
            {{ feedback.text }}
          </p>

          <div class="flex items-center gap-2 pt-0.5">
            <button type="submit" class="source-btn flex-1 justify-center" :disabled="saving">
              {{
                saving
                  ? editingId === null
                    ? tr('CREATING...', 'CREANDO...')
                    : tr('SAVING...', 'GUARDANDO...')
                  : editingId === null
                    ? `+ ${t.sources.create}`
                    : t.sources.update
              }}
            </button>
            <button
              v-if="editingId !== null"
              type="button"
              class="source-btn"
              :disabled="saving"
              @click="cancelEdit"
            >
              {{ t.sources.cancel }}
            </button>
          </div>
        </form>
      </section>

      <section
        class="flex min-h-0 flex-col rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] lg:col-span-7"
      >
        <header
          class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5"
        >
          <div class="min-w-0">
            <div class="flex items-baseline gap-2">
              <p
                class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
              >
                {{ t.sources.title }}
              </p>
              <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
                {{ totalCount }}
              </span>
            </div>
            <p class="mt-0.5 font-mono-tech text-[9px] leading-[1.4] text-[var(--text-muted)]">
              {{ t.sources.subtitle }}
            </p>
          </div>
          <span
            class="hidden font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)] sm:block"
          >
            PROBE // GLANCES // PORTAINER // CLOUDFLARE // ZABBIX
          </span>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <p
            v-if="loading && sources.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ tr('SYNCING SOURCES...', 'SINCRONIZANDO FUENTES...') }}
          </p>
          <p
            v-else-if="loadError !== null"
            class="px-3 py-3 font-mono-tech text-[10px] leading-[1.5] text-[var(--status-down)]"
          >
            {{ loadError.toUpperCase() }}
          </p>
          <p
            v-else-if="sources.length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] text-[var(--text-muted)]"
          >
            {{ t.sources.empty }}
          </p>

          <ul v-else class="divide-y divide-[var(--border-subtle)]">
            <li v-for="source in sources" :key="source.id" class="px-3 py-2.5">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0 flex-1">
                  <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span
                      class="source-tag"
                      :style="{
                        borderColor: kindTone(source.kind),
                        color: kindTone(source.kind),
                      }"
                      >{{ kindLabel(source.kind) }}</span
                    >
                    <p
                      class="min-w-0 truncate font-mono-tech text-[11px] text-[var(--text-primary)]"
                    >
                      {{ source.name }}
                    </p>
                    <span
                      class="source-tag"
                      :style="{
                        borderColor: secretTone(source),
                        color: secretTone(source),
                      }"
                    >
                      {{ secretLabel(source) }}
                    </span>
                    <span v-if="!source.enabled" class="source-tag text-[var(--text-muted)]">
                      {{ tr('DISABLED', 'DESACTIVADA') }}
                    </span>
                  </div>

                  <p class="mt-1 truncate font-mono-tech text-[10px] text-[var(--text-secondary)]">
                    {{ configSummary(source) }}
                  </p>

                  <div
                    class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                  >
                    <span class="flex items-center gap-1.5">
                      <span
                        class="h-1.5 w-1.5 rounded-full"
                        :style="{ backgroundColor: statusTone(source) }"
                        aria-hidden="true"
                      />
                      <span class="text-[var(--text-secondary)]">{{ statusLabel(source) }}</span>
                    </span>
                    <span class="tabular-nums"
                      >{{ tr('POLL', 'SONDEO') }} {{ source.pollIntervalSec }}S</span
                    >
                    <span v-if="source.lastCheckedAt !== null" class="tabular-nums">
                      {{ tr('LAST', 'ÚLTIMO') }} {{ formatTimestamp(source.lastCheckedAt) }}
                    </span>
                    <span
                      v-if="source.lastError !== null"
                      class="max-w-[260px] truncate normal-case tracking-normal text-[var(--status-down)]"
                      :title="source.lastError"
                    >
                      {{ source.lastError }}
                    </span>
                  </div>

                  <p
                    v-if="testResults[source.id] !== undefined"
                    role="status"
                    aria-live="polite"
                    class="mt-1 font-mono-tech text-[10px] leading-[1.4]"
                    :style="{ color: testTone(testResults[source.id]) }"
                  >
                    {{ testResults[source.id]?.text }}
                  </p>
                </div>

                <div class="flex shrink-0 flex-wrap justify-end gap-1">
                  <button
                    type="button"
                    class="source-btn is-test"
                    :disabled="testingId !== null"
                    @click="testSource(source)"
                  >
                    {{ testingId === source.id ? t.sources.testing : t.sources.test }}
                  </button>
                  <button type="button" class="source-btn" @click="startEdit(source)">
                    {{ t.sources.edit }}
                  </button>
                  <button
                    type="button"
                    class="source-btn"
                    :disabled="togglingId !== null"
                    @click="toggleSource(source)"
                  >
                    {{
                      togglingId === source.id
                        ? '...'
                        : source.enabled
                          ? t.sources.disable
                          : t.sources.enable
                    }}
                  </button>
                  <button
                    type="button"
                    class="source-link text-[var(--text-muted)] hover:text-[var(--status-down)]"
                    :disabled="deletingId !== null"
                    @click="deleteSource(source)"
                  >
                    {{ deletingId === source.id ? '...' : t.sources.del }}
                  </button>
                </div>
              </div>
            </li>
          </ul>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.source-label {
  display: block;
  margin-bottom: 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}

.source-input {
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

.source-input:hover,
.source-input:focus {
  border-color: var(--border-strong);
}

.source-input::placeholder {
  color: var(--text-muted);
}

.source-input option {
  background-color: var(--bg-elevated);
  color: var(--text-primary);
}

.source-checkbox {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  accent-color: var(--brand-primary);
  cursor: pointer;
}

.source-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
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
  white-space: nowrap;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.source-btn:hover:enabled {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.source-btn:disabled {
  cursor: not-allowed;
  color: var(--text-muted);
  opacity: 0.6;
}

.source-btn.is-test {
  border-color: color-mix(in srgb, var(--brand-primary) 55%, var(--border-subtle));
  color: var(--brand-primary);
}

.source-btn.is-test:hover:enabled {
  border-color: var(--brand-primary);
  background-color: color-mix(in srgb, var(--brand-primary) 10%, transparent);
}

.source-tag {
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
  color: var(--text-secondary);
}

.source-link {
  border: 0;
  background: transparent;
  padding: 0;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  cursor: pointer;
  transition: color 120ms ease-out;
}

.source-link:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.source-hint {
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  line-height: 1.5;
  letter-spacing: 0.02em;
  color: var(--text-muted);
}
</style>
