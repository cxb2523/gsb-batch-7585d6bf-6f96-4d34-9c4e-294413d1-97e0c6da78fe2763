<script setup lang="ts">
import { reactive, ref } from 'vue';
import type { CategoryDimension, CmsCategory, CmsState } from '../../core/cms/types';
import { getClientLocaleFromLocation } from '../../core/i18n';
import { cmsAppCopy } from '../../core/i18n/app';

const props = defineProps<{
  state: CmsState;
}>();

const emit = defineEmits<{
  change: [];
}>();

const locale = getClientLocaleFromLocation();
const t = cmsAppCopy[locale];

function tr(en: string, es: string): string {
  return locale === 'es' ? es : en;
}

interface CategoryDraft {
  name: string;
  description: string;
  color: string;
}

interface SectionSpec {
  dimension: CategoryDimension;
  title: string;
  hint: string;
}

const CATEGORY_COLORS = [
  '#38BDF8',
  '#34D399',
  '#E5A00D',
  '#FB7185',
  '#A78BFA',
  '#FB923C',
  '#8F96A0',
];

const SECTIONS: SectionSpec[] = [
  {
    dimension: 'environment',
    title: t.categories.dimensions.environment.title,
    hint: t.categories.dimensions.environment.hint,
  },
  {
    dimension: 'provider',
    title: t.categories.dimensions.provider.title,
    hint: t.categories.dimensions.provider.hint,
  },
  {
    dimension: 'service',
    title: t.categories.dimensions.service.title,
    hint: t.categories.dimensions.service.hint,
  },
  {
    dimension: 'general',
    title: t.categories.dimensions.general.title,
    hint: t.categories.dimensions.general.hint,
  },
];

const drafts = reactive<Record<CategoryDimension, CategoryDraft>>({
  environment: { name: '', description: '', color: '#34D399' },
  provider: { name: '', description: '', color: '#38BDF8' },
  service: { name: '', description: '', color: '#8F96A0' },
  general: { name: '', description: '', color: '#A78BFA' },
});

const editingId = ref<string | null>(null);
const editDraft = reactive<CategoryDraft>({ name: '', description: '', color: '#38BDF8' });

function startEdit(category: CmsCategory): void {
  editingId.value = category.id;
  editDraft.name = category.name;
  editDraft.description = category.description ?? '';
  editDraft.color = category.color;
}

function cancelEdit(): void {
  editingId.value = null;
}

function saveEdit(category: CmsCategory): void {
  const name = editDraft.name.trim();
  if (name.length === 0) return;
  const description = editDraft.description.trim();
  category.name = name;
  category.description = description.length > 0 ? description : undefined;
  category.color = editDraft.color.toUpperCase();
  editingId.value = null;
  emit('change');
}

function onEditNativeColorInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  editDraft.color = input.value.toUpperCase();
}

function categoriesFor(dimension: CategoryDimension): CmsCategory[] {
  return props.state.categories.filter((category) => category.dimension === dimension);
}

function usageCount(categoryId: string): number {
  let count = 0;
  for (const node of props.state.topology.nodes) {
    if (node.categoryIds?.includes(categoryId)) count += 1;
  }
  return count;
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug.length > 0 ? slug : 'category';
}

function uniqueCategoryId(dimension: CategoryDimension, name: string): string {
  const base = `${dimension.slice(0, 3)}-${slugify(name)}`;
  const existing = new Set(props.state.categories.map((category) => category.id));
  if (!existing.has(base)) return base;
  let index = 2;
  while (existing.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

function addCategory(dimension: CategoryDimension): void {
  const draft = drafts[dimension];
  const name = draft.name.trim();
  if (name.length === 0) return;
  const description = draft.description.trim();
  props.state.categories.push({
    id: uniqueCategoryId(dimension, name),
    name,
    dimension,
    color: draft.color,
    description: description.length > 0 ? description : undefined,
  });
  draft.name = '';
  draft.description = '';
  emit('change');
}

function deleteCategory(category: CmsCategory): void {
  props.state.categories = props.state.categories.filter(
    (candidate) => candidate.id !== category.id,
  );

  for (const node of props.state.topology.nodes) {
    if (node.categoryIds?.includes(category.id)) {
      node.categoryIds = node.categoryIds.filter((id) => id !== category.id);
    }
  }
  for (const group of props.state.topology.groups) {
    if (group.categoryIds?.includes(category.id)) {
      group.categoryIds = group.categoryIds.filter((id) => id !== category.id);
    }
  }
  for (const project of props.state.projects) {
    if (project.categoryIds.includes(category.id)) {
      project.categoryIds = project.categoryIds.filter((id) => id !== category.id);
    }
  }
  emit('change');
}

function setColor(dimension: CategoryDimension, color: string): void {
  drafts[dimension].color = color;
}

function onNativeColorInput(dimension: CategoryDimension, event: Event): void {
  const input = event.target as HTMLInputElement;
  setColor(dimension, input.value.toUpperCase());
}
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div class="px-4 pt-4 sm:px-6 sm:pt-6">
      <p
        class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]"
      >
        {{ t.categories.title }}
      </p>
      <p class="mt-1 text-[12px] leading-[1.5] text-[var(--text-muted)]">
        {{ t.categories.subtitle }}
      </p>
    </div>
    <div class="grid grid-cols-1 gap-4 p-4 sm:p-6 md:grid-cols-2 xl:grid-cols-4">
      <section
        v-for="section in SECTIONS"
        :key="section.dimension"
        class="flex min-h-0 flex-col rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
      >
        <header class="border-b border-[var(--border-subtle)] px-3 py-2.5">
          <div class="flex items-baseline justify-between gap-2">
            <p
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)]"
            >
              {{ section.title }}
            </p>
            <span class="font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
              {{ categoriesFor(section.dimension).length }}
            </span>
          </div>
          <p
            class="mt-0.5 font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
          >
            {{ section.hint }}
          </p>
        </header>

        <div class="space-y-2 border-b border-[var(--border-subtle)] px-3 py-3">
          <div>
            <label class="cms-label" :for="`cat-name-${section.dimension}`">{{
              tr('New Category', 'Nueva categoría')
            }}</label>
            <input
              :id="`cat-name-${section.dimension}`"
              v-model="drafts[section.dimension].name"
              type="text"
              class="cms-input"
              :placeholder="t.categories.addPlaceholder"
              @keyup.enter="addCategory(section.dimension)"
            />
          </div>
          <div>
            <label class="cms-label" :for="`cat-desc-${section.dimension}`">{{
              tr('Description (optional)', 'Descripción (opcional)')
            }}</label>
            <input
              :id="`cat-desc-${section.dimension}`"
              v-model="drafts[section.dimension].description"
              type="text"
              class="cms-input"
              :placeholder="tr('Short description', 'Descripción breve')"
              @keyup.enter="addCategory(section.dimension)"
            />
          </div>
          <div>
            <p class="cms-label">{{ tr('Accent', 'Acento') }}</p>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="color in CATEGORY_COLORS"
                :key="color"
                type="button"
                class="h-4 w-4 rounded-[2px] border transition-colors duration-[120ms] ease-out"
                :class="
                  drafts[section.dimension].color === color
                    ? 'border-[var(--accent-select)]'
                    : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                "
                :style="{ backgroundColor: color }"
                :aria-label="tr(`Use accent ${color}`, `Usar acento ${color}`)"
                :aria-pressed="drafts[section.dimension].color === color"
                @click="setColor(section.dimension, color)"
              />
              <input
                type="color"
                class="cms-color-input"
                :value="drafts[section.dimension].color"
                :aria-label="
                  tr(
                    `Custom accent for ${section.title.toLowerCase()}`,
                    `Acento personalizado para ${section.title.toLowerCase()}`,
                  )
                "
                @input="onNativeColorInput(section.dimension, $event)"
              />
              <span class="ml-1 font-mono-tech text-[10px] tabular-nums text-[var(--text-muted)]">
                {{ drafts[section.dimension].color.toUpperCase() }}
              </span>
            </div>
          </div>
          <button
            type="button"
            class="cms-btn w-full justify-center"
            :disabled="drafts[section.dimension].name.trim().length === 0"
            @click="addCategory(section.dimension)"
          >
            + {{ t.categories.add }}
          </button>
        </div>

        <div class="min-h-0 flex-1">
          <div
            v-for="category in categoriesFor(section.dimension)"
            :key="category.id"
            class="border-b border-[var(--border-subtle)] px-3 py-2 last:border-b-0"
          >
            <div v-if="editingId === category.id" class="space-y-2">
              <input
                v-model="editDraft.name"
                type="text"
                class="cms-input"
                :placeholder="t.categories.addPlaceholder"
                @keyup.enter="saveEdit(category)"
                @keyup.esc="cancelEdit"
              />
              <input
                v-model="editDraft.description"
                type="text"
                class="cms-input"
                :placeholder="tr('Description (optional)', 'Descripción (opcional)')"
                @keyup.enter="saveEdit(category)"
                @keyup.esc="cancelEdit"
              />
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  v-for="color in CATEGORY_COLORS"
                  :key="`edit-${color}`"
                  type="button"
                  class="h-4 w-4 rounded-[2px] border transition-colors duration-[120ms] ease-out"
                  :class="
                    editDraft.color.toUpperCase() === color
                      ? 'border-[var(--accent-select)]'
                      : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  "
                  :style="{ backgroundColor: color }"
                  @click="editDraft.color = color"
                />
                <input
                  type="color"
                  class="cms-color-input"
                  :value="editDraft.color"
                  @input="onEditNativeColorInput"
                />
                <span class="font-mono-tech text-[9px] tabular-nums text-[var(--text-muted)]">
                  {{ editDraft.color.toUpperCase() }}
                </span>
              </div>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  class="cms-btn !h-6 !border-[var(--brand-primary)] !text-[var(--brand-primary)]"
                  :disabled="editDraft.name.trim().length === 0"
                  @click="saveEdit(category)"
                >
                  {{ t.categories.save }}
                </button>
                <button type="button" class="cms-btn !h-6" @click="cancelEdit">
                  {{ t.categories.cancel }}
                </button>
              </div>
            </div>

            <div v-else class="flex items-start justify-between gap-2">
              <div class="flex min-w-0 items-start gap-2">
                <span
                  class="mt-1 h-2 w-2 shrink-0 rounded-full"
                  :style="{ backgroundColor: category.color }"
                  aria-hidden="true"
                />
                <div class="min-w-0">
                  <p class="truncate text-[12px] leading-[1.4] text-[var(--text-primary)]">
                    {{ category.name }}
                  </p>
                  <p
                    class="truncate font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]"
                  >
                    {{ category.id }}
                  </p>
                  <p
                    v-if="category.description"
                    class="mt-0.5 truncate text-[11px] leading-[1.4] text-[var(--text-secondary)]"
                  >
                    {{ category.description }}
                  </p>
                  <p
                    class="mt-0.5 font-mono-tech text-[9px] uppercase tracking-[0.06em] tabular-nums text-[var(--text-muted)]"
                  >
                    {{ usageCount(category.id) }} {{ tr('NODES', 'NODOS') }}
                  </p>
                </div>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  class="font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)] transition-colors duration-[120ms] ease-out hover:text-[var(--brand-primary)]"
                  :aria-label="
                    tr(`Edit category ${category.name}`, `Editar categoría ${category.name}`)
                  "
                  @click="startEdit(category)"
                >
                  {{ tr('EDIT', 'EDITAR') }}
                </button>
                <button
                  type="button"
                  class="font-mono-tech text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)] transition-colors duration-[120ms] ease-out hover:text-[var(--status-down)]"
                  :aria-label="
                    tr(`Delete category ${category.name}`, `Eliminar categoría ${category.name}`)
                  "
                  @click="deleteCategory(category)"
                >
                  {{ tr('DEL', 'BORRAR') }}
                </button>
              </div>
            </div>
          </div>

          <p
            v-if="categoriesFor(section.dimension).length === 0"
            class="px-3 py-3 font-mono-tech text-[10px] leading-[1.5] text-[var(--text-muted)]"
          >
            {{ tr(`NO ${section.title} DEFINED.`, `SIN ${section.title}.`) }}
          </p>
        </div>
      </section>
    </div>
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

.cms-color-input {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: 2px;
  background-color: transparent;
  cursor: pointer;
  transition: border-color 120ms ease-out;
}

.cms-color-input:hover,
.cms-color-input:focus {
  border-color: var(--border-strong);
}

.cms-color-input::-webkit-color-swatch-wrapper {
  padding: 1px;
}

.cms-color-input::-webkit-color-swatch {
  border: none;
  border-radius: 1px;
}

.cms-color-input::-moz-color-swatch {
  border: none;
  border-radius: 1px;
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

.cms-btn:hover:enabled {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.cms-btn:disabled {
  cursor: not-allowed;
  color: var(--text-muted);
  opacity: 0.6;
}
</style>
