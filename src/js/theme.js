// Thèmes de l'interface. Préférence locale à l'appareil (localStorage), jamais
// écrite dans le vault. Les couleurs vivent dans src/css/themes.css ; ce module
// ne fait que choisir <html data-theme="…">. « system » est résolu en light/dark
// selon prefers-color-scheme et suit ses changements en direct.
// src/public/theme-boot.js applique la même résolution avant le premier rendu.

export const THEME_STORAGE_KEY = 'uiTheme';
export const THEME_CHANGE_EVENT = 'lgo-themechange';

/** Thèmes concrets et leur schéma de couleurs (color-scheme, diagrammes). */
export const THEME_SCHEMES = Object.freeze({
  light: 'light',
  dark: 'dark',
  'github-light': 'light',
  'github-dark': 'dark',
  nord: 'dark',
  'solarized-light': 'light',
  'solarized-dark': 'dark',
  dracula: 'dark',
  alucard: 'light',
});

/** Ordre du sélecteur des Paramètres ; « system » est la valeur par défaut. */
export const THEMES = Object.freeze(['system', ...Object.keys(THEME_SCHEMES)]);

/** Clé i18n du libellé d'un thème (`github-light` → `themeGithubLight`). */
export function themeLabelKey(id) {
  return `theme${String(id).split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('')}`;
}

export function normalizeTheme(value) {
  return THEMES.includes(value) ? value : 'system';
}

export function resolveTheme(preference, prefersDark = false) {
  const theme = normalizeTheme(preference);
  return theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
}

export function isDarkTheme(root = globalThis.document?.documentElement) {
  return THEME_SCHEMES[root?.dataset?.theme] === 'dark';
}

/**
 * Applique et mémorise le thème. `set` renvoie `{ persisted }` : false si le
 * stockage local a échoué (le thème reste appliqué pour la session).
 */
export function createThemeController({
  storage = globalThis.localStorage,
  root = globalThis.document?.documentElement,
  media = globalThis.matchMedia?.('(prefers-color-scheme: dark)'),
} = {}) {
  let preference = 'system';
  try { preference = normalizeTheme(storage?.getItem(THEME_STORAGE_KEY)); } catch { /* défaut */ }

  function apply() {
    const resolved = resolveTheme(preference, Boolean(media?.matches));
    if (root && root.dataset.theme !== resolved) {
      root.dataset.theme = resolved;
      root.ownerDocument?.dispatchEvent?.(new CustomEvent(THEME_CHANGE_EVENT, {
        detail: { theme: resolved, dark: THEME_SCHEMES[resolved] === 'dark' },
      }));
    }
    return resolved;
  }

  const onSystemChange = () => { if (preference === 'system') apply(); };
  media?.addEventListener?.('change', onSystemChange);
  apply();

  return {
    get: () => preference,
    resolved: () => resolveTheme(preference, Boolean(media?.matches)),
    set(value) {
      preference = normalizeTheme(value);
      apply();
      try {
        if (preference === 'system') storage.removeItem(THEME_STORAGE_KEY);
        else storage.setItem(THEME_STORAGE_KEY, preference);
        return { persisted: true };
      } catch {
        return { persisted: false };
      }
    },
    destroy() { media?.removeEventListener?.('change', onSystemChange); },
  };
}
