<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { renderMarkdown } from '../../core/cms/markdown';
import type { CategoryDimension, CmsCategory, CmsProject, CmsState } from '../../core/cms/types';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { cmsAppCopy } from '../../core/i18n/app';
import type { ExternalLink, TopologyNode } from '../../core/telemetry/types';

const props = withDefaults(
  defineProps<{
    state: CmsState;
    initialProjectId?: string | null;
  }>(),
  {
    initialProjectId: null,
  },
);

const emit = defineEmits<{
  change: [];
}>();

const locale = getClientLocaleFromLocation();
const t = cmsAppCopy[locale];

function tr(en: string, es: string): string {
  return locale === 'es' ? es : en;
}

const selectedId = ref<string | null>(null);
const docsMode = ref<'edit' | 'preview'>('edit');
let appliedInitialProject = false;

const selectedProject = computed<CmsProject | null>(
  () => props.state.projects.find((project) => project.id === selectedId.value) ?? null,
);

const assignedNodeCount = computed<number>(() => {
  const project = selectedProject.value;
  if (project === null) return 0;
  return props.state.topology.nodes.filter((node) => isAssigned(node, project.id)).length;
});

const categoryGroups = computed<
  Array<{ dimension: CategoryDimension; label: string; items: CmsCategory[] }>
>(() => [
  {
    dimension: 'environment',
    label: t.categories.dimensions.environment.title,
    items: props.state.categories.filter((c) => c.dimension === 'environment'),
  },
  {
    dimension: 'provider',
    label: t.categories.dimensions.provider.title,
    items: props.state.categories.filter((c) => c.dimension === 'provider'),
  },
  {
    dimension: 'service',
    label: t.categories.dimensions.service.title,
    items: props.state.categories.filter((c) => c.dimension === 'service'),
  },
  {
    dimension: 'general',
    label: t.categories.dimensions.general.title,
    items: props.state.categories.filter((c) => c.dimension === 'general'),
  },
]);

watch(
  () => props.state.projects.map((project) => project.id).join('|'),
  () => {
    if (!appliedInitialProject) {
      appliedInitialProject = true;
      const preferred = props.initialProjectId;
      if (
        preferred !== null &&
        preferred !== '' &&
        props.state.projects.some((project) => project.id === preferred)
      ) {
        selectedId.value = preferred;
        return;
      }
    }
    if (selectedProject.value === null) {
      selectedId.value = props.state.projects[0]?.id ?? null;
    }
  },
  { immediate: true },
);

watch(selectedId, () => {
  docsMode.value = 'edit';
});

function emitChange(): void {
  emit('change');
}

function uniqueProjectId(): string {
  const existing = new Set(props.state.projects.map((project) => project.id));
  let index = 1;
  while (existing.has(`proj-${index}`)) index += 1;
  return `proj-${index}`;
}

function addProject(): void {
  const id = uniqueProjectId();
  const suffix = id.split('-')[1] ?? String(props.state.projects.length + 1);
  props.state.projects.push({
    id,
    name: tr('NEW PROJECT', 'NUEVO PROYECTO'),
    code: `PRJ-${suffix.padStart(3, '0')}`,
    repoUrl: '',
    description: '',
    categoryIds: [],
    docsMarkdown: tr(
      `# NEW PROJECT\n\nDocument the project scope, endpoints and runbook here.\n`,
      `# NUEVO PROYECTO\n\nDocumenta el alcance, los endpoints y el runbook del proyecto aquí.\n`,
    ),
  });
  selectedId.value = id;
  emit('change');
}

function deleteProject(project: CmsProject): void {
  props.state.projects = props.state.projects.filter((candidate) => candidate.id !== project.id);
  for (const node of props.state.topology.nodes) {
    if (node.projectIds?.includes(project.id)) {
      node.projectIds = node.projectIds.filter((id) => id !== project.id);
    }
  }
  selectedId.value = props.state.projects[0]?.id ?? null;
  emit('change');
}

function hasCategory(project: CmsProject, categoryId: string): boolean {
  return project.categoryIds.includes(categoryId);
}

function toggleCategory(project: CmsProject, categoryId: string): void {
  const index = project.categoryIds.indexOf(categoryId);
  if (index >= 0) project.categoryIds.splice(index, 1);
  else project.categoryIds.push(categoryId);
  emit('change');
}

function isAssigned(node: TopologyNode, projectId: string): boolean {
  return node.projectIds?.includes(projectId) ?? false;
}

function toggleAssignment(node: TopologyNode, projectId: string): void {
  const list = node.projectIds ?? (node.projectIds = []);
  const index = list.indexOf(projectId);
  if (index >= 0) list.splice(index, 1);
  else list.push(projectId);
  emit('change');
}

function projectLinks(project: CmsProject): ExternalLink[] {
  if (project.links === undefined) project.links = [];
  return project.links;
}

function addProjectLink(project: CmsProject): void {
  projectLinks(project).push({ label: '', url: '' });
  emit('change');
}

function removeProjectLink(project: CmsProject, index: number): void {
  const links = projectLinks(project);
  links.splice(index, 1);
  if (links.length === 0) project.links = undefined;
  emit('change');
}

function linkHref(url: string): string {
  const value = url.trim();
  if (/^(https?:\/\/|mailto:|\/)/i.test(value)) return value;
  return '#';
}

function isLinkOpenable(url: string): boolean {
  return linkHref(url) !== '#';
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col overflow-hidden md:flex-row">
    <aside
      class="flex max-h-[40dvh] w-full shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] md:max-h-none md:w-[280px] md:border-b-0 md:border-r"
      :aria-label="tr('Project list', 'Lista de proyectos')"
    >
      <div class="shrink-0 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div class="flex items-center justify-between gap-2">
          <div>
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
            >
              {{ t.projects.title }}
            </p>
            <p class="mt-0.5 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{ state.projects.length }} {{ tr('DEFINED', 'DEFINIDOS') }}
            </p>
          </div>
          <button type="button" class="cms-btn" @click="addProject">
            {{ t.projects.newProject }}
          </button>
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <button
          v-for="project in state.projects"
          :key="project.id"
          type="button"
          class="flex w-full flex-col gap-0.5 border-b border-[var(--border-subtle)] px-3 py-2 text-left transition-colors duration-[120ms] ease-out hover:bg-[var(--bg-elevated)]"
          :class="
            selectedId === project.id
              ? 'border-l-2 border-l-[var(--accent-select)] bg-[var(--bg-elevated)]'
              : 'border-l-2 border-l-transparent'
          "
          @click="selectedId = project.id"
        >
          <span
            class="w-full truncate text-[12px] font-medium leading-[1.4] text-[var(--text-primary)]"
            >{{ project.name }}</span
          >
          <span
            class="flex w-full items-center justify-between gap-2 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
          >
            <span class="truncate">{{ project.code || project.id }}</span>
            <span class="shrink-0 tabular-nums">{{ project.categoryIds.length }} CAT</span>
          </span>
        </button>

        <p
          v-if="state.projects.length === 0"
          class="px-3 py-4 font-mono-tech text-[10px] leading-[1.5] text-[var(--text-muted)]"
        >
          {{ t.projects.empty }}
        </p>
      </div>
    </aside>

    <section
      class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
      :aria-label="tr('Project editor', 'Editor de proyectos')"
    >
      <template v-if="selectedProject !== null">
        <div class="mx-auto max-w-3xl">
          <div
            class="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3"
          >
            <div class="min-w-0">
              <p
                class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
              >
                {{ tr('Project Detail', 'Detalle del proyecto') }}
              </p>
              <h2
                class="mt-1 truncate text-[15px] font-medium leading-[1.3] text-[var(--text-primary)]"
              >
                {{ selectedProject.name }}
              </h2>
              <p class="mt-0.5 truncate font-mono-tech text-[10px] text-[var(--text-muted)]">
                {{ selectedProject.id }} // {{ selectedProject.categoryIds.length }}
                {{ tr('CATEGORIES', 'CATEGORÍAS') }}
              </p>
            </div>
            <button type="button" class="cms-btn is-danger" @click="deleteProject(selectedProject)">
              {{ t.projects.delete }}
            </button>
          </div>

          <section
            class="grid grid-cols-1 gap-3 border-b border-[var(--border-subtle)] py-4 sm:grid-cols-2"
          >
            <div>
              <label class="cms-label" :for="`proj-name-${selectedProject.id}`">{{
                t.projects.name
              }}</label>
              <input
                :id="`proj-name-${selectedProject.id}`"
                v-model="selectedProject.name"
                type="text"
                class="cms-input"
                @input="emitChange"
              />
            </div>
            <div>
              <label class="cms-label" :for="`proj-code-${selectedProject.id}`">{{
                t.projects.code
              }}</label>
              <input
                :id="`proj-code-${selectedProject.id}`"
                v-model="selectedProject.code"
                type="text"
                class="cms-input"
                placeholder="PRJ-001"
                @input="emitChange"
              />
            </div>
            <div class="sm:col-span-2">
              <label class="cms-label" :for="`proj-repo-${selectedProject.id}`">{{
                t.projects.repoUrl
              }}</label>
              <input
                :id="`proj-repo-${selectedProject.id}`"
                v-model="selectedProject.repoUrl"
                type="url"
                class="cms-input"
                placeholder="https://github.com/org/repo"
                @input="emitChange"
              />
            </div>

            <div class="sm:col-span-2">
              <div class="flex items-center justify-between gap-2">
                <p class="cms-label mb-0">{{ t.projects.links }}</p>
                <button type="button" class="cms-btn" @click="addProjectLink(selectedProject)">
                  {{ t.canvas.addLink }}
                </button>
              </div>
              <div
                v-if="(selectedProject.links?.length ?? 0) > 0"
                class="mt-1.5 border border-[var(--border-subtle)]"
              >
                <div
                  v-for="(link, index) in selectedProject.links"
                  :key="index"
                  class="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-1.5 py-1.5 last:border-b-0 sm:flex-nowrap"
                >
                  <div class="w-full shrink-0 sm:w-[130px]">
                    <input
                      v-model="link.label"
                      type="text"
                      class="cms-input"
                      placeholder="LABEL"
                      :aria-label="
                        tr(`Link ${index + 1} label`, `Etiqueta del enlace ${index + 1}`)
                      "
                      @input="emitChange"
                    />
                  </div>
                  <div class="min-w-0 flex-1">
                    <input
                      v-model="link.url"
                      type="text"
                      class="cms-input tabular-nums"
                      placeholder="https://..."
                      :aria-label="tr(`Link ${index + 1} URL`, `URL del enlace ${index + 1}`)"
                      @input="emitChange"
                    />
                  </div>
                  <a
                    :href="linkHref(link.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="cms-btn shrink-0"
                    :class="{ 'pointer-events-none opacity-40': !isLinkOpenable(link.url) }"
                    :aria-disabled="!isLinkOpenable(link.url)"
                  >
                    {{ tr('OPEN', 'ABRIR') }}
                  </a>
                  <button
                    type="button"
                    class="cms-remove"
                    :aria-label="tr(`Remove link ${index + 1}`, `Eliminar enlace ${index + 1}`)"
                    @click="removeProjectLink(selectedProject, index)"
                  >
                    &times;
                  </button>
                </div>
              </div>
              <p
                v-else
                class="mt-1.5 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
              >
                {{ tr('NO OTHER LINKS', 'SIN OTROS ENLACES') }}
              </p>
            </div>

            <div class="sm:col-span-2">
              <label class="cms-label" :for="`proj-desc-${selectedProject.id}`">{{
                t.projects.description
              }}</label>
              <textarea
                :id="`proj-desc-${selectedProject.id}`"
                v-model="selectedProject.description"
                class="cms-input min-h-[70px] resize-y"
                placeholder="Scope, owners and operational notes."
                @input="emitChange"
              />
            </div>
          </section>

          <section class="border-b border-[var(--border-subtle)] py-4">
            <p class="cms-label mb-0">{{ t.projects.categories }}</p>
            <div v-for="group in categoryGroups" :key="group.dimension" class="mt-2 first:mt-1.5">
              <p
                class="font-mono-tech text-[9px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
              >
                {{ group.label }}
              </p>
              <div v-if="group.items.length > 0" class="mt-1 flex flex-wrap gap-1">
                <button
                  v-for="category in group.items"
                  :key="category.id"
                  type="button"
                  class="cms-chip"
                  :class="{ 'is-active': hasCategory(selectedProject, category.id) }"
                  @click="toggleCategory(selectedProject, category.id)"
                >
                  <span
                    class="h-1.5 w-1.5 rounded-full"
                    :style="{ backgroundColor: category.color }"
                  />
                  {{ category.name }}
                </button>
              </div>
              <p v-else class="mt-1 font-mono-tech text-[10px] text-[var(--text-muted)]">
                {{ tr('NO CATEGORIES', 'SIN CATEGORÍAS') }}
              </p>
            </div>
          </section>

          <section class="border-b border-[var(--border-subtle)] py-4">
            <div class="flex items-center justify-between gap-2">
              <p class="cms-label mb-0">{{ tr('Assigned Nodes', 'Nodos asignados') }}</p>
              <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
                {{ assignedNodeCount }} /
                {{ state.topology.nodes.length }}
              </span>
            </div>
            <div class="mt-1.5 border border-[var(--border-subtle)]">
              <label
                v-for="node in state.topology.nodes"
                :key="node.id"
                class="flex cursor-pointer items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 transition-colors duration-[120ms] ease-out last:border-b-0 hover:bg-[var(--bg-elevated)]"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    class="h-3 w-3 shrink-0 accent-[var(--accent-signal)]"
                    :checked="isAssigned(node, selectedProject.id)"
                    @change="toggleAssignment(node, selectedProject.id)"
                  />
                  <span class="truncate font-mono-tech text-[11px] text-[var(--text-primary)]">{{
                    node.label
                  }}</span>
                </span>
                <span
                  class="shrink-0 truncate font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  {{ node.id }} // {{ node.type }}
                </span>
              </label>
              <p
                v-if="state.topology.nodes.length === 0"
                class="px-2 py-2 font-mono-tech text-[10px] text-[var(--text-muted)]"
              >
                {{ tr('NO NODES IN TOPOLOGY', 'SIN NODOS EN LA TOPOLOGÍA') }}
              </p>
            </div>
          </section>

          <section class="py-4">
            <div class="flex items-center justify-between gap-2">
              <p class="cms-label mb-0">
                {{
                  tr('Project Documentation (Markdown)', 'Documentación del proyecto (Markdown)')
                }}
              </p>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  class="cms-chip"
                  :class="{ 'is-active': docsMode === 'edit' }"
                  @click="docsMode = 'edit'"
                >
                  {{ tr('EDIT', 'EDITAR') }}
                </button>
                <button
                  type="button"
                  class="cms-chip"
                  :class="{ 'is-active': docsMode === 'preview' }"
                  @click="docsMode = 'preview'"
                >
                  {{ tr('PREVIEW', 'VISTA PREVIA') }}
                </button>
              </div>
            </div>
            <textarea
              v-if="docsMode === 'edit'"
              v-model="selectedProject.docsMarkdown"
              class="cms-input mt-1.5 min-h-[180px] resize-y leading-[1.5]"
              placeholder="# Project documentation&#10;- Markdown supported"
              @input="emitChange"
            />
            <div
              v-else
              class="mt-1.5 min-h-[180px] rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
              v-html="renderMarkdown(selectedProject.docsMarkdown)"
            />
          </section>
        </div>
      </template>

      <div v-else class="flex h-full items-center justify-center">
        <div
          class="w-full max-w-sm rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4"
        >
          <p
            class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
          >
            {{ tr('Project Detail', 'Detalle del proyecto') }}
          </p>
          <p class="mt-2 text-[12px] leading-[1.5] text-[var(--text-secondary)]">
            {{ t.projects.empty }}
          </p>
          <button type="button" class="cms-btn mt-3" @click="addProject">
            {{ t.projects.newProject }}
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cms-label {
  display: block;
  margin-bottom: 4px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}

.cms-input {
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

.cms-input:hover,
.cms-input:focus {
  border-color: var(--border-strong);
}

.cms-input::placeholder {
  color: var(--text-muted);
}

.cms-btn {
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

.cms-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.cms-btn.is-danger {
  border-color: var(--status-down);
  color: var(--status-down);
}

.cms-btn.is-danger:hover {
  border-color: var(--status-down);
  background-color: color-mix(in srgb, var(--status-down) 10%, transparent);
  color: var(--status-down);
}

.cms-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 13px;
  line-height: 1;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.cms-remove:hover {
  border-color: var(--status-down);
  background-color: color-mix(in srgb, var(--status-down) 10%, transparent);
  color: var(--status-down);
}

.cms-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 2px;
  border: 1px solid var(--border-subtle);
  background-color: transparent;
  padding: 2px 6px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  line-height: 1.4;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    color 120ms ease-out,
    background-color 120ms ease-out;
}

.cms-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.cms-chip.is-active {
  border-color: var(--border-strong);
  background-color: var(--bg-elevated);
  color: var(--text-primary);
}
</style>
