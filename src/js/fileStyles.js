// Apparence des fichiers et dossiers (Iconic / Iconize / File Color) : résolution
// pure du style d'un chemin, rendu DOM sûr des icônes. Les réglages viennent de
// `<vault>/.lgo-sidian/file-styles.json` via transport.js.

export const FILE_COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'gray'];

export function emptyFileStyles() {
  return { version: 1, items: {}, rules: [], folderLevelColors: false, inheritColors: false };
}

export function normalizeFileStyles(value) {
  const base = emptyFileStyles();
  if (!value || typeof value !== 'object') return base;
  return {
    ...base,
    items: value.items && typeof value.items === 'object' ? { ...value.items } : {},
    rules: Array.isArray(value.rules) ? value.rules.map((rule) => ({ ...rule })) : [],
    folderLevelColors: Boolean(value.folderLevelColors),
    inheritColors: Boolean(value.inheritColors),
  };
}

const globCache = new Map();
function globRegExp(pattern) {
  let re = globCache.get(pattern);
  if (!re) {
    const source = pattern
      .split('')
      .map((ch) => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
      .join('');
    re = new RegExp(`^${source}$`, 'i');
    globCache.set(pattern, re);
  }
  return re;
}

const baseName = (path) => path.split('/').at(-1);

/** Rules on note metadata (`tag`, `property`) need the Dashboard catalogue. */
export const META_RULE_KINDS = ['tag', 'property'];
export const rulesNeedMeta = (styles) => (styles?.rules ?? []).some((rule) => META_RULE_KINDS.includes(rule.kind));

/** Map path → `{ tags, properties }` from `listDashboard` files (tags normalized, no `#`). */
export function buildFileMeta(files) {
  const meta = new Map();
  for (const file of files ?? []) {
    if (!file?.relativePath) continue;
    meta.set(file.relativePath, {
      tags: (file.tags ?? []).map((tag) => String(tag).toLowerCase()),
      properties: file.properties && typeof file.properties === 'object' ? file.properties : {},
    });
  }
  return meta;
}

function scalarText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? '' : String(value).trim();
}

// `tag`: `projet, #idee` (sous-tags inclus). `property`: `clé` (renseignée) ou `clé=valeur` (glob).
function metaMatches(rule, pattern, fileMeta) {
  if (!fileMeta) return false;
  if (rule.kind === 'tag') {
    return pattern.split(',')
      .map((tag) => tag.trim().replace(/^#/, '').toLowerCase())
      .some((tag) => tag && fileMeta.tags.some((own) => own === tag || own.startsWith(`${tag}/`)));
  }
  const eq = pattern.indexOf('=');
  const key = (eq < 0 ? pattern : pattern.slice(0, eq)).trim().toLowerCase();
  if (!key) return false;
  const entry = Object.entries(fileMeta.properties).find(([name]) => name.toLowerCase() === key);
  if (!entry) return false;
  const values = (Array.isArray(entry[1]) ? entry[1] : [entry[1]]).map(scalarText).filter(Boolean);
  if (eq < 0) return values.length > 0;
  const wanted = pattern.slice(eq + 1).trim();
  return values.some((value) => globRegExp(wanted).test(value));
}

export function ruleMatches(rule, path, isFolder, meta) {
  if (rule.target === 'file' && isFolder) return false;
  if (rule.target === 'folder' && !isFolder) return false;
  const pattern = String(rule.pattern ?? '').trim();
  if (!pattern) return false;
  if (META_RULE_KINDS.includes(rule.kind)) return !isFolder && metaMatches(rule, pattern, meta?.get(path));
  if (rule.kind === 'extension') {
    if (isFolder) return false;
    const name = baseName(path).toLowerCase();
    return pattern
      .split(',')
      .map((ext) => ext.trim().replace(/^\./, '').toLowerCase())
      .some((ext) => ext && name.endsWith(`.${ext}`));
  }
  return globRegExp(pattern).test(rule.kind === 'path' ? path : baseName(path));
}

// Style « propre » : réglage explicite puis première règle correspondante, champ par champ.
function ownStyle(styles, path, isFolder, meta) {
  const explicit = styles.items?.[path] ?? {};
  let { icon, color } = explicit;
  for (const rule of styles.rules ?? []) {
    if (icon && color) break;
    if (!ruleMatches(rule, path, isFolder, meta)) continue;
    icon ||= rule.icon;
    color ||= rule.color;
  }
  return { icon: icon || '', color: color || '' };
}

const levelColor = (depth) => FILE_COLORS[(depth - 1) % FILE_COLORS.length];

/**
 * Style effectif : explicite > règle > couleur héritée du dossier parent le plus
 * proche (si `inheritColors`) > couleur par niveau (si `folderLevelColors`). Les
 * fichiers d'un dossier coloré par niveau prennent sa couleur quand l'héritage
 * est actif. `meta` (optionnel) : métadonnées des notes pour les règles `tag`/`property`.
 */
export function resolveFileStyle(styles, path, isFolder, meta) {
  const own = ownStyle(styles, path, isFolder, meta);
  if (own.color) return own;
  const parts = path.split('/');
  if (styles.inheritColors) {
    for (let i = parts.length - 1; i > 0; i--) {
      const color = ownStyle(styles, parts.slice(0, i).join('/'), true).color;
      if (color) return { ...own, color };
    }
  }
  if (styles.folderLevelColors) {
    if (isFolder) return { ...own, color: levelColor(parts.length) };
    if (styles.inheritColors && parts.length > 1) return { ...own, color: levelColor(parts.length - 1) };
  }
  return own;
}

export function cssColor(color) {
  if (FILE_COLORS.includes(color)) return `var(--file-color-${color})`;
  return /^#[0-9a-f]{6}$/i.test(color) ? color : '';
}

/** Retourne des styles à jour pour `path` (style vide → entrée supprimée). */
export function withItemStyle(styles, path, style) {
  const next = normalizeFileStyles(styles);
  const icon = style?.icon || undefined;
  const color = style?.color || undefined;
  if (icon || color) next.items[path] = { ...(icon && { icon }), ...(color && { color }) };
  else delete next.items[path];
  return next;
}

/** Reporte les styles d'un chemin (et de son contenu) après déplacement côté client. */
export function relocateFileStyles(styles, from, to) {
  const next = normalizeFileStyles(styles);
  const prefix = `${from}/`;
  for (const key of Object.keys(next.items)) {
    if (key !== from && !key.startsWith(prefix)) continue;
    const style = next.items[key];
    delete next.items[key];
    next.items[`${to}${key.slice(from.length)}`] = style;
  }
  return next;
}

// --- Icônes Lucide -------------------------------------------------------------

let lucideNodes = null;
let lucideTags = null;

/** Charge à la demande la bibliothèque locale Lucide (chunk séparé, aucun réseau). */
export async function loadLucide() {
  if (!lucideNodes) {
    const [nodes, tags] = await Promise.all([
      import('lucide-static/icon-nodes.json'),
      import('lucide-static/tags.json'),
    ]);
    lucideNodes = nodes.default ?? nodes;
    lucideTags = tags.default ?? tags;
  }
  return { nodes: lucideNodes, tags: lucideTags };
}

export function lucideLoaded() {
  return Boolean(lucideNodes);
}

/** Recherche par nom puis par mot-clé Lucide ; `limit` résultats au plus. */
export function searchLucide(query, { nodes, tags }, limit = 240) {
  const q = query.trim().toLowerCase();
  const names = Object.keys(nodes);
  if (!q) return names.slice(0, limit);
  const byName = names.filter((name) => name.includes(q));
  const seen = new Set(byName);
  const byTag = names.filter((name) => !seen.has(name) && (tags[name] ?? []).some((tag) => tag.includes(q)));
  return [...byName, ...byTag].slice(0, limit);
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ALLOWED_SVG = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse']);

/** Construit un SVG Lucide via le DOM (jamais d'innerHTML). */
export function lucideSvg(name, nodes = lucideNodes) {
  const shape = nodes?.[name];
  if (!Array.isArray(shape)) return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(key, value);
  for (const [tag, attrs] of shape) {
    if (!ALLOWED_SVG.has(tag)) continue;
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs ?? {})) {
      if (/^[a-z-]+$/i.test(key) && !/^on/i.test(key)) el.setAttribute(key, String(value));
    }
    svg.appendChild(el);
  }
  return svg;
}

/** Élément d'icône pour l'arbre, ou null. Les icônes Lucide non chargées le sont en tâche de fond. */
export function fileIconNode(icon, onLoaded) {
  if (!icon) return null;
  const span = document.createElement('span');
  span.className = 'file-style-icon';
  span.setAttribute('aria-hidden', 'true');
  if (icon.startsWith('emoji:')) {
    span.textContent = icon.slice(6);
    return span;
  }
  if (!icon.startsWith('lucide:')) return null;
  const name = icon.slice(7);
  if (lucideLoaded()) {
    const svg = lucideSvg(name);
    if (!svg) return null;
    span.appendChild(svg);
  } else {
    void loadLucide().then(onLoaded, () => {});
  }
  return span;
}

/** Applique icône + couleur à un bouton de l'arbre (le libellé reste en texte). */
export function applyFileStyle(button, style, onLoaded) {
  const color = cssColor(style.color);
  if (color) {
    button.style.setProperty('--file-style-color', color);
    button.classList.add('has-file-color');
  }
  const icon = fileIconNode(style.icon, onLoaded);
  if (icon) button.prepend(icon);
}

export const EMOJI_CHOICES = [
  '📁', '📂', '🗂️', '📝', '📄', '📒', '📓', '📔', '📕', '📗', '📘', '📙', '📚', '🔖', '🏷️', '📌',
  '📎', '🖇️', '✏️', '🖊️', '🖋️', '📅', '🗓️', '⏰', '✅', '☑️', '❗', '❓', '⭐', '🌟', '💡', '🔥',
  '🚀', '🎯', '🏆', '🎉', '❤️', '💼', '🏠', '🏢', '🏫', '🏥', '🛒', '💰', '💳', '📈', '📉', '📊',
  '🧪', '🔬', '💻', '🖥️', '📱', '⌨️', '🖨️', '🛠️', '🔧', '⚙️', '🔒', '🔑', '🌍', '✈️', '🚗', '🚲',
  '🍎', '🍕', '☕', '🎵', '🎨', '📷', '🎬', '🎮', '⚽', '🏃', '🧘', '🌱', '🌸', '🐱', '🐶', '👤',
  '👥', '👪', '💬', '📧', '📞', '🧠', '📖', '🗃️', '🗄️', '🗑️', '♻️', '🔔', '🧩', '🧭', '🗺️', '⚖️',
];
