<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import ThemeToggle from './ThemeToggle.vue';
import {
  getClientLocaleFromLocation,
  isLocale,
  LANG_COOKIE,
  LOCALE_OPTIONS,
  localizePath,
  navbarCopy,
  switchLocaleInPath,
  type Locale,
} from '../core/i18n';

type AppModule = 'workspace' | 'viewer' | 'docs' | 'cms';

interface NavUser {
  username: string;
  role: string;
}

const props = withDefaults(
  defineProps<{
    active: AppModule;
    subtitle?: string;
    canEdit?: boolean;
    authEnabled?: boolean;
    user?: NavUser | null;
    datasetMode?: 'demo' | 'instance';
    showSelfAuth?: boolean;
  }>(),
  {
    subtitle: undefined,
    canEdit: true,
    authEnabled: false,
    user: null,
    datasetMode: 'instance',
    showSelfAuth: true,
  },
);

const emit = defineEmits<{ logout: [] }>();

const moduleIds: AppModule[] = ['workspace', 'viewer', 'docs', 'cms'];

const modulePaths: Record<AppModule, string> = {
  workspace: '/workspace',
  viewer: '/viewer',
  docs: '/docs',
  cms: '/cms',
};

const locale = ref<Locale>(getClientLocaleFromLocation());
const copy = computed(() => navbarCopy[locale.value]);

const localAuthEnabled = ref(props.authEnabled);
const localUser = ref<NavUser | null>(props.user);
const localCanEdit = ref(props.canEdit);
const localDatasetMode = ref(props.datasetMode);
const loggingOut = ref(false);
const currentPath = ref('/');
const settingsOpen = ref(false);
const settingsRef = ref<HTMLElement | null>(null);

const settingsLabel = computed(() => (locale.value === 'es' ? 'Ajustes' : 'Settings'));
const themeLabel = computed(() => (locale.value === 'es' ? 'Tema' : 'Theme'));
const sessionLabel = computed(() => (locale.value === 'es' ? 'Sesión' : 'Session'));

function toggleSettings(): void {
  settingsOpen.value = !settingsOpen.value;
}

function closeSettings(): void {
  settingsOpen.value = false;
}

function handleDocumentClick(event: MouseEvent): void {
  if (!settingsOpen.value) return;
  const target = event.target;
  if (target instanceof Node && settingsRef.value?.contains(target)) return;
  settingsOpen.value = false;
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && settingsOpen.value) {
    settingsOpen.value = false;
  }
}

const brandHref = computed(() => localizePath('/', locale.value));
const editorLocked = computed(() => localAuthEnabled.value && !localCanEdit.value);
const signInHref = computed(
  () =>
    `${localizePath('/login', locale.value)}?next=${encodeURIComponent(currentPath.value || '/')}`,
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function loadAuthState(): Promise<void> {
  try {
    const response = await fetch('/api/auth/me', { headers: { accept: 'application/json' } });
    if (!response.ok) return;
    const payload: unknown = await response.json();
    if (!isRecord(payload)) return;

    localAuthEnabled.value = payload.authEnabled === true;

    const rawUser = payload.user;
    if (
      isRecord(rawUser) &&
      typeof rawUser.username === 'string' &&
      typeof rawUser.role === 'string'
    ) {
      localUser.value = { username: rawUser.username, role: rawUser.role };
    } else {
      localUser.value = null;
    }

    if (typeof payload.canEdit === 'boolean') {
      localCanEdit.value = payload.canEdit;
    }

    if (payload.datasetMode === 'demo' || payload.datasetMode === 'instance') {
      localDatasetMode.value = payload.datasetMode;
    }
  } catch {
    // Keep the permissive defaults when the auth endpoint is unavailable.
  }
}

function moduleClasses(id: AppModule): string {
  if (id === props.active) {
    return 'border-[var(--brand-primary)] bg-[var(--bg-elevated)] text-[var(--brand-primary)]';
  }
  if (id === 'cms' && editorLocked.value) {
    return 'border-transparent text-[var(--text-muted)] hover:border-[var(--border-subtle)] hover:text-[var(--text-secondary)]';
  }
  return 'border-transparent text-[var(--text-secondary)] hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)]';
}

function moduleHref(id: AppModule): string {
  const basePath = id === 'cms' && editorLocked.value ? '/login' : modulePaths[id];
  return localizePath(basePath, locale.value);
}

function moduleLabel(id: AppModule): string {
  return copy.value[id];
}

function switchLanguage(target: Locale): void {
  if (target === locale.value) return;
  locale.value = target;
  document.cookie = `${LANG_COOKIE}=${target}; path=/; max-age=31536000; samesite=lax`;
  window.location.assign(
    switchLocaleInPath(window.location.pathname, window.location.search, target),
  );
}

function handleLocaleChange(event: Event): void {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement)) return;
  const nextLocale = select.value;
  if (!isLocale(nextLocale)) return;
  switchLanguage(nextLocale);
}

async function logout(): Promise<void> {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
    });
  } catch {
    loggingOut.value = false;
    return;
  }
  emit('logout');
  window.location.href = localizePath('/login', locale.value);
}

watch(
  () => props.authEnabled,
  (value) => {
    localAuthEnabled.value = value;
  },
);

watch(
  () => props.user,
  (value) => {
    localUser.value = value;
  },
);

watch(
  () => props.canEdit,
  (value) => {
    localCanEdit.value = value;
  },
);

watch(
  () => props.datasetMode,
  (value) => {
    localDatasetMode.value = value;
  },
);

onMounted(() => {
  currentPath.value = `${window.location.pathname}${window.location.search}`;
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('keydown', handleDocumentKeydown);
  if (props.showSelfAuth && !props.authEnabled && props.user === null) {
    void loadAuthState();
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocumentClick);
  document.removeEventListener('keydown', handleDocumentKeydown);
});
</script>

<template>
  <header
    class="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel-translucent)] px-3 sm:px-4 z-30"
  >
    <div class="flex min-w-0 items-center gap-2">
      <a
        :href="brandHref"
        class="flex shrink-0 items-center gap-2 rounded-sm transition-opacity duration-[120ms] ease-out hover:opacity-80"
        :aria-label="copy.homeAria"
      >
        <img
          src="/logo.svg"
          alt="isoPulse"
          width="22"
          height="22"
          class="h-[22px] w-[22px] shrink-0"
        />
        <span
          class="hidden font-mono-tech text-[13px] font-medium uppercase tracking-[0.12em] text-[var(--text-primary)] sm:inline"
        >
          iso<span class="text-[var(--brand-primary)]">Pulse</span>
        </span>
      </a>

      <span class="hidden h-4 w-px bg-[var(--border-subtle)] sm:block" aria-hidden="true" />

      <nav class="flex min-w-0 items-center gap-1 overflow-x-auto" :aria-label="copy.modulesAria">
        <a
          v-for="module in moduleIds"
          :key="module"
          :href="moduleHref(module)"
          class="flex h-7 shrink-0 items-center gap-1 rounded-sm border px-1.5 font-mono-tech text-[9px] uppercase tracking-[0.08em] transition-colors duration-[120ms] ease-out sm:px-2 sm:text-[10px]"
          :class="moduleClasses(module)"
          :aria-current="module === active ? 'page' : undefined"
          :title="module === 'cms' && editorLocked ? copy.editorLockedTitle : undefined"
        >
          <svg
            v-if="module === 'cms' && editorLocked"
            width="9"
            height="9"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="4" y="10" width="16" height="10" rx="1" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
          {{ moduleLabel(module) }}
        </a>
      </nav>

      <span
        v-if="subtitle"
        class="hidden h-4 w-px bg-[var(--border-subtle)] lg:block"
        aria-hidden="true"
      />
      <span
        v-if="subtitle"
        class="hidden max-w-[220px] truncate font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)] lg:block"
      >
        {{ subtitle }}
      </span>
    </div>

    <div class="flex min-w-0 flex-1 items-center justify-center gap-2 overflow-x-auto">
      <slot name="center" />
    </div>

    <div class="flex shrink-0 items-center gap-1.5">
      <slot name="right" />

      <span
        v-if="localDatasetMode === 'demo'"
        class="hidden h-7 items-center gap-1.5 rounded-sm border border-[var(--status-degraded)] bg-[var(--status-degraded)]/10 px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--status-degraded)] sm:flex"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-[var(--status-degraded)]" aria-hidden="true" />
        {{ copy.demoDb }}
      </span>

      <template v-if="localAuthEnabled && localUser !== null">
        <span
          class="hidden h-7 min-w-0 items-center gap-1.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 sm:flex"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-healthy)]"
            aria-hidden="true"
          />
          <span
            class="max-w-[96px] truncate font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-secondary)]"
          >
            {{ localUser.username }}
          </span>
          <span class="text-[var(--text-muted)]" aria-hidden="true">·</span>
          <span
            class="font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-primary)]"
          >
            {{ localUser.role.toUpperCase() }}
          </span>
        </span>
      </template>

      <a
        v-else-if="localAuthEnabled"
        :href="signInHref"
        class="flex h-7 shrink-0 items-center rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)] transition-colors duration-[120ms] ease-out hover:border-[var(--accent-select)]"
      >
        {{ copy.signIn }}
      </a>

      <!-- Settings gear dropdown (Theme + Language + Logout) -->
      <div ref="settingsRef" class="relative shrink-0">
        <button
          type="button"
          class="flex h-7 w-7 items-center justify-center rounded-sm border bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          :class="
            settingsOpen
              ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
              : 'border-[var(--border-subtle)]'
          "
          :aria-expanded="settingsOpen"
          aria-haspopup="menu"
          :aria-label="settingsLabel"
          :title="settingsLabel"
          @click.stop="toggleSettings"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
            />
          </svg>
        </button>

        <div
          v-if="settingsOpen"
          role="menu"
          class="absolute right-0 top-9 z-50 w-56 rounded-sm border border-[var(--border-strong)] bg-[var(--bg-panel)] p-2.5 shadow-lg"
        >
          <div class="flex items-center justify-between gap-2 pb-2">
            <span
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ themeLabel }}
            </span>
            <ThemeToggle />
          </div>

          <div
            class="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] py-2"
          >
            <span
              class="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              {{ copy.languageAria }}
            </span>
            <div class="relative flex items-center">
              <select
                class="h-7 cursor-pointer appearance-none rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pr-6 pl-2 font-mono-tech text-[10px] uppercase tracking-[0.06em] text-[var(--text-primary)] outline-none transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] focus:border-[var(--brand-primary)]"
                :value="locale"
                :aria-label="copy.languageAria"
                @change="handleLocaleChange"
              >
                <option v-for="opt in LOCALE_OPTIONS" :key="opt.code" :value="opt.code">
                  {{ opt.short }} · {{ opt.nativeName }}
                </option>
              </select>
              <svg
                class="pointer-events-none absolute right-1.5 h-3 w-3 text-[var(--text-muted)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </div>
          </div>

          <slot name="settings" :close="closeSettings" />

          <div
            v-if="localAuthEnabled && localUser !== null"
            class="border-t border-[var(--border-subtle)] pt-2"
          >
            <div class="mb-2 flex items-center justify-between font-mono-tech text-[10px]">
              <span class="uppercase tracking-[0.08em] text-[var(--text-muted)]">
                {{ sessionLabel }}
              </span>
              <span class="truncate text-[var(--text-primary)]">
                {{ localUser.username }} · {{ localUser.role.toUpperCase() }}
              </span>
            </div>
            <button
              type="button"
              class="flex h-7 w-full items-center justify-center rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)] transition-colors duration-[120ms] ease-out hover:border-[var(--status-down)] hover:text-[var(--status-down)] disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="loggingOut"
              @click="logout"
            >
              {{ loggingOut ? copy.loggingOut : copy.logout }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </header>
</template>
