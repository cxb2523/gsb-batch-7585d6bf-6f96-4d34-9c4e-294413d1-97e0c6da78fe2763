export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'isopulse-theme';
const THEME_EVENT = 'isopulse:theme-change';

export function getThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (stored === 'light' || stored === 'dark' || stored === 'system') {
    return stored;
  }
  return 'system';
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'dark';
  }
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function resolveTheme(pref: ThemePreference = getThemePreference()): ResolvedTheme {
  return pref === 'system' ? getSystemTheme() : pref;
}

export function applyThemeToDocument(pref: ThemePreference = getThemePreference()): ResolvedTheme {
  const resolved = resolveTheme(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

export function setThemePreference(pref: ThemePreference): ResolvedTheme {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  }
  const resolved = applyThemeToDocument(pref);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: { preference: pref, resolved } }));
  }
  return resolved;
}

export function subscribeTheme(
  listener: (state: { preference: ThemePreference; resolved: ResolvedTheme }) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};

  const emitCurrent = (): void => {
    const preference = getThemePreference();
    const resolved = applyThemeToDocument(preference);
    listener({ preference, resolved });
  };

  const media =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: light)')
      : null;

  const onMediaChange = (): void => {
    if (getThemePreference() === 'system') {
      emitCurrent();
    }
  };

  const onCustom = (): void => {
    emitCurrent();
  };

  const onStorage = (event: StorageEvent): void => {
    if (event.key === THEME_STORAGE_KEY) {
      emitCurrent();
    }
  };

  media?.addEventListener('change', onMediaChange);
  window.addEventListener(THEME_EVENT, onCustom);
  window.addEventListener('storage', onStorage);

  emitCurrent();

  return () => {
    media?.removeEventListener('change', onMediaChange);
    window.removeEventListener(THEME_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}
