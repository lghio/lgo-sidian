// Apparence des fichiers et dossiers (Iconic / Iconize / File Color) : résolution
// pure du style d'un chemin, rendu DOM sûr des icônes. Les réglages viennent de
// `<vault>/.lgo-sidian/file-styles.json` via transport.js.

import { attachmentMime } from './attachments.js';
import { brandIconSvg, diagramFamilyOfPath } from './diagrams/brandIcons.js';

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

const DEFAULT_FILE_ICONS = {
  file: [
    ['path', { d: 'M5 3H14L19 8V21H5ZM14 3V8H19' }],
  ],
  note: [
    ['path', { d: 'M5 3H14L19 8V21H5ZM14 3V8H19M8 12H16M8 16H14' }],
  ],
  pdf: [
    ['path', { d: 'M4 10V3H14L20 9H14V3M20 20V21H4V20' }],
    ['path', { d: 'M3 17V12H6V14.5H3M10 17V12H12L14 14V15L12 17ZM18 17V12H21M18 14.5H20.5', 'stroke-width': '1.5' }],
  ],
  image: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ['circle', { cx: 8, cy: 9, r: 1 }],
    ['path', { d: 'M3 17L8 13L11 16L16 11L21 16' }],
  ],
  folder: [
    ['path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' }],
  ],
  'folder-open': [
    ['path', { d: 'M3 18V7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v2M3 18l3-7h16l-3 7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' }],
  ],
};

function defaultFileSvg(path) {
  const brand = brandIconSvg(diagramFamilyOfPath(path));
  if (brand) return brand;
  const mime = attachmentMime(path);
  if (mime === 'application/pdf') return lucideSvg('pdf', DEFAULT_FILE_ICONS);
  if (mime?.startsWith('image/')) return lucideSvg('image', DEFAULT_FILE_ICONS);
  return lucideSvg(/\.md$/i.test(path) ? 'note' : 'file', DEFAULT_FILE_ICONS);
}

function fileIconSpan() {
  const span = document.createElement('span');
  span.className = 'file-style-icon';
  span.setAttribute('aria-hidden', 'true');
  return span;
}

/** Élément d'icône pour l'arbre, ou null. Les icônes Lucide non chargées le sont en tâche de fond. */
export function fileIconNode(icon, onLoaded) {
  if (!icon) return null;
  const span = fileIconSpan();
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

/** Applique icône + couleur et renvoie, pour un repli de dossier, de quoi le mettre à jour sur place. */
export function applyFileStyle(button, style, onLoaded, { fallbackPath, folderExpanded, before = button.firstChild } = {}) {
  const color = cssColor(style.color);
  if (color) {
    button.style.setProperty('--file-style-color', color);
    button.classList.add('has-file-color');
  }
  let icon = fileIconNode(style.icon, onLoaded);
  let updateFolderIcon;
  // Une icône Lucide en cours de chargement laisse un span vide jusqu'au prochain rendu.
  if (!icon?.hasChildNodes()) {
    if (typeof folderExpanded === 'boolean') {
      const folderIcon = icon ??= fileIconSpan();
      updateFolderIcon = (expanded) =>
        folderIcon.replaceChildren(lucideSvg(expanded ? 'folder-open' : 'folder', DEFAULT_FILE_ICONS));
      updateFolderIcon(folderExpanded);
    } else if (fallbackPath) {
      icon ??= fileIconSpan();
      icon.appendChild(defaultFileSvg(fallbackPath));
    }
  }
  if (icon) button.insertBefore(icon, before);
  return updateFolderIcon;
}

export const EMOJI_CHOICES = [
  '📁', '📂', '🗂️', '📝', '📄', '📒', '📓', '📔', '📕', '📗', '📘', '📙', '📚', '🔖', '🏷️', '📌',
  '📎', '🖇️', '✏️', '🖊️', '🖋️', '📅', '🗓️', '⏰', '✅', '☑️', '❗', '❓', '⭐', '🌟', '💡', '🔥',
  '🚀', '🎯', '🏆', '🎉', '❤️', '💼', '🏠', '🏢', '🏫', '🏥', '🛒', '💰', '💳', '📈', '📉', '📊',
  '🧪', '🔬', '💻', '🖥️', '📱', '⌨️', '🖨️', '🛠️', '🔧', '⚙️', '🔒', '🔑', '🌍', '✈️', '🚗', '🚲',
  '🍎', '🍕', '☕', '🎵', '🎨', '📷', '🎬', '🎮', '⚽', '🏃', '🧘', '🌱', '🌸', '🐱', '🐶', '👤',
  '👥', '👪', '💬', '📧', '📞', '🧠', '📖', '🗃️', '🗄️', '🗑️', '♻️', '🔔', '🧩', '🧭', '🗺️', '⚖️',
];
