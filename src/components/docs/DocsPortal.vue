<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { getClientLocaleFromLocation, localizePath } from '../../core/i18n';
import { docsAppCopy } from '../../core/i18n/app';
import { renderMarkdown } from '../../core/cms/markdown';
import type { CmsCategory, CmsDocPage, CmsProject, CmsState } from '../../core/cms/types';
import type {
  TopologyEdge,
  TopologyGroup,
  TopologyNode,
  TopologySchema,
} from '../../core/telemetry/types';
import AppNavbar from '../AppNavbar.vue';
import MiniTopologyPreview from './MiniTopologyPreview.vue';

type DocSelection =
  | { kind: 'project'; id: string }
  | { kind: 'node'; id: string }
  | { kind: 'page'; id: string }
  | null;

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const SAVE_STATUS_RESET_MS = 2400;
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
const loadError = ref<string | null>(null);
const selection = ref<DocSelection>(null);
const searchQuery = ref('');
const sidebarOpen = ref(false);
const editingPageId = ref<string | null>(null);
const draftMarkdown = ref('');
const draftTitle = ref('');
const draftSummary = ref('');
const saveStatus = ref<SaveStatus>('idle');
const canEdit = ref(true);

const locale = getClientLocaleFromLocation();
const copy = docsAppCopy[locale];

let saveStatusTimer: ReturnType<typeof setTimeout> | null = null;

/* ------------------------------------------------------------------ */
/* CMS payload guards                                                  */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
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
    isStringArray(value.categoryIds) &&
    typeof value.docsMarkdown === 'string'
  );
}

function isCmsDocPage(value: unknown): value is CmsDocPage {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    isStringArray(value.categoryIds) &&
    isStringArray(value.projectIds) &&
    isStringArray(value.nodeIds) &&
    typeof value.docsMarkdown === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

function parseCmsState(raw: unknown): CmsState | null {
  if (!isRecord(raw) || !isRecord(raw.topology)) return null;

  const topology = raw.topology;
  const { nodes, edges, groups } = topology;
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

  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    topology: topology as unknown as TopologySchema,
    categories: Array.isArray(raw.categories) ? raw.categories.filter(isCmsCategory) : [],
    projects: Array.isArray(raw.projects) ? raw.projects.filter(isCmsProject) : [],
    pages: Array.isArray(raw.pages) ? raw.pages.filter(isCmsDocPage) : [],
  };
}

/* ------------------------------------------------------------------ */
/* Derived CMS state                                                   */
/* ------------------------------------------------------------------ */

const projects = computed<CmsProject[]>(() => state.value?.projects ?? []);
const pages = computed<CmsDocPage[]>(() => state.value?.pages ?? []);
const categories = computed<CmsCategory[]>(() => state.value?.categories ?? []);
const nodes = computed<TopologyNode[]>(() => state.value?.topology.nodes ?? []);
const edges = computed<TopologyEdge[]>(() => state.value?.topology.edges ?? []);
const groups = computed<TopologyGroup[]>(() => state.value?.topology.groups ?? []);

const nodeById = computed<Map<string, TopologyNode>>(
  () => new Map(nodes.value.map((node) => [node.id, node])),
);
const groupById = computed<Map<string, TopologyGroup>>(
  () => new Map(groups.value.map((group) => [group.id, group])),
);

const activeProject = computed<CmsProject | null>(() => {
  const current = selection.value;
  if (current === null || current.kind !== 'project') return null;
  return projects.value.find((project) => project.id === current.id) ?? null;
});

const activeNode = computed<TopologyNode | null>(() => {
  const current = selection.value;
  if (current === null || current.kind !== 'node') return null;
  return nodeById.value.get(current.id) ?? null;
});

const activePage = computed<CmsDocPage | null>(() => {
  const current = selection.value;
  if (current === null || current.kind !== 'page') return null;
  return pages.value.find((page) => page.id === current.id) ?? null;
});

const isEditingPage = computed(
  () => activePage.value !== null && editingPageId.value === activePage.value.id,
);

const displayedPageTitle = computed(() => {
  const page = activePage.value;
  if (page === null) return '';
  if (!isEditingPage.value) return page.title;
  return draftTitle.value.trim() || page.title;
});

const displayedPageSummary = computed(() => {
  const page = activePage.value;
  if (page === null) return '';
  return isEditingPage.value ? draftSummary.value : (page.summary ?? '');
});

const saving = computed(() => saveStatus.value === 'saving');

const assignedNodes = computed<TopologyNode[]>(() => {
  const project = activeProject.value;
  if (project === null) return [];
  return nodes.value.filter((node) => node.projectIds?.includes(project.id) ?? false);
});

const nodeProjects = computed<CmsProject[]>(() => {
  const node = activeNode.value;
  if (node === null) return [];
  const assigned = new Set(node.projectIds ?? []);
  return projects.value.filter((project) => assigned.has(project.id));
});

const pageProjects = computed<CmsProject[]>(() => {
  const page = activePage.value;
  if (page === null) return [];
  const linked = new Set(page.projectIds);
  return projects.value.filter((project) => linked.has(project.id));
});

const pageNodes = computed<TopologyNode[]>(() => {
  const page = activePage.value;
  if (page === null) return [];
  const linked = new Set(page.nodeIds);
  return nodes.value.filter((node) => linked.has(node.id));
});

const projectCategories = computed<CmsCategory[]>(() =>
  activeProject.value === null ? [] : categoriesFor(activeProject.value.categoryIds),
);
const nodeCategories = computed<CmsCategory[]>(() =>
  activeNode.value === null ? [] : categoriesFor(activeNode.value.categoryIds),
);
const pageCategories = computed<CmsCategory[]>(() =>
  activePage.value === null ? [] : categoriesFor(activePage.value.categoryIds),
);

const saveStatusView = computed<{ label: string; color: string } | null>(() => {
  switch (saveStatus.value) {
    case 'saving':
      return { label: 'SAVING', color: 'var(--text-secondary)' };
    case 'saved':
      return { label: 'SAVED', color: 'var(--status-healthy)' };
    case 'error':
      return { label: 'SAVE ERROR', color: 'var(--status-down)' };
    default:
      return null;
  }
});

/* ------------------------------------------------------------------ */
/* Mini topology projection                                            */
/* ------------------------------------------------------------------ */

const miniVisibleNodeIds = computed<Set<string> | null>(() => {
  const project = activeProject.value;
  if (project !== null) {
    const ids = new Set<string>();
    for (const node of nodes.value) {
      if (node.projectIds?.includes(project.id) ?? false) ids.add(node.id);
    }
    return ids;
  }

  const node = activeNode.value;
  if (node !== null) {
    const ids = new Set<string>([node.id]);
    for (const edge of edges.value) {
      if (edge.from === node.id) {
        ids.add(edge.to);
      } else if (edge.to === node.id) {
        ids.add(edge.from);
      }
    }
    return ids;
  }

  const page = activePage.value;
  if (page !== null) {
    const linkedProjects = new Set(page.projectIds);
    const linkedNodes = new Set(page.nodeIds);
    const ids = new Set<string>();
    for (const candidate of nodes.value) {
      const inProject = candidate.projectIds?.some((id) => linkedProjects.has(id)) ?? false;
      if (linkedNodes.has(candidate.id) || inProject) ids.add(candidate.id);
    }
    return ids.size > 0 ? ids : null;
  }

  return null;
});

function countLabel(count: number): string {
  return `${count} ${count === 1 ? 'NODE' : 'NODES'}`;
}

const miniCaption = computed<string>(() => {
  const project = activeProject.value;
  if (project !== null) {
    return `ARCHITECTURE // ${project.code || project.id.toUpperCase()} (${countLabel(assignedNodes.value.length)})`;
  }

  const node = activeNode.value;
  if (node !== null) {
    return `NODE // ${node.label} (${countLabel(miniVisibleNodeIds.value?.size ?? 1)})`;
  }

  const page = activePage.value;
  if (page !== null) {
    const count = miniVisibleNodeIds.value?.size ?? nodes.value.length;
    return `RUNBOOK // ${page.title} (${countLabel(count)})`;
  }

  return `ARCHITECTURE // FULL TOPOLOGY (${countLabel(nodes.value.length)})`;
});

const miniFullViewerHref = computed<string>(() => {
  const project = activeProject.value;
  if (project !== null) {
    return localizePath(`/viewer?project=${encodeURIComponent(project.id)}`, locale);
  }

  const node = activeNode.value;
  if (node !== null) return localizePath(`/viewer?node=${encodeURIComponent(node.id)}`, locale);

  const page = activePage.value;
  if (page !== null) {
    const projectId = page.projectIds[0];
    return projectId
      ? localizePath(`/viewer?project=${encodeURIComponent(projectId)}`, locale)
      : localizePath('/viewer', locale);
  }

  return localizePath('/viewer', locale);
});

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase());

function matchesQuery(parts: Array<string | undefined>): boolean {
  const query = normalizedQuery.value;
  if (!query) return true;
  return parts.some((part) => part !== undefined && part.toLowerCase().includes(query));
}

const filteredProjects = computed<CmsProject[]>(() =>
  projects.value.filter((project) =>
    matchesQuery([
      project.name,
      project.code,
      project.id,
      project.description,
      project.docsMarkdown,
    ]),
  ),
);

const filteredPages = computed<CmsDocPage[]>(() =>
  pages.value.filter((page) =>
    matchesQuery([page.title, page.summary, page.id, page.docsMarkdown]),
  ),
);

const filteredNodes = computed<TopologyNode[]>(() =>
  nodes.value.filter((node) =>
    matchesQuery([node.label, node.id, node.type, node.ip, node.hostname, node.docsMarkdown]),
  ),
);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function categoriesFor(ids: string[]): CmsCategory[] {
  const assigned = new Set(ids);
  return categories.value.filter((category) => assigned.has(category.id));
}

function projectNodeCount(projectId: string): number {
  return nodes.value.filter((node) => node.projectIds?.includes(projectId) ?? false).length;
}

function groupLabel(groupId: string): string {
  return groupById.value.get(groupId)?.label ?? groupId;
}

function isActive(kind: 'project' | 'node' | 'page', id: string): boolean {
  const current = selection.value;
  return current !== null && current.kind === kind && current.id === id;
}

function safeLinkHref(url: string): string {
  const trimmed = url.trim();
  return /^(https?:\/\/|mailto:|\/)/i.test(trimmed) ? trimmed : '#';
}

function formatLinkTarget(url: string, maxLength = 56): string {
  let display = url;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    display = `${parsed.hostname}${path}`;
  } catch {
    display = url;
  }
  return display.length > maxLength ? `${display.slice(0, maxLength - 3)}...` : display;
}

function padTwo(part: number): string {
  return String(part).padStart(2, '0');
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
}

/* ------------------------------------------------------------------ */
/* Selection + URL state                                               */
/* ------------------------------------------------------------------ */

function updateUrl(next: NonNullable<DocSelection>): void {
  const params = new URLSearchParams();
  if (next.kind === 'project') params.set('project', next.id);
  else if (next.kind === 'node') params.set('node', next.id);
  else params.set('page', next.id);

  if (typeof window !== 'undefined') {
    window.history.replaceState(null, '', localizePath(`/docs?${params.toString()}`, locale));
  }
}

function selectionExists(next: NonNullable<DocSelection>): boolean {
  if (next.kind === 'project') return projects.value.some((project) => project.id === next.id);
  if (next.kind === 'node') return nodeById.value.has(next.id);
  return pages.value.some((page) => page.id === next.id);
}

function selectItem(next: DocSelection): void {
  if (next !== null && !selectionExists(next)) return;

  selection.value = next;
  editingPageId.value = null;
  draftMarkdown.value = '';
  draftTitle.value = '';
  draftSummary.value = '';
  sidebarOpen.value = false;

  if (next !== null) updateUrl(next);
}

function selectionFromUrl(): DocSelection {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);

  const projectId = params.get('project');
  if (projectId !== null && projects.value.some((project) => project.id === projectId)) {
    return { kind: 'project', id: projectId };
  }

  const nodeId = params.get('node');
  if (nodeId !== null && nodeById.value.has(nodeId)) {
    return { kind: 'node', id: nodeId };
  }

  const pageId = params.get('page');
  if (pageId !== null && pages.value.some((page) => page.id === pageId)) {
    return { kind: 'page', id: pageId };
  }

  return null;
}

function defaultSelection(): DocSelection {
  const project = projects.value[0];
  if (project !== undefined) return { kind: 'project', id: project.id };

  const page = pages.value[0];
  if (page !== undefined) return { kind: 'page', id: page.id };

  return null;
}

function handleOpenProject(id: string): void {
  selectItem({ kind: 'project', id });
}

function handleOpenNode(id: string): void {
  selectItem({ kind: 'node', id });
}

function handleOpenPage(id: string): void {
  selectItem({ kind: 'page', id });
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

function setSaveStatus(status: SaveStatus): void {
  if (saveStatusTimer !== null) {
    clearTimeout(saveStatusTimer);
    saveStatusTimer = null;
  }

  saveStatus.value = status;

  if (status === 'saved' || status === 'error') {
    saveStatusTimer = setTimeout(() => {
      saveStatus.value = 'idle';
      saveStatusTimer = null;
    }, SAVE_STATUS_RESET_MS);
  }
}

async function persistState(): Promise<boolean> {
  if (state.value === null) return false;
  saveStatus.value = 'saving';

  try {
    const response = await fetch('/api/cms', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(state.value),
    });
    if (!response.ok) throw new Error(`PUT /API/CMS FAILED (${response.status})`);

    const parsed = parseCmsState(await response.json());
    if (parsed !== null) state.value = parsed;

    setSaveStatus('saved');
    return true;
  } catch {
    setSaveStatus('error');
    return false;
  }
}

async function loadState(): Promise<void> {
  loading.value = true;
  loadError.value = null;

  try {
    const response = await fetch('/api/cms', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`GET /API/CMS FAILED (${response.status})`);

    const parsed = parseCmsState(await response.json());
    if (parsed === null) throw new Error('MALFORMED CMS PAYLOAD');

    state.value = parsed;
    selectItem(selectionFromUrl() ?? defaultSelection());
  } catch (error) {
    state.value = null;
    selection.value = null;
    loadError.value = error instanceof Error ? error.message.toUpperCase() : 'CMS LOAD FAILED';
  } finally {
    loading.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* Runbook pages                                                       */
/* ------------------------------------------------------------------ */

function uniquePageId(): string {
  const ids = new Set(pages.value.map((page) => page.id));
  let index = 1;
  while (ids.has(`page-${index}`)) index += 1;
  return `page-${index}`;
}

function createPage(): void {
  const current = state.value;
  if (current === null) return;

  const list = current.pages ?? (current.pages = []);
  const id = uniquePageId();
  const project = activeProject.value;

  const page: CmsDocPage = {
    id,
    title: 'NEW RUNBOOK',
    summary: 'Describe the operational flow, checks and escalation path.',
    categoryIds: [],
    projectIds: project !== null ? [project.id] : [],
    nodeIds: [],
    docsMarkdown:
      '# NEW RUNBOOK\n\n## Checks\n- Replace this section with the operational procedure.\n',
    updatedAt: new Date().toISOString(),
  };

  list.push(page);
  selectItem({ kind: 'page', id });
  editingPageId.value = id;
  draftMarkdown.value = page.docsMarkdown;
  draftTitle.value = page.title;
  draftSummary.value = page.summary ?? '';
}

function startEdit(): void {
  const page = activePage.value;
  if (page === null) return;
  editingPageId.value = page.id;
  draftMarkdown.value = page.docsMarkdown;
  draftTitle.value = page.title;
  draftSummary.value = page.summary ?? '';
}

function cancelEdit(): void {
  editingPageId.value = null;
  draftMarkdown.value = '';
  draftTitle.value = '';
  draftSummary.value = '';
}

async function savePage(): Promise<void> {
  const page = activePage.value;
  if (page === null || saving.value) return;

  page.title = draftTitle.value.trim() || 'UNTITLED RUNBOOK';
  const summary = draftSummary.value.trim();
  page.summary = summary.length > 0 ? summary : undefined;
  page.docsMarkdown = draftMarkdown.value;
  page.updatedAt = new Date().toISOString();

  const saved = await persistState();
  if (!saved) return;

  editingPageId.value = null;
  draftMarkdown.value = '';
  draftTitle.value = '';
  draftSummary.value = '';
}

async function deletePage(): Promise<void> {
  const page = activePage.value;
  const current = state.value;
  if (page === null || current === null || saving.value) return;
  if (!window.confirm(`DELETE RUNBOOK "${page.title}"?`)) return;

  const backup = current.pages ?? [];
  current.pages = backup.filter((candidate) => candidate.id !== page.id);

  const saved = await persistState();
  if (!saved) {
    current.pages = backup;
    return;
  }

  editingPageId.value = null;
  draftMarkdown.value = '';
  draftTitle.value = '';
  draftSummary.value = '';

  const nextPage = pages.value[0];
  const nextProject = projects.value[0];
  if (nextPage !== undefined) selectItem({ kind: 'page', id: nextPage.id });
  else if (nextProject !== undefined) selectItem({ kind: 'project', id: nextProject.id });
  else selectItem(null);
}

/* ------------------------------------------------------------------ */
/* Document rendering                                                  */
/* ------------------------------------------------------------------ */

const renderedDocument = computed(() =>
  renderMarkdown(
    activeProject.value?.docsMarkdown ??
      activeNode.value?.docsMarkdown ??
      activePage.value?.docsMarkdown ??
      '',
  ),
);

const renderedDraft = computed(() => renderMarkdown(draftMarkdown.value));

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && sidebarOpen.value) sidebarOpen.value = false;
}

async function loadCanEdit(): Promise<void> {
  try {
    const response = await fetch('/api/auth/me', {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return;

    const payload: unknown = await response.json();
    if (
      payload !== null &&
      typeof payload === 'object' &&
      'canEdit' in payload &&
      typeof payload.canEdit === 'boolean'
    ) {
      canEdit.value = payload.canEdit;
    }
  } catch {
    // Keep the default editable state so local dev without auth never breaks.
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
  void loadCanEdit();
  void loadState();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown);
  if (saveStatusTimer !== null) {
    clearTimeout(saveStatusTimer);
    saveStatusTimer = null;
  }
});
</script>

<template>
  <div
    class="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
  >
    <AppNavbar active="docs" :can-edit="canEdit">
      <template #center>
        <button
          type="button"
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-[var(--border-subtle)] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] lg:hidden"
          :aria-expanded="sidebarOpen"
          :aria-label="copy.navAria"
          @click="sidebarOpen = !sidebarOpen"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M4 7h16" />
            <path d="M4 12h16" />
            <path d="M4 17h16" />
          </svg>
        </button>

        <input
          v-model="searchQuery"
          type="text"
          class="h-7 w-full min-w-0 max-w-[280px] rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[11px] leading-[1.4] text-[var(--text-primary)] outline-none transition-colors duration-[120ms] ease-out placeholder:text-[var(--text-muted)] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)]"
          :placeholder="copy.searchPlaceholder"
          :aria-label="copy.searchAria"
          spellcheck="false"
        />
      </template>

      <template #right>
        <button
          v-if="canEdit && activePage !== null && !isEditingPage"
          type="button"
          class="docs-btn !h-7"
          @click="startEdit"
        >
          {{ copy.edit }}
        </button>
        <button v-if="canEdit" type="button" class="docs-btn !h-7" @click="createPage">
          {{ copy.newRunbook }}
        </button>
      </template>
    </AppNavbar>

    <div class="flex min-h-0 flex-1">
      <div
        v-if="sidebarOpen"
        class="fixed inset-0 z-30 bg-[var(--bg-canvas)]/70 lg:hidden"
        aria-hidden="true"
        @click="sidebarOpen = false"
      />

      <aside
        class="fixed inset-y-0 left-0 z-40 flex w-[270px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] transition-transform duration-[120ms] ease-out lg:static lg:z-auto lg:translate-x-0"
        :class="sidebarOpen ? 'translate-x-0' : '-translate-x-full'"
        :aria-label="copy.navAria"
      >
        <div
          class="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 lg:hidden"
        >
          <span
            class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ copy.navAria }}
          </span>
          <button
            type="button"
            class="flex h-6 w-6 items-center justify-center rounded-sm border border-[var(--border-subtle)] text-[14px] leading-none text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            aria-label="Close documentation navigation"
            @click="sidebarOpen = false"
          >
            &times;
          </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <section class="border-b border-[var(--border-subtle)]">
            <div class="flex items-baseline justify-between gap-2 px-3 pt-2.5 pb-1.5">
              <p class="docs-label">{{ copy.projects }}</p>
              <span class="font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
                {{ filteredProjects.length }}/{{ projects.length }}
              </span>
            </div>

            <button
              v-for="project in filteredProjects"
              :key="project.id"
              type="button"
              class="flex w-full flex-col gap-0.5 border-b border-[var(--border-subtle)] border-l-2 px-3 py-2 text-left transition-colors duration-[120ms] ease-out last:border-b-0 hover:bg-[var(--bg-elevated)]"
              :class="
                isActive('project', project.id)
                  ? 'border-l-[var(--accent-select)] bg-[var(--bg-elevated)]'
                  : 'border-l-transparent'
              "
              :aria-current="isActive('project', project.id) ? 'page' : undefined"
              @click="handleOpenProject(project.id)"
            >
              <span
                class="w-full truncate text-[12px] font-medium leading-[1.4] text-[var(--text-primary)]"
              >
                {{ project.name }}
              </span>
              <span
                class="flex w-full items-center justify-between gap-2 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
              >
                <span class="truncate">{{ project.code || project.id }}</span>
                <span class="shrink-0 tabular-nums">{{ projectNodeCount(project.id) }} NODES</span>
              </span>
            </button>

            <p
              v-if="filteredProjects.length === 0"
              class="px-3 py-3 font-mono-tech text-[10px] uppercase leading-[1.5] tracking-[0.06em] text-[var(--text-muted)]"
            >
              {{ projects.length === 0 ? copy.noProjects : copy.noMatches }}
            </p>
          </section>

          <section class="border-b border-[var(--border-subtle)]">
            <div class="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
              <div class="flex items-baseline gap-2">
                <p class="docs-label">{{ copy.runbooks }}</p>
                <span class="font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
                  {{ filteredPages.length }}/{{ pages.length }}
                </span>
              </div>
            </div>

            <button
              v-for="page in filteredPages"
              :key="page.id"
              type="button"
              class="flex w-full flex-col gap-0.5 border-b border-[var(--border-subtle)] border-l-2 px-3 py-2 text-left transition-colors duration-[120ms] ease-out last:border-b-0 hover:bg-[var(--bg-elevated)]"
              :class="
                isActive('page', page.id)
                  ? 'border-l-[var(--accent-select)] bg-[var(--bg-elevated)]'
                  : 'border-l-transparent'
              "
              :aria-current="isActive('page', page.id) ? 'page' : undefined"
              @click="handleOpenPage(page.id)"
            >
              <span
                class="w-full truncate text-[12px] font-medium leading-[1.4] text-[var(--text-primary)]"
              >
                {{ page.title }}
              </span>
              <span
                class="w-full truncate font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
              >
                {{ page.summary || page.id }}
              </span>
            </button>

            <p
              v-if="filteredPages.length === 0"
              class="px-3 py-3 font-mono-tech text-[10px] uppercase leading-[1.5] tracking-[0.06em] text-[var(--text-muted)]"
            >
              {{ pages.length === 0 ? `${copy.noRunbooks}.` : copy.noMatches }}
            </p>
          </section>

          <section>
            <div class="flex items-baseline justify-between gap-2 px-3 pt-2.5 pb-1.5">
              <p class="docs-label">{{ copy.nodes }}</p>
              <span class="font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
                {{ filteredNodes.length }}/{{ nodes.length }}
              </span>
            </div>

            <button
              v-for="node in filteredNodes"
              :key="node.id"
              type="button"
              class="flex w-full flex-col gap-0.5 border-b border-[var(--border-subtle)] border-l-2 px-3 py-2 text-left transition-colors duration-[120ms] ease-out last:border-b-0 hover:bg-[var(--bg-elevated)]"
              :class="
                isActive('node', node.id)
                  ? 'border-l-[var(--accent-select)] bg-[var(--bg-elevated)]'
                  : 'border-l-transparent'
              "
              :aria-current="isActive('node', node.id) ? 'page' : undefined"
              @click="handleOpenNode(node.id)"
            >
              <span class="flex w-full items-center justify-between gap-2">
                <span
                  class="min-w-0 truncate font-mono-tech text-[11px] leading-[1.4] text-[var(--text-primary)]"
                >
                  {{ node.label }}
                </span>
                <span
                  class="shrink-0 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  {{ node.type }}
                </span>
              </span>
              <span
                class="w-full truncate font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]"
              >
                {{ node.ip ?? node.id }}
              </span>
            </button>

            <p
              v-if="filteredNodes.length === 0"
              class="px-3 py-3 font-mono-tech text-[10px] uppercase leading-[1.5] tracking-[0.06em] text-[var(--text-muted)]"
            >
              {{ nodes.length === 0 ? copy.noNodes : copy.noMatches }}
            </p>
          </section>
        </div>

        <footer
          class="shrink-0 border-t border-[var(--border-subtle)] px-3 py-2 font-mono-tech text-[9px] uppercase tracking-[0.06em] tabular-nums text-[var(--text-muted)]"
        >
          {{ nodes.length }} N / {{ state?.topology.groups.length ?? 0 }} G / {{ edges.length }} E
        </footer>
      </aside>

      <main class="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div v-if="loading" class="flex h-full items-center justify-center p-6">
          <div
            class="w-full max-w-sm rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4"
          >
            <p class="docs-label">{{ copy.loadingTitle }}</p>
            <p class="mt-2 font-mono-tech text-[11px] leading-[1.5] text-[var(--text-secondary)]">
              {{ copy.loadingBody }}
            </p>
          </div>
        </div>

        <div v-else-if="state === null" class="flex h-full items-center justify-center p-6">
          <div
            class="w-full max-w-md rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4"
          >
            <p class="docs-label">CMS UNAVAILABLE</p>
            <p class="mt-2 font-mono-tech text-[11px] leading-[1.5] text-[var(--status-down)]">
              {{ loadError ?? 'CMS LOAD FAILED' }}
            </p>
            <button type="button" class="docs-btn mt-3" @click="loadState">RETRY LOAD</button>
          </div>
        </div>

        <div v-else-if="selection === null" class="flex h-full items-center justify-center p-6">
          <div
            class="w-full max-w-md rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4"
          >
            <p class="docs-label">{{ copy.emptyTitle }}</p>
            <p class="mt-2 text-[12px] leading-[1.55] text-[var(--text-secondary)]">
              This CMS state has no projects or runbook pages yet. Create documentation in the CMS
              editor, then return to this portal.
            </p>
            <a :href="localizePath('/cms', locale)" class="docs-btn is-primary mt-3">{{
              copy.openCms
            }}</a>
          </div>
        </div>

        <div v-else class="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
          <MiniTopologyPreview
            :topology="state.topology"
            :visible-node-ids="miniVisibleNodeIds"
            :highlight-node-id="activeNode !== null ? activeNode.id : null"
            :full-viewer-href="miniFullViewerHref"
            :caption="miniCaption"
            @select-node="handleOpenNode"
          />

          <template v-if="activeProject !== null">
            <section class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
              <div
                class="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3"
              >
                <div class="min-w-0">
                  <p class="docs-label">PROJECT // {{ activeProject.id }}</p>
                  <h1
                    class="mt-1 text-[20px] font-medium leading-[1.25] text-[var(--text-primary)]"
                  >
                    {{ activeProject.name }}
                  </h1>
                  <div
                    class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]"
                  >
                    <span
                      class="rounded-[2px] border border-[var(--border-subtle)] px-1 py-px uppercase tracking-[0.06em] text-[var(--text-secondary)]"
                    >
                      {{ activeProject.code || '--' }}
                    </span>
                    <span aria-hidden="true">//</span>
                    <span>{{ assignedNodes.length }} {{ copy.assignedNodes }}</span>
                    <span aria-hidden="true">//</span>
                    <span>UPDATED {{ formatUpdatedAt(state.updatedAt) }}</span>
                  </div>
                </div>

                <div class="flex flex-wrap items-center gap-1.5">
                  <a
                    v-if="activeProject.repoUrl"
                    :href="safeLinkHref(activeProject.repoUrl)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="docs-btn"
                  >
                    REPOSITORY <span aria-hidden="true">-&gt;</span>
                  </a>
                  <a
                    v-if="canEdit"
                    :href="
                      localizePath(`/cms?project=${encodeURIComponent(activeProject.id)}`, locale)
                    "
                    class="docs-btn is-primary"
                  >
                    {{ copy.editInCms }}
                  </a>
                </div>
              </div>

              <div
                v-if="activeProject.description"
                class="border-b border-[var(--border-subtle)] px-4 py-3"
              >
                <p class="docs-label">SCOPE</p>
                <p class="mt-1 max-w-3xl text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                  {{ activeProject.description }}
                </p>
              </div>

              <div
                class="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <span class="docs-label mr-1">CATEGORIES</span>
                <span
                  v-for="category in projectCategories"
                  :key="category.id"
                  class="docs-chip"
                  :title="category.description ?? category.name"
                >
                  <span
                    class="h-1.5 w-1.5 shrink-0 rounded-full"
                    :style="{ backgroundColor: category.color }"
                    aria-hidden="true"
                  />
                  {{ category.name }}
                </span>
                <span
                  v-if="projectCategories.length === 0"
                  class="font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  NONE
                </span>
              </div>

              <div
                v-if="(activeProject.links?.length ?? 0) > 0"
                class="border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <p class="docs-label">{{ copy.links }}</p>
                <div class="mt-1.5 flex flex-col gap-1">
                  <a
                    v-for="link in activeProject.links"
                    :key="`${link.label}:${link.url}`"
                    :href="safeLinkHref(link.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="docs-link"
                  >
                    <span class="shrink-0 uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                      {{ link.label || 'LINK' }}
                    </span>
                    <span class="shrink-0 text-[var(--text-muted)]" aria-hidden="true">-&gt;</span>
                    <span class="truncate text-[var(--text-muted)]">
                      {{ formatLinkTarget(link.url) }}
                    </span>
                  </a>
                </div>
              </div>

              <div class="px-4 py-3">
                <div class="flex items-baseline justify-between gap-2">
                  <p class="docs-label">{{ copy.assignedNodes }}</p>
                  <span class="font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
                    {{ assignedNodes.length }} / {{ nodes.length }}
                  </span>
                </div>

                <div
                  v-if="assignedNodes.length > 0"
                  class="mt-1.5 grid grid-cols-1 gap-px overflow-hidden rounded-sm border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2"
                >
                  <button
                    v-for="node in assignedNodes"
                    :key="node.id"
                    type="button"
                    class="group flex min-w-0 items-center justify-between gap-3 bg-[var(--bg-panel)] px-2.5 py-2 text-left transition-colors duration-[120ms] ease-out hover:bg-[var(--bg-elevated)]"
                    @click="handleOpenNode(node.id)"
                  >
                    <span class="min-w-0">
                      <span
                        class="block truncate font-mono-tech text-[11px] leading-[1.4] text-[var(--text-primary)]"
                      >
                        {{ node.label }}
                      </span>
                      <span
                        class="mt-0.5 block truncate font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                      >
                        {{ node.type }} // {{ groupLabel(node.groupId) }}
                      </span>
                    </span>
                    <span
                      class="flex shrink-0 items-center gap-1.5 font-mono-tech text-[10px] tabular-nums text-[var(--text-secondary)]"
                    >
                      {{ node.ip ?? '--' }}
                      <span
                        class="text-[var(--text-muted)] transition-colors duration-[120ms] ease-out group-hover:text-[var(--accent-select)]"
                        aria-hidden="true"
                      >
                        -&gt;
                      </span>
                    </span>
                  </button>
                </div>

                <p
                  v-else
                  class="mt-1.5 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  NO NODES ASSIGNED TO THIS PROJECT
                </p>
              </div>
            </section>

            <article class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
              <header
                class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2"
              >
                <p class="docs-label">DOCUMENTATION</p>
                <span
                  class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
                >
                  MARKDOWN
                </span>
              </header>
              <div class="px-4 py-3" v-html="renderedDocument" />
            </article>
          </template>

          <template v-else-if="activeNode !== null">
            <section class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
              <div
                class="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3"
              >
                <div class="min-w-0">
                  <p class="docs-label">NODE // {{ activeNode.id }}</p>
                  <h1
                    class="mt-1 text-[20px] font-medium leading-[1.25] text-[var(--text-primary)]"
                  >
                    {{ activeNode.label }}
                  </h1>
                  <div
                    class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]"
                  >
                    <span
                      class="rounded-[2px] border border-[var(--border-subtle)] px-1 py-px uppercase tracking-[0.06em] text-[var(--text-secondary)]"
                    >
                      {{ activeNode.type }}
                    </span>
                    <span aria-hidden="true">//</span>
                    <span>{{ groupLabel(activeNode.groupId) }}</span>
                    <span aria-hidden="true">//</span>
                    <span>{{ nodeProjects.length }} {{ copy.projects }}</span>
                  </div>
                </div>

                <div class="flex flex-wrap items-center gap-1.5">
                  <a
                    v-if="canEdit"
                    :href="localizePath(`/cms?node=${encodeURIComponent(activeNode.id)}`, locale)"
                    class="docs-btn is-primary"
                  >
                    {{ copy.editInCms }}
                  </a>
                </div>
              </div>

              <div
                class="grid grid-cols-2 gap-x-4 gap-y-2 border-b border-[var(--border-subtle)] px-4 py-3 sm:grid-cols-4"
              >
                <div class="min-w-0">
                  <p class="docs-label">TYPE</p>
                  <p
                    class="mt-0.5 truncate font-mono-tech text-[11px] uppercase tabular-nums text-[var(--text-secondary)]"
                  >
                    {{ activeNode.type }}
                  </p>
                </div>
                <div class="min-w-0">
                  <p class="docs-label">GROUP</p>
                  <p
                    class="mt-0.5 truncate font-mono-tech text-[11px] tabular-nums text-[var(--text-secondary)]"
                  >
                    {{ groupLabel(activeNode.groupId) }}
                  </p>
                </div>
                <div class="min-w-0">
                  <p class="docs-label">IP</p>
                  <p
                    class="mt-0.5 truncate font-mono-tech text-[11px] tabular-nums text-[var(--text-secondary)]"
                  >
                    {{ activeNode.ip ?? '--' }}
                  </p>
                </div>
                <div class="min-w-0">
                  <p class="docs-label">HOSTNAME</p>
                  <p
                    class="mt-0.5 truncate font-mono-tech text-[11px] tabular-nums text-[var(--text-secondary)]"
                  >
                    {{ activeNode.hostname ?? '--' }}
                  </p>
                </div>
              </div>

              <div
                class="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <span class="docs-label mr-1">CATEGORIES</span>
                <span
                  v-for="category in nodeCategories"
                  :key="category.id"
                  class="docs-chip"
                  :title="category.description ?? category.name"
                >
                  <span
                    class="h-1.5 w-1.5 shrink-0 rounded-full"
                    :style="{ backgroundColor: category.color }"
                    aria-hidden="true"
                  />
                  {{ category.name }}
                </span>
                <span
                  v-if="nodeCategories.length === 0"
                  class="font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  NONE
                </span>
              </div>

              <div
                class="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <span class="docs-label mr-1">{{ copy.linkedProjects }}</span>
                <button
                  v-for="project in nodeProjects"
                  :key="project.id"
                  type="button"
                  class="docs-chip docs-chip-button"
                  @click="handleOpenProject(project.id)"
                >
                  {{ project.code || project.name }}
                  <span class="text-[var(--text-muted)]" aria-hidden="true">-&gt;</span>
                </button>
                <span
                  v-if="nodeProjects.length === 0"
                  class="font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  NONE
                </span>
              </div>

              <div
                v-if="(activeNode.links?.length ?? 0) > 0"
                class="border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <p class="docs-label">{{ copy.links }}</p>
                <div class="mt-1.5 flex flex-col gap-1">
                  <a
                    v-for="link in activeNode.links"
                    :key="`${link.label}:${link.url}`"
                    :href="safeLinkHref(link.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="docs-link"
                  >
                    <span class="shrink-0 uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                      {{ link.label || 'LINK' }}
                    </span>
                    <span class="shrink-0 text-[var(--text-muted)]" aria-hidden="true">-&gt;</span>
                    <span class="truncate text-[var(--text-muted)]">
                      {{ formatLinkTarget(link.url) }}
                    </span>
                  </a>
                </div>
              </div>
            </section>

            <article class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
              <header
                class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2"
              >
                <p class="docs-label">DOCUMENTATION</p>
                <span
                  class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
                >
                  MARKDOWN
                </span>
              </header>
              <div class="px-4 py-3" v-html="renderedDocument" />
            </article>
          </template>

          <template v-else-if="activePage !== null">
            <section class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
              <div
                class="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3"
              >
                <div class="min-w-0">
                  <p class="docs-label">RUNBOOK // {{ activePage.id }}</p>
                  <h1
                    class="mt-1 text-[20px] font-medium leading-[1.25] text-[var(--text-primary)]"
                  >
                    {{ displayedPageTitle }}
                  </h1>
                  <p
                    v-if="displayedPageSummary"
                    class="mt-1 max-w-3xl text-[12px] leading-[1.55] text-[var(--text-secondary)]"
                  >
                    {{ displayedPageSummary }}
                  </p>
                  <div
                    class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]"
                  >
                    <span>UPDATED {{ formatUpdatedAt(activePage.updatedAt) }}</span>
                    <span aria-hidden="true">//</span>
                    <span>{{ pageNodes.length }} NODES</span>
                    <span aria-hidden="true">//</span>
                    <span>{{ pageProjects.length }} {{ copy.projects }}</span>
                  </div>
                </div>

                <div class="flex flex-wrap items-center gap-1.5">
                  <span
                    v-if="saveStatusView !== null"
                    class="flex items-center gap-1.5 px-1 font-mono-tech text-[9px] uppercase tracking-[0.08em] tabular-nums"
                    :style="{ color: saveStatusView.color }"
                  >
                    <span
                      class="h-1.5 w-1.5 rounded-full"
                      :style="{ backgroundColor: saveStatusView.color }"
                      aria-hidden="true"
                    />
                    {{ saveStatusView.label }}
                  </span>

                  <button
                    v-if="canEdit && !isEditingPage"
                    type="button"
                    class="docs-btn is-primary"
                    @click="startEdit"
                  >
                    {{ copy.edit }}
                  </button>
                  <button
                    v-else-if="canEdit"
                    type="button"
                    class="docs-btn is-primary"
                    :disabled="saving"
                    @click="savePage"
                  >
                    {{ saving ? copy.saving : copy.save }}
                  </button>
                  <button
                    v-if="canEdit && isEditingPage"
                    type="button"
                    class="docs-btn"
                    :disabled="saving"
                    @click="cancelEdit"
                  >
                    {{ copy.cancel }}
                  </button>
                  <button
                    v-if="canEdit"
                    type="button"
                    class="docs-btn is-danger"
                    :disabled="saving"
                    @click="deletePage"
                  >
                    {{ copy.delete }}
                  </button>
                </div>
              </div>

              <div
                class="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <span class="docs-label mr-1">{{ copy.projects }}</span>
                <button
                  v-for="project in pageProjects"
                  :key="project.id"
                  type="button"
                  class="docs-chip docs-chip-button"
                  @click="handleOpenProject(project.id)"
                >
                  {{ project.code || project.name }}
                  <span class="text-[var(--text-muted)]" aria-hidden="true">-&gt;</span>
                </button>
                <span
                  v-if="pageProjects.length === 0"
                  class="font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  NONE
                </span>

                <span class="mx-1 h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />

                <span class="docs-label mr-1">{{ copy.nodes }}</span>
                <button
                  v-for="node in pageNodes"
                  :key="node.id"
                  type="button"
                  class="docs-chip docs-chip-button"
                  @click="handleOpenNode(node.id)"
                >
                  {{ node.label }}
                  <span class="text-[var(--text-muted)]" aria-hidden="true">-&gt;</span>
                </button>
                <span
                  v-if="pageNodes.length === 0"
                  class="font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  NONE
                </span>
              </div>

              <div
                v-if="pageCategories.length > 0"
                class="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-2.5"
              >
                <span class="docs-label mr-1">CATEGORIES</span>
                <span
                  v-for="category in pageCategories"
                  :key="category.id"
                  class="docs-chip"
                  :title="category.description ?? category.name"
                >
                  <span
                    class="h-1.5 w-1.5 shrink-0 rounded-full"
                    :style="{ backgroundColor: category.color }"
                    aria-hidden="true"
                  />
                  {{ category.name }}
                </span>
              </div>
            </section>

            <template v-if="isEditingPage">
              <section class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                <header
                  class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2"
                >
                  <p class="docs-label">PAGE METADATA</p>
                  <span
                    class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
                  >
                    EDITABLE
                  </span>
                </header>
                <div class="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2">
                  <label class="block min-w-0">
                    <span class="docs-label">TITLE</span>
                    <input
                      v-model="draftTitle"
                      type="text"
                      class="mt-1 block h-8 w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[11px] leading-[1.4] text-[var(--text-primary)] outline-none transition-colors duration-[120ms] ease-out placeholder:text-[var(--text-muted)] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)]"
                      placeholder="RUNBOOK TITLE"
                      spellcheck="false"
                    />
                  </label>
                  <label class="block min-w-0">
                    <span class="docs-label">SUMMARY</span>
                    <input
                      v-model="draftSummary"
                      type="text"
                      class="mt-1 block h-8 w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[11px] leading-[1.4] text-[var(--text-primary)] outline-none transition-colors duration-[120ms] ease-out placeholder:text-[var(--text-muted)] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)]"
                      placeholder="SHORT OPERATIONAL SUMMARY"
                      spellcheck="false"
                    />
                  </label>
                </div>
              </section>

              <div class="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
                <section
                  class="min-w-0 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                >
                  <header
                    class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2"
                  >
                    <p class="docs-label">MARKDOWN SOURCE</p>
                    <span
                      class="font-mono-tech text-[9px] uppercase tracking-[0.08em] tabular-nums text-[var(--text-muted)]"
                    >
                      {{ draftMarkdown.length }} CHARS
                    </span>
                  </header>
                  <textarea
                    v-model="draftMarkdown"
                    class="block h-[320px] w-full resize-y bg-[var(--bg-canvas)] p-3 font-mono-tech text-[11px] leading-[1.55] text-[var(--text-primary)] outline-none"
                    :placeholder="copy.markdownPlaceholder"
                    aria-label="Runbook Markdown source"
                    spellcheck="false"
                  />
                </section>

                <section
                  class="min-w-0 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                >
                  <header
                    class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2"
                  >
                    <p class="docs-label">LIVE PREVIEW</p>
                    <span
                      class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
                    >
                      RENDERED
                    </span>
                  </header>
                  <div class="px-3 py-2.5" v-html="renderedDraft" />
                </section>
              </div>
            </template>

            <article
              v-else
              class="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
            >
              <header
                class="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2"
              >
                <p class="docs-label">DOCUMENTATION</p>
                <span
                  class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
                >
                  MARKDOWN
                </span>
              </header>
              <div class="px-4 py-3" v-html="renderedDocument" />
            </article>
          </template>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.docs-label {
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}

.docs-header-link {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border-subtle);
  border-radius: 2px;
  padding: 0 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 9px;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  white-space: nowrap;
  color: var(--text-secondary);
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out;
}

.docs-header-link:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.docs-chip {
  display: inline-flex;
  max-width: 100%;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border-subtle);
  border-radius: 2px;
  background-color: var(--bg-elevated);
  padding: 1px 5px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  color: var(--text-secondary);
}

.docs-chip-button {
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out;
}

.docs-chip-button:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.docs-btn {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border-subtle);
  border-radius: 2px;
  background-color: transparent;
  padding: 0 8px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  white-space: nowrap;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.docs-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.docs-btn.is-primary {
  border-color: var(--border-strong);
  background-color: var(--bg-elevated);
  color: var(--text-primary);
}

.docs-btn.is-primary:hover {
  border-color: var(--accent-select);
}

.docs-btn.is-danger {
  border-color: var(--status-down);
  color: var(--status-down);
}

.docs-btn.is-danger:hover {
  background-color: color-mix(in srgb, var(--status-down) 10%, transparent);
  color: var(--status-down);
}

.docs-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.docs-link {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  color: var(--text-muted);
  transition: color 120ms ease-out;
}

.docs-link:hover {
  color: var(--text-secondary);
}

@media (min-width: 640px) {
  .docs-header-link {
    padding: 0 8px;
    font-size: 10px;
  }
}
</style>
