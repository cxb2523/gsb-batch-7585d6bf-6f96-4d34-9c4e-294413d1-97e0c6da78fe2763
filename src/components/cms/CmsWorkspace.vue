<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { CmsCategory, CmsDocPage, CmsProject, CmsState } from '../../core/cms/types';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { cmsAppCopy } from '../../core/i18n/app';
import type {
  NodeGlancesBinding,
  NodePortainerBinding,
  NodeProbeBinding,
  NodeTelemetryBinding,
  TopologyNode,
  TopologySchema,
} from '../../core/telemetry/types';
import AppNavbar from '../AppNavbar.vue';
import AccessManager from './AccessManager.vue';
import CategoriesManager from './CategoriesManager.vue';
import ProjectsManager from './ProjectsManager.vue';
import SourcesManager from './SourcesManager.vue';
import TopologyCanvas2D from './TopologyCanvas2D.vue';

type CmsTab = 'topology' | 'projects' | 'categories' | 'sources' | 'access';

type BackupMode = 'export' | 'import';

interface RestoredCounts {
  nodes: number;
  edges: number;
  groups: number;
  sources: number;
}

interface AuthState {
  authEnabled: boolean;
  publicRead: boolean;
  user: { id: string; username: string; displayName: string; role: string } | null;
  canEdit: boolean;
  isAdmin: boolean;
  datasetMode: 'demo' | 'instance';
}

const authState = ref<AuthState>({
  authEnabled: false,
  publicRead: true,
  user: null,
  canEdit: true,
  isAdmin: false,
  datasetMode: 'instance',
});

const locale = getClientLocaleFromLocation();
const t = cmsAppCopy[locale];

function tr(en: string, es: string): string {
  return locale === 'es' ? es : en;
}

const NODE_TYPES = new Set([
  'internet',
  'cdn',
  'lb',
  'frontend',
  'server',
  'db',
  'cache',
  'storage',
]);

const state = ref<CmsState | null>(null);
const loading = ref(true);
const saving = ref(false);
const isDirty = ref(false);
const statusMessage = ref(tr('INITIALIZING CMS...', 'INICIALIZANDO CMS...'));
const activeTab = ref<CmsTab>('topology');
const initialNodeId = ref<string | null>(null);
const initialProjectId = ref<string | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const backupFileInputRef = ref<HTMLInputElement | null>(null);
const backupPassphraseRef = ref<HTMLInputElement | null>(null);
const backupMode = ref<BackupMode | null>(null);
const backupPassphrase = ref('');
const backupConfirmPassphrase = ref('');
const backupFile = ref<File | null>(null);
const backupBusy = ref(false);
const backupError = ref('');

const nodeCount = computed(() => state.value?.topology.nodes.length ?? 0);
const projectCount = computed(() => state.value?.projects.length ?? 0);
const categoryCount = computed(() => state.value?.categories.length ?? 0);

const backupCanSubmit = computed(() => {
  if (backupBusy.value || backupMode.value === null) return false;
  if (backupPassphrase.value.length < 12) return false;
  if (backupMode.value === 'export') {
    return backupPassphrase.value === backupConfirmPassphrase.value;
  }
  return backupFile.value !== null;
});

const tabs = computed<Array<{ id: CmsTab; label: string }>>(() => {
  const items: Array<{ id: CmsTab; label: string }> = [
    { id: 'topology', label: t.tabs.topology },
    { id: 'projects', label: `${t.tabs.projects} (${projectCount.value})` },
    { id: 'categories', label: `${t.tabs.categories} (${categoryCount.value})` },
  ];
  if (authState.value.isAdmin) {
    items.push({ id: 'sources', label: t.tabs.sources });
    items.push({ id: 'access', label: t.tabs.access });
  }
  return items;
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCmsCategory(value: unknown): value is CmsCategory {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    (value.dimension === 'environment' ||
      value.dimension === 'provider' ||
      value.dimension === 'service' ||
      value.dimension === 'general') &&
    typeof value.color === 'string'
  );
}

function isCmsProject(value: unknown): value is CmsProject {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.code === 'string' &&
    Array.isArray(value.categoryIds) &&
    typeof value.docsMarkdown === 'string'
  );
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseProbeBinding(value: unknown): NodeProbeBinding | null {
  if (!isRecord(value)) return null;
  const url = nonEmptyString(value.url);
  if (url === null) return null;
  const binding: NodeProbeBinding = { url };
  if (typeof value.expectedStatus === 'number' && Number.isFinite(value.expectedStatus)) {
    binding.expectedStatus = value.expectedStatus;
  }
  if (value.checkTls === true) binding.checkTls = true;
  return binding;
}

function parseGlancesBinding(value: unknown): NodeGlancesBinding | null {
  if (!isRecord(value)) return null;
  const sourceId = nonEmptyString(value.sourceId);
  if (sourceId === null) return null;
  const binding: NodeGlancesBinding = { sourceId };
  const containerName = nonEmptyString(value.containerName);
  if (containerName !== null) binding.containerName = containerName;
  return binding;
}

function parsePortainerBinding(value: unknown): NodePortainerBinding | null {
  if (!isRecord(value)) return null;
  const sourceId = nonEmptyString(value.sourceId);
  if (sourceId === null) return null;
  const binding: NodePortainerBinding = {
    sourceId,
    serviceName: typeof value.serviceName === 'string' ? value.serviceName.trim() : '',
  };
  return binding;
}

/**
 * Validates and normalizes `node.telemetry` from GET /api/cms and JSON imports.
 * Credentials are never part of this shape; empty sub-objects are dropped.
 */
function parseNodeTelemetry(value: unknown): NodeTelemetryBinding | undefined {
  if (!isRecord(value)) return undefined;
  const telemetry: NodeTelemetryBinding = {};
  const probe = parseProbeBinding(value.probe);
  const glances = parseGlancesBinding(value.glances);
  const portainer = parsePortainerBinding(value.portainer);
  if (probe !== null) telemetry.probe = probe;
  if (glances !== null) telemetry.glances = glances;
  if (portainer !== null) telemetry.portainer = portainer;
  return Object.keys(telemetry).length > 0 ? telemetry : undefined;
}

/**
 * Structural validation shared by GET /api/cms and the JSON importer.
 * Returns a normalized, deeply trusted CmsState or null when the shape is invalid.
 */
function parseCmsState(raw: unknown): CmsState | null {
  if (!isRecord(raw)) return null;
  const topology = raw.topology;
  if (!isRecord(topology)) return null;

  const nodes = topology.nodes;
  const edges = topology.edges;
  const groups = topology.groups;
  if (!Array.isArray(nodes) || !Array.isArray(edges) || !Array.isArray(groups)) return null;

  const nodesValid = nodes.every(
    (node) =>
      isRecord(node) &&
      typeof node.id === 'string' &&
      typeof node.label === 'string' &&
      typeof node.type === 'string' &&
      NODE_TYPES.has(node.type) &&
      typeof node.groupId === 'string' &&
      Array.isArray(node.position) &&
      node.position.length === 2 &&
      node.position.every((value) => typeof value === 'number' && Number.isFinite(value)),
  );
  const edgesValid = edges.every(
    (edge) =>
      isRecord(edge) &&
      typeof edge.id === 'string' &&
      typeof edge.from === 'string' &&
      typeof edge.to === 'string',
  );
  const groupsValid = groups.every(
    (group) =>
      isRecord(group) &&
      typeof group.id === 'string' &&
      typeof group.label === 'string' &&
      Array.isArray(group.bounds) &&
      group.bounds.length === 4 &&
      group.bounds.every((value) => typeof value === 'number' && Number.isFinite(value)),
  );
  if (!nodesValid || !edgesValid || !groupsValid) return null;

  const categories = Array.isArray(raw.categories) ? raw.categories.filter(isCmsCategory) : [];
  const projects = Array.isArray(raw.projects) ? raw.projects.filter(isCmsProject) : [];
  const pages = Array.isArray(raw.pages) ? (raw.pages as CmsDocPage[]) : [];

  const normalizedNodes = nodes.map((node) => {
    if (!isRecord(node)) return node;
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === 'telemetry_sources') continue;
      normalized[key] = value;
    }
    const telemetry = parseNodeTelemetry(node.telemetry);
    if (telemetry === undefined) delete normalized.telemetry;
    else normalized.telemetry = telemetry;
    return normalized;
  });

  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    topology: { groups, nodes: normalizedNodes, edges } as unknown as TopologySchema,
    categories,
    projects,
    pages,
  };
}

function parseAuthState(raw: unknown): AuthState | null {
  if (!isRecord(raw)) return null;
  let user: AuthState['user'] = null;
  const rawUser = raw.user;
  if (
    isRecord(rawUser) &&
    typeof rawUser.id === 'string' &&
    typeof rawUser.username === 'string' &&
    typeof rawUser.role === 'string'
  ) {
    user = {
      id: rawUser.id,
      username: rawUser.username,
      displayName: typeof rawUser.displayName === 'string' ? rawUser.displayName : rawUser.username,
      role: rawUser.role,
    };
  }
  return {
    authEnabled: raw.authEnabled === true,
    publicRead: raw.publicRead !== false,
    user,
    canEdit: raw.canEdit === true,
    isAdmin: raw.isAdmin === true,
    datasetMode: raw.datasetMode === 'demo' ? 'demo' : 'instance',
  };
}

async function loadAuthState(): Promise<void> {
  try {
    const response = await fetch('/api/auth/me', { headers: { accept: 'application/json' } });
    if (!response.ok) return;
    const parsed = parseAuthState(await response.json());
    if (parsed !== null) authState.value = parsed;
  } catch {
    // Keep permissive defaults when the auth endpoint is unavailable.
  }
}

function stamp(): string {
  return new Date().toLocaleTimeString('en-GB', { hour12: false });
}

async function loadState(): Promise<void> {
  loading.value = true;
  try {
    const response = await fetch('/api/cms', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`GET /api/cms failed (${response.status})`);
    const parsed = parseCmsState(await response.json());
    if (parsed === null) throw new Error('Malformed CMS payload');
    state.value = parsed;
    isDirty.value = false;
    statusMessage.value = tr(
      `LOADED ${parsed.topology.nodes.length} NODES @ ${stamp()}`,
      `CARGADOS ${parsed.topology.nodes.length} NODOS @ ${stamp()}`,
    );
  } catch (error) {
    state.value = null;
    statusMessage.value =
      error instanceof Error ? error.message.toUpperCase() : tr('LOAD FAILED', 'CARGA FALLIDA');
  } finally {
    loading.value = false;
  }
}

async function saveState(): Promise<void> {
  if (state.value === null || saving.value) return;
  saving.value = true;
  statusMessage.value = tr('SAVING CMS STATE...', 'GUARDANDO ESTADO CMS...');
  try {
    const response = await fetch('/api/cms', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(state.value),
    });
    if (!response.ok) throw new Error(`PUT /api/cms failed (${response.status})`);
    const parsed = parseCmsState(await response.json());
    if (parsed !== null) state.value = parsed;
    isDirty.value = false;
    statusMessage.value = tr(`SAVED @ ${stamp()}`, `GUARDADO @ ${stamp()}`);
  } catch (error) {
    statusMessage.value =
      error instanceof Error ? error.message.toUpperCase() : tr('SAVE FAILED', 'GUARDADO FALLIDO');
  } finally {
    saving.value = false;
  }
}

function triggerImport(): void {
  fileInputRef.value?.click();
}

async function handleFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const parsed = parseCmsState(JSON.parse(await file.text()));
    if (parsed === null) throw new Error(tr('INVALID STRUCTURE', 'ESTRUCTURA INVÁLIDA'));
    state.value = parsed;
    isDirty.value = true;
    activeTab.value = 'topology';
    statusMessage.value = tr(
      `IMPORTED ${file.name.toUpperCase()} // UNSAVED`,
      `IMPORTADO ${file.name.toUpperCase()} // SIN GUARDAR`,
    );
  } catch (error) {
    statusMessage.value = tr(
      `IMPORT REJECTED: ${error instanceof Error ? error.message.toUpperCase() : 'PARSE ERROR'}`,
      `IMPORTACIÓN RECHAZADA: ${error instanceof Error ? error.message.toUpperCase() : 'ERROR DE PARSEO'}`,
    );
  } finally {
    input.value = '';
  }
}

/**
 * Builds the downloadable CmsState snapshot. Only CmsState fields are emitted:
 * telemetry_sources is never part of the export, and node.telemetry contains
 * source ids / URLs only (credentials stay in the server vault).
 */
function exportSnapshot(current: CmsState): CmsState {
  return {
    version: current.version,
    updatedAt: current.updatedAt,
    topology: {
      groups: current.topology.groups,
      nodes: current.topology.nodes.map((node): TopologyNode => {
        const snapshot: TopologyNode = {
          id: node.id,
          label: node.label,
          type: node.type,
          groupId: node.groupId,
          position: [node.position[0], node.position[1]],
        };
        if (node.color !== undefined) snapshot.color = node.color;
        if (node.ip !== undefined) snapshot.ip = node.ip;
        if (node.hostname !== undefined) snapshot.hostname = node.hostname;
        if (node.categoryIds !== undefined) snapshot.categoryIds = [...node.categoryIds];
        if (node.projectIds !== undefined) snapshot.projectIds = [...node.projectIds];
        if (node.docsMarkdown !== undefined) snapshot.docsMarkdown = node.docsMarkdown;
        if (node.links !== undefined) snapshot.links = node.links.map((link) => ({ ...link }));
        if (node.telemetry !== undefined) {
          const telemetry: NodeTelemetryBinding = {};
          if (node.telemetry.probe !== undefined) {
            telemetry.probe = { ...node.telemetry.probe };
          }
          if (node.telemetry.glances !== undefined) {
            telemetry.glances = { ...node.telemetry.glances };
          }
          if (node.telemetry.portainer !== undefined) {
            telemetry.portainer = { ...node.telemetry.portainer };
          }
          if (Object.keys(telemetry).length > 0) snapshot.telemetry = telemetry;
        }
        return snapshot;
      }),
      edges: current.topology.edges.map((edge) => ({ ...edge })),
    },
    categories: current.categories,
    projects: current.projects,
    pages: current.pages ?? [],
  };
}

function exportJson(): void {
  if (state.value === null) return;
  const snapshot = exportSnapshot(state.value);
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'isopulse-cms.json';
  anchor.click();
  URL.revokeObjectURL(url);
  statusMessage.value = tr(`EXPORTED @ ${stamp()}`, `EXPORTADO @ ${stamp()}`);
}

function openBackup(mode: BackupMode): void {
  backupMode.value = mode;
  backupError.value = '';
  void nextTick(() => {
    backupPassphraseRef.value?.focus();
  });
}

/** Clears every secret/temporary field immediately; call before closing the dialog. */
function clearBackupInputs(): void {
  backupPassphrase.value = '';
  backupConfirmPassphrase.value = '';
  backupFile.value = null;
  backupError.value = '';
  if (backupFileInputRef.value !== null) backupFileInputRef.value.value = '';
}

function closeBackup(): void {
  backupMode.value = null;
  backupBusy.value = false;
  clearBackupInputs();
}

function triggerBackupFilePick(): void {
  backupFileInputRef.value?.click();
}

function handleBackupFileChange(event: Event): void {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  backupFile.value = input.files?.[0] ?? null;
  backupError.value = '';
}

/** Extracts the API error message from the shared `{ error: string }` contract. */
async function readBackupError(response: Response, fallback: string): Promise<string> {
  try {
    const payload: unknown = await response.json();
    if (isRecord(payload) && typeof payload.error === 'string' && payload.error.trim() !== '') {
      return payload.error.trim().toUpperCase();
    }
  } catch {
    // The response carried no JSON body.
  }
  return `${fallback} (${response.status})`;
}

function nonNegativeCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Validates `{ ok: true, restored: { nodes, edges, groups, sources } }`. */
function parseRestoredCounts(raw: unknown): RestoredCounts | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  const restored = raw.restored;
  if (!isRecord(restored)) return null;
  const nodes = nonNegativeCount(restored.nodes);
  const edges = nonNegativeCount(restored.edges);
  const groups = nonNegativeCount(restored.groups);
  const sources = nonNegativeCount(restored.sources);
  if (nodes === null || edges === null || groups === null || sources === null) return null;
  return { nodes, edges, groups, sources };
}

function restoredStatusMessage(counts: RestoredCounts | null): string {
  if (counts === null) return t.backup.importSuccess;
  return `${t.backup.importSuccess} // ${counts.nodes} N / ${counts.edges} E / ${counts.groups} G / ${counts.sources} S`;
}

function downloadEncryptedBackup(payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'isopulse-backup.enc.json';
  anchor.click();
  URL.revokeObjectURL(url);
}

async function submitBackupExport(): Promise<void> {
  if (backupBusy.value || backupMode.value !== 'export') return;
  const passphrase = backupPassphrase.value;
  if (passphrase.length < 12) {
    backupError.value = t.backup.passphraseTooShort;
    return;
  }
  if (passphrase !== backupConfirmPassphrase.value) {
    backupError.value = t.backup.passphraseMismatch;
    return;
  }
  backupBusy.value = true;
  backupError.value = '';
  try {
    const response = await fetch('/api/backup/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ passphrase }),
    });
    if (!response.ok) throw new Error(await readBackupError(response, t.backup.exportFailed));
    const payload: unknown = await response.json();
    if (backupMode.value !== 'export') return;
    downloadEncryptedBackup(payload);
    statusMessage.value = `${t.backup.exportSuccess} @ ${stamp()}`;
    closeBackup();
  } catch (error) {
    if (backupMode.value !== 'export') return;
    backupError.value = error instanceof Error ? error.message : t.backup.exportFailed;
  } finally {
    if (backupMode.value === 'export') backupBusy.value = false;
  }
}

async function submitBackupImport(): Promise<void> {
  if (backupBusy.value || backupMode.value !== 'import') return;
  const passphrase = backupPassphrase.value;
  const file = backupFile.value;
  if (passphrase.length < 12) {
    backupError.value = t.backup.passphraseTooShort;
    return;
  }
  if (file === null) {
    backupError.value = t.backup.fileRequired;
    return;
  }
  backupBusy.value = true;
  backupError.value = '';
  try {
    let backup: unknown;
    try {
      backup = JSON.parse(await file.text());
    } catch {
      throw new Error(t.backup.invalidJson);
    }
    const response = await fetch('/api/backup/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ passphrase, backup }),
    });
    if (!response.ok) throw new Error(await readBackupError(response, t.backup.importFailed));
    const counts = parseRestoredCounts(await response.json());
    if (backupMode.value !== 'import') return;
    closeBackup();
    await loadState();
    statusMessage.value = restoredStatusMessage(counts);
  } catch (error) {
    if (backupMode.value !== 'import') return;
    backupError.value = error instanceof Error ? error.message : t.backup.importFailed;
  } finally {
    if (backupMode.value === 'import') backupBusy.value = false;
  }
}

function handleBackupSubmit(): void {
  if (backupMode.value === 'export') void submitBackupExport();
  else if (backupMode.value === 'import') void submitBackupImport();
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && backupMode.value !== null) {
    closeBackup();
  }
}

function handleChange(): void {
  isDirty.value = true;
  statusMessage.value = tr('UNSAVED CHANGES', 'CAMBIOS SIN GUARDAR');
}

function selectTab(tab: CmsTab): void {
  if ((tab === 'access' || tab === 'sources') && !authState.value.isAdmin) return;
  activeTab.value = tab;
}

onMounted(() => {
  const params = new URLSearchParams(window.location.search);
  initialNodeId.value = params.get('node');
  const projectId = params.get('project');
  if (projectId !== null && projectId !== '') {
    initialProjectId.value = projectId;
    activeTab.value = 'projects';
  }
  window.addEventListener('keydown', handleGlobalKeydown);
  void loadState();
  void loadAuthState();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>

<template>
  <div class="flex h-full w-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
    <AppNavbar
      active="cms"
      :auth-enabled="authState.authEnabled"
      :user="authState.user"
      :can-edit="authState.canEdit"
      :dataset-mode="authState.datasetMode"
      :show-self-auth="false"
    >
      <template #center>
        <nav class="flex min-w-0 items-center gap-1 overflow-x-auto" :aria-label="t.sectionsAria">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            type="button"
            class="flex h-7 shrink-0 items-center rounded-sm border px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-[120ms] ease-out"
            :class="
              activeTab === tab.id
                ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'border-transparent text-[var(--text-secondary)] hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            "
            @click="selectTab(tab.id)"
          >
            {{ tab.label }}
          </button>
        </nav>
      </template>

      <template #right>
        <input
          ref="fileInputRef"
          type="file"
          accept=".json"
          class="hidden"
          @change="handleFileChange"
        />

        <button
          type="button"
          class="flex h-7 items-center gap-1.5 rounded-sm border px-2.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] transition-colors duration-[120ms] ease-out disabled:cursor-not-allowed disabled:opacity-50"
          :class="
            isDirty
              ? 'border-[var(--accent-signal)] bg-[var(--accent-signal)]/10 text-[var(--text-primary)] hover:bg-[var(--accent-signal)]/15'
              : 'border-[var(--border-strong)] text-[var(--text-primary)] hover:border-[var(--text-secondary)]'
          "
          :disabled="state === null || saving"
          @click="saveState"
        >
          <span
            class="h-1.5 w-1.5 rounded-full transition-colors duration-[120ms] ease-out"
            :style="{ backgroundColor: isDirty ? 'var(--accent-signal)' : 'var(--status-healthy)' }"
            aria-hidden="true"
          />
          {{ saving ? t.saving : t.save }}
        </button>
      </template>

      <template #settings="{ close }">
        <div class="border-t border-[var(--border-subtle)] py-2">
          <div
            class="mb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            {{ t.dataJson }}
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              class="flex h-7 items-center justify-center rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              @click="
                () => {
                  close();
                  triggerImport();
                }
              "
            >
              {{ t.importJson }}
            </button>
            <button
              type="button"
              class="flex h-7 items-center justify-center rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="state === null"
              @click="
                () => {
                  exportJson();
                  close();
                }
              "
            >
              {{ t.exportJson }}
            </button>
          </div>
        </div>

        <div v-if="authState.isAdmin" class="border-t border-[var(--border-subtle)] py-2">
          <div
            class="mb-1.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            {{ t.backup.section }}
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              class="flex h-7 items-center justify-center rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              @click="
                () => {
                  close();
                  openBackup('import');
                }
              "
            >
              {{ t.backup.import }}
            </button>
            <button
              type="button"
              class="flex h-7 items-center justify-center rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="state === null"
              @click="
                () => {
                  close();
                  openBackup('export');
                }
              "
            >
              {{ t.backup.export }}
            </button>
          </div>
        </div>
      </template>
    </AppNavbar>

    <div class="flex-1 min-h-0 overflow-hidden">
      <template v-if="state !== null">
        <TopologyCanvas2D
          v-if="activeTab === 'topology'"
          :state="state"
          :initial-node-id="initialNodeId"
          @change="handleChange"
        />
        <ProjectsManager
          v-else-if="activeTab === 'projects'"
          :state="state"
          :initial-project-id="initialProjectId"
          @change="handleChange"
        />
        <SourcesManager v-else-if="activeTab === 'sources' && authState.isAdmin" />
        <AccessManager
          v-else-if="activeTab === 'access' && authState.isAdmin"
          :auth-enabled="authState.authEnabled"
          :public-read="authState.publicRead"
          :current-user-id="authState.user?.id ?? null"
        />
        <CategoriesManager v-else :state="state" @change="handleChange" />
      </template>

      <AccessManager
        v-else-if="activeTab === 'access' && authState.isAdmin"
        :auth-enabled="authState.authEnabled"
        :public-read="authState.publicRead"
        :current-user-id="authState.user?.id ?? null"
      />

      <SourcesManager v-else-if="activeTab === 'sources' && authState.isAdmin" />

      <div v-else class="flex h-full items-center justify-center p-6">
        <div
          class="w-full max-w-md rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4"
        >
          <p
            class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ loading ? t.cmsState : t.cmsUnavailable }}
          </p>
          <p class="mt-2 font-mono-tech text-[12px] leading-[1.5] text-[var(--text-primary)]">
            {{ statusMessage }}
          </p>
          <div class="mt-3 flex items-center gap-2">
            <button
              type="button"
              class="flex h-7 items-center rounded-sm border border-[var(--border-strong)] px-2.5 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)] transition-colors duration-[120ms] ease-out hover:border-[var(--text-secondary)]"
              @click="loadState"
            >
              {{ t.retryLoad }}
            </button>
            <span
              v-if="loading"
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ t.readingCms }}
            </span>
          </div>
        </div>
      </div>
      <div
        v-if="state !== null"
        class="pointer-events-none fixed bottom-3 left-3 z-20 flex items-center gap-2.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] px-2.5 py-1.5 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]"
      >
        <span class="text-[var(--text-secondary)]">
          {{ nodeCount }} N / {{ state.topology.groups.length }} G /
          {{ state.topology.edges.length }} E
        </span>
        <span class="h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
        <span class="max-w-[240px] truncate uppercase tracking-[0.06em]">
          {{ statusMessage }}
        </span>
      </div>
    </div>

    <div
      v-if="backupMode !== null"
      class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-canvas)]/70 p-4"
      @click.self="closeBackup"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="backup-dialog-title"
        class="w-full max-w-md rounded-sm border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-lg"
      >
        <div
          class="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3"
        >
          <h2
            id="backup-dialog-title"
            class="font-mono-tech text-[11px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
          >
            {{ backupMode === 'export' ? t.backup.exportTitle : t.backup.importTitle }}
          </h2>
          <button type="button" class="backup-btn" @click="closeBackup">
            {{ t.backup.close }}
          </button>
        </div>

        <form class="flex flex-col gap-3 px-4 py-3" @submit.prevent="handleBackupSubmit">
          <p class="font-mono-tech text-[10px] leading-[1.5] text-[var(--text-muted)]">
            {{ t.backup.hint }}
          </p>

          <div v-if="backupMode === 'import'">
            <span class="backup-label">{{ t.backup.chooseFile }}</span>
            <input
              ref="backupFileInputRef"
              type="file"
              accept=".json,application/json"
              class="hidden"
              @change="handleBackupFileChange"
            />
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="backup-btn flex-1 justify-start"
                :disabled="backupBusy"
                @click="triggerBackupFilePick"
              >
                {{ backupFile === null ? t.backup.chooseFile : t.backup.changeFile }}
              </button>
            </div>
            <p
              class="mt-1 truncate font-mono-tech text-[10px] tracking-[0.04em]"
              :class="
                backupFile === null ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
              "
            >
              {{ backupFile?.name ?? t.backup.noFile }}
            </p>
            <p
              class="mt-0.5 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
            >
              {{ t.backup.fileHint }}
            </p>
          </div>

          <div>
            <label class="backup-label" for="backup-passphrase">{{ t.backup.passphrase }}</label>
            <input
              id="backup-passphrase"
              ref="backupPassphraseRef"
              v-model="backupPassphrase"
              type="password"
              class="backup-input"
              autocomplete="new-password"
              spellcheck="false"
              :disabled="backupBusy"
            />
          </div>

          <div v-if="backupMode === 'export'">
            <label class="backup-label" for="backup-confirm">
              {{ t.backup.confirmPassphrase }}
            </label>
            <input
              id="backup-confirm"
              v-model="backupConfirmPassphrase"
              type="password"
              class="backup-input"
              autocomplete="new-password"
              spellcheck="false"
              :disabled="backupBusy"
            />
          </div>

          <p
            v-if="backupError !== ''"
            role="alert"
            class="font-mono-tech text-[10px] leading-[1.5] uppercase tracking-[0.04em] text-[var(--status-down)]"
          >
            {{ backupError }}
          </p>

          <div
            class="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3"
          >
            <button type="button" class="backup-btn" :disabled="backupBusy" @click="closeBackup">
              {{ t.backup.cancel }}
            </button>
            <button
              type="submit"
              class="backup-btn backup-btn-primary"
              :disabled="!backupCanSubmit"
            >
              {{
                backupBusy
                  ? backupMode === 'export'
                    ? t.backup.workingExport
                    : t.backup.workingImport
                  : backupMode === 'export'
                    ? t.backup.exportSubmit
                    : t.backup.importSubmit
              }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </div>
</template>

<style scoped>
.backup-label {
  display: block;
  margin-bottom: 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}

.backup-input {
  display: block;
  width: 100%;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
  padding: 5px 7px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-primary);
  outline: none;
  transition: border-color 120ms ease-out;
}

.backup-input:hover,
.backup-input:focus {
  border-color: var(--border-strong);
}

.backup-input:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.backup-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  padding: 0 9px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.backup-btn:hover:enabled {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.backup-btn:disabled {
  cursor: not-allowed;
  color: var(--text-muted);
  opacity: 0.6;
}

.backup-btn-primary {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.backup-btn-primary:hover:enabled {
  border-color: var(--brand-primary);
  background-color: var(--bg-elevated);
  color: var(--brand-primary);
}
</style>
