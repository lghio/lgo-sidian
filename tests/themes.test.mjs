import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  THEMES, THEME_SCHEMES, THEME_STORAGE_KEY, createThemeController, normalizeTheme, resolveTheme, themeLabelKey,
} from '../src/js/theme.js';
import { MESSAGES } from '../src/js/messages.js';

const css = readFileSync(new URL('../src/css/themes.css', import.meta.url), 'utf8');

/** { themeId: { '--var': value, 'color-scheme': value } } depuis themes.css. */
function parseThemes(source) {
  const themes = {};
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selector, body] of clean.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const vars = Object.fromEntries([...body.matchAll(/([-\w]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
    for (const [, id] of selector.matchAll(/\[data-theme="([\w-]+)"\]/g)) themes[id] = { ...themes[id], ...vars };
  }
  return themes;
}

function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `couleur opaque attendue : ${hex}`);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Texte (WCAG 1.4.3, 4,5:1) : premier plan → arrière-plans où il apparaît.
const TEXT_PAIRS = {
  '--text': ['--bg', '--bg-alt', '--bg-sidebar', '--hover-bg', '--pressed-bg', '--code-bg', '--mark-bg',
    '--selection-bg', '--active-line'],
  '--text-muted': ['--bg', '--bg-alt', '--bg-sidebar', '--hover-bg', '--code-bg'],
  '--accent': ['--bg', '--bg-alt', '--bg-sidebar', '--hover-bg', '--pressed-bg'],
  '--accent-text': ['--accent', '--accent-hover'],
  '--danger': ['--bg', '--bg-alt'],
  '--on-danger': ['--danger', '--danger-hover'],
  '--link': ['--bg', '--bg-alt', '--active-line'],
  '--heading': ['--bg', '--active-line'],
  '--code-text': ['--code-bg', '--bg'],
  '--codeblock-text': ['--code-bg'],
  '--toast-text': ['--toast-bg'],
};
// Composants et focus (WCAG 1.4.11, 3:1).
const UI_PAIRS = {
  '--focus': ['--bg', '--bg-alt', '--bg-sidebar'],
  '--control-border': ['--bg', '--bg-alt', '--bg-sidebar'],
  '--cursor': ['--bg', '--active-line'],
};

const themes = parseThemes(css);
const concrete = Object.keys(THEME_SCHEMES);

test('themes.css définit chaque thème concret avec toutes les variables du thème clair', () => {
  assert.deepEqual(Object.keys(themes).sort(), [...concrete].sort());
  const keys = Object.keys(themes.light).sort();
  for (const id of concrete) {
    assert.deepEqual(Object.keys(themes[id]).sort(), keys, id);
    assert.equal(themes[id]['color-scheme'], THEME_SCHEMES[id], `${id} color-scheme`);
    const filter = themes[id]['--diagram-filter'];
    assert.equal(filter !== 'none', THEME_SCHEMES[id] === 'dark', `${id} --diagram-filter`);
  }
});

for (const id of concrete) {
  test(`contrastes WCAG AA du thème ${id}`, () => {
    const palette = themes[id];
    const failures = [];
    for (const [pairs, min] of [[TEXT_PAIRS, 4.5], [UI_PAIRS, 3]]) {
      for (const [fg, backgrounds] of Object.entries(pairs)) {
        for (const bg of backgrounds) {
          const ratio = contrast(palette[fg], palette[bg]);
          if (ratio < min) failures.push(`${fg} ${palette[fg]} / ${bg} ${palette[bg]} = ${ratio.toFixed(2)} < ${min}`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });
}

test('theme-boot.js applique les mêmes thèmes concrets que theme.js', () => {
  const boot = readFileSync(new URL('../src/public/theme-boot.js', import.meta.url), 'utf8');
  const list = boot.match(/var themes = \[([^\]]+)\]/)[1].match(/'([\w-]+)'/g).map((s) => s.slice(1, -1));
  assert.deepEqual(list, concrete);
  assert.ok(boot.includes(`getItem('${THEME_STORAGE_KEY}')`));
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<script src="\/theme-boot\.js"><\/script>/, 'script classique bloquant dans <head>');
});

test('résolution et normalisation du thème', () => {
  assert.equal(THEMES[0], 'system');
  assert.equal(normalizeTheme('nord'), 'nord');
  assert.equal(normalizeTheme('évil'), 'system');
  assert.equal(normalizeTheme(null), 'system');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('bogus', true), 'dark');
  assert.equal(resolveTheme('solarized-light', true), 'solarized-light');
});

test('libellés FR/EN pour chaque thème', () => {
  for (const key of ['theme', 'themeHint', ...THEMES.map(themeLabelKey)]) {
    const [fr, en] = MESSAGES[key] ?? [];
    assert.ok(fr && en, key);
  }
  assert.equal(themeLabelKey('github-dark'), 'themeGithubDark');
});

function fakeEnv(stored, prefersDark = false) {
  const data = new Map(stored ? [[THEME_STORAGE_KEY, stored]] : []);
  const storage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const listeners = new Set();
  const media = {
    matches: prefersDark,
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
    flip(value) { this.matches = value; for (const fn of listeners) fn(); },
  };
  const events = [];
  const root = { dataset: {}, ownerDocument: { dispatchEvent: (e) => events.push(e.detail) } };
  return { data, storage, media, root, events, listeners };
}

test('contrôleur : défaut système suivi en direct, choix mémorisé localement', () => {
  const env = fakeEnv(null, false);
  const theme = createThemeController(env);
  assert.equal(theme.get(), 'system');
  assert.equal(env.root.dataset.theme, 'light');
  env.media.flip(true);
  assert.equal(env.root.dataset.theme, 'dark');
  assert.deepEqual(env.events.at(-1), { theme: 'dark', dark: true });

  assert.deepEqual(theme.set('github-light'), { persisted: true });
  assert.equal(env.data.get(THEME_STORAGE_KEY), 'github-light');
  assert.equal(env.root.dataset.theme, 'github-light');
  env.media.flip(false);
  assert.equal(env.root.dataset.theme, 'github-light', 'un thème explicite ignore le système');

  theme.set('system');
  assert.equal(env.data.has(THEME_STORAGE_KEY), false);
  assert.equal(env.root.dataset.theme, 'light');
  theme.destroy();
  assert.equal(env.listeners.size, 0);
});

test('contrôleur : valeur stockée invalide ou stockage en échec', () => {
  const env = fakeEnv('<script>', true);
  const theme = createThemeController(env);
  assert.equal(theme.get(), 'system');
  assert.equal(env.root.dataset.theme, 'dark');
  env.storage.setItem = () => { throw new Error('quota'); };
  assert.deepEqual(theme.set('nord'), { persisted: false });
  assert.equal(env.root.dataset.theme, 'nord', 'le thème reste appliqué pour la session');
});
