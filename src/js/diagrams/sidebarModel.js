// Logique pure de la vue latérale « Diagrammes » (aucun DOM, testée sous Node).
// Le catalogue vient du cœur Rust (`list_diagram_catalog`) : un item par fichier
// diagramme et un item par note contenant au moins un bloc ```mermaid.
import { DIAGRAM_SUFFIXES as SUFFIXES, diagramFileKind } from './paths.js';
import { sortSidebarEntries } from '../sidebarControls.js';

export { diagramFileKind };

export const DIAGRAM_FAMILIES = Object.freeze(['mermaid', 'drawio', 'excalidraw']);
export const DIAGRAM_LAYOUTS = Object.freeze(['gallery', 'list', 'tree']);
export const DIAGRAM_SORTS = Object.freeze(['name', 'date']);

const FAMILY = Object.freeze({
  excalidraw: 'excalidraw', excalidrawMd: 'excalidraw',
  drawio: 'drawio', drawioSvg: 'drawio', drawioPng: 'drawio',
  mermaid: 'mermaid',
});

export const diagramFamily = (kind) => FAMILY[kind] ?? null;

/** Fichiers natifs gérés par les commandes diagrammes (renommer, corbeille, révéler). */
export const isDiagramFileKind = (kind) => ['excalidraw', 'drawio', 'drawioSvg', 'drawioPng'].includes(kind);

/** Notes ouvertes dans l'éditeur (vue dessin `.excalidraw.md`, note Mermaid). */
export const isNoteKind = (kind) => kind === 'excalidrawMd' || kind === 'mermaid';

/**
 * Cible de « Révéler dans la vue Fichiers » : l'arborescence liste les notes
 * et les pièces jointes (`.drawio.svg`/`.drawio.png`), pas les diagrammes natifs.
 */
export function diagramRevealTarget(entry) {
  if (isNoteKind(entry?.kind)) return { path: entry.relativePath, attachment: false };
  if (entry?.kind === 'drawioSvg' || entry?.kind === 'drawioPng') return { path: entry.relativePath, attachment: true };
  return null;
}

/**
 * Entrées valides du catalogue : le type annoncé doit correspondre au nom
 * (défense en profondeur ; un serveur plus ancien sans `kind` est toléré).
 */
export function normalizeCatalog(entries) {
  const seen = new Set();
  const result = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const path = typeof entry?.relativePath === 'string' ? entry.relativePath : '';
    if (!path || seen.has(path)) continue;
    const byName = diagramFileKind(path);
    const kind = entry.kind === 'mermaid'
      ? (/\.md$/i.test(path) && !byName && !/\.sidecar\.md$/i.test(path) ? 'mermaid' : null)
      : (entry.kind ?? byName) === byName ? byName : null;
    if (!kind) continue;
    seen.add(path);
    result.push({
      relativePath: path,
      kind,
      family: diagramFamily(kind),
      modifiedAt: typeof entry.modifiedAt === 'string' ? entry.modifiedAt : '',
      referenceCount: Number.isInteger(entry.referenceCount) ? entry.referenceCount : null,
      mermaidBlocks: kind === 'mermaid' ? Math.max(1, Number(entry.mermaidBlocks) || 1) : 0,
      mermaidLine: kind === 'mermaid' ? Math.max(1, Number(entry.mermaidLine) || 1) : 0,
    });
  }
  return result;
}

const baseName = (path) => path.split('/').at(-1);
export const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Nom affiché : sans le suffixe de type (`Flux.drawio.svg` → `Flux`). */
export function diagramTitle(entry) {
  const name = baseName(entry.relativePath);
  const lower = name.toLowerCase();
  const suffix = entry.kind === 'mermaid' ? '.md' : SUFFIXES.find(([end]) => lower.endsWith(end))?.[0];
  return suffix && lower.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

/** Filtre texte (#noteFilter, chemin complet, insensible à la casse) + puces de familles. */
export function filterCatalog(entries, { query = '', families = DIAGRAM_FAMILIES } = {}) {
  const q = String(query).trim().toLowerCase();
  const enabled = new Set(families);
  return entries.filter((entry) => enabled.has(entry.family) &&
    (!q || entry.relativePath.toLowerCase().includes(q)));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Tri par nom (naturel) ou par date de modification (récent d'abord, puis nom). */
export function sortCatalog(entries, sort = 'name', reversed = false) {
  return sortSidebarEntries(entries, sort, reversed, diagramTitle);
}

/** Groupes par dossier (racine d'abord), l'ordre des items est conservé. */
export function groupByFolder(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const folder = folderOf(entry.relativePath);
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(entry);
  }
  return [...groups.keys()]
    .sort((a, b) => (a === '' ? -1 : b === '' ? 1 : collator.compare(a, b)))
    .map((folder) => ({ folder, items: groups.get(folder) }));
}

/** Arborescence : { folders: [{ name, path, folders, items }], items }, dossiers triés. */
export function buildDiagramTree(entries) {
  const root = { name: '', path: '', folders: new Map(), items: [] };
  for (const entry of entries) {
    let node = root;
    const parts = entry.relativePath.split('/').slice(0, -1);
    for (const [index, name] of parts.entries()) {
      if (!node.folders.has(name)) {
        node.folders.set(name, { name, path: parts.slice(0, index + 1).join('/'), folders: new Map(), items: [] });
      }
      node = node.folders.get(name);
    }
    node.items.push(entry);
  }
  const finish = (node) => ({
    name: node.name,
    path: node.path,
    folders: [...node.folders.values()].sort((a, b) => collator.compare(a.name, b.name)).map(finish),
    items: node.items,
  });
  return finish(root);
}

export const countTreeItems = (node) =>
  node.items.length + node.folders.reduce((sum, folder) => sum + countTreeItems(folder), 0);

/**
 * Source de la miniature, sans jamais charger un moteur Excalidraw/draw.io :
 * - `.excalidraw` / `.excalidraw.md` → export voisin `.excalidraw.svg|png` ;
 * - `.drawio.svg|png` → le fichier lui-même ; `.drawio` → export voisin `.drawio.svg|png` ;
 * - Mermaid → rendu du premier bloc ; sinon icône de repli par famille.
 * `files` : Map chemin → modifiedAt des pièces jointes connues (images du vault).
 * `key` change avec la date du diagramme ET de l'image : le cache est invalidé.
 */
export function thumbnailSource(entry, files = new Map()) {
  const own = `${entry.relativePath}\u0000${entry.modifiedAt}`;
  if (entry.kind === 'mermaid') {
    return { type: 'mermaid', path: entry.relativePath, line: entry.mermaidLine, key: `mermaid\u0000${own}` };
  }
  if (entry.kind === 'drawioSvg' || entry.kind === 'drawioPng') {
    return { type: 'image', path: entry.relativePath, key: `image\u0000${own}` };
  }
  const base = entry.kind === 'excalidrawMd' ? entry.relativePath.slice(0, -3) : entry.relativePath;
  for (const candidate of [`${base}.svg`, `${base}.png`]) {
    if (files.has(candidate)) {
      return { type: 'image', path: candidate, key: `image\u0000${candidate}\u0000${files.get(candidate)}\u0000${own}` };
    }
  }
  return { type: 'icon', family: entry.family, key: `icon\u0000${entry.family}` };
}

/**
 * Source du bloc Mermaid qui commence à la ligne `line` (1-based, ligne de la
 * clôture ouvrante), y compris dans une citation ou une liste. Null si absent.
 */
export function extractMermaidBlock(content, line) {
  const lines = String(content ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const start = lines[Math.trunc(line) - 1];
  if (start === undefined) return null;
  const open = /^((?:[ \t]*>[ \t]?)*)([ \t]*)(`{3,}|~{3,})[ \t]*mermaid(?:[ \t]|$)/i.exec(start);
  if (!open) return null;
  const [, quote, indent, fence] = open;
  const quoteDepth = (quote.match(/>/g) || []).length;
  const stripQuote = (text) => {
    let rest = text;
    for (let i = 0; i < quoteDepth; i += 1) {
      const match = /^[ \t]*>[ \t]?/.exec(rest);
      if (!match) return null;
      rest = rest.slice(match[0].length);
    }
    return rest;
  };
  const body = [];
  for (const raw of lines.slice(Math.trunc(line))) {
    const text = stripQuote(raw);
    if (text === null) break;
    const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(text);
    if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
    // CommonMark : seule l'indentation de la clôture ouvrante est retirée du contenu.
    const lead = /^[ \t]*/.exec(text)[0].length;
    body.push(text.slice(Math.min(lead, indent.length)));
  }
  const source = body.join('\n').trim();
  return source || null;
}

const noteTarget = (path) => path.replace(/\.md$/i, '');
// Notes Mermaid : lien de note sans `.md`. `.excalidraw.md` garde son nom complet
// (la forme courte `.excalidraw` serait prise pour un diagramme natif par l'éditeur).
const linkTarget = (entry) => (entry.kind === 'mermaid' ? noteTarget(entry.relativePath) : entry.relativePath);

/** Glisser vers l'éditeur : `![[chemin]]` (aperçu) ; note Mermaid : `[[note]]`. */
export function diagramDragText(entry) {
  return entry.kind === 'mermaid' ? `[[${linkTarget(entry)}]]` : `![[${linkTarget(entry)}]]`;
}

/** Type MIME du glisser « bloc » : l'éditeur insère le texte sur sa propre ligne. */
export const BLOCK_DROP_MIME = 'application/x-lgo-sidian-block';

/**
 * Insertion d'un lien sur sa propre ligne à partir de la ligne visée par le dépôt :
 * ligne vide → remplacée ; début de ligne → avant ; sinon → après la ligne.
 * Renvoie { from, to, insert, cursor } (positions dans le document).
 */
export function ownLineInsertion({ from, to, text }, pos, insert) {
  if (!text.trim()) return { from, to, insert, cursor: from + insert.length };
  if (pos <= from) return { from, to: from, insert: `${insert}\n`, cursor: from + insert.length };
  return { from: to, to, insert: `\n${insert}`, cursor: to + 1 + insert.length };
}

/** « Copier le lien » : lien wiki Obsidian (sans `.md` pour les notes). */
export function diagramLinkText(entry) {
  return `[[${linkTarget(entry)}]]`;
}

/** Extension conservée lors d'un renommage (`.drawio.svg` reste `.drawio.svg`). */
export function diagramRenameSuffix(entry) {
  const lower = entry.relativePath.toLowerCase();
  const suffix = entry.kind === 'mermaid' ? '.md' : SUFFIXES.find(([end]) => lower.endsWith(end))?.[0] ?? '';
  return entry.relativePath.slice(entry.relativePath.length - suffix.length);
}

/** Chemin libre proposé pour « + » : `Dossier/Base.ext`, puis `Base 1.ext`, `Base 2.ext`… */
export function suggestDiagramPath(existing, { folder = '', base = 'Diagram', format = 'excalidraw' } = {}) {
  const taken = new Set([...existing].map((path) => String(path).toLowerCase()));
  const prefix = folder ? `${folder}/` : '';
  for (let index = 0; index < 10_000; index += 1) {
    const path = `${prefix}${base}${index ? ` ${index}` : ''}.${format}`;
    if (!taken.has(path.toLowerCase())) return path;
  }
  return `${prefix}${base}-${Date.now()}.${format}`;
}

/** Préférences persistées (localStorage) : valeurs inconnues → défauts. */
export function readDiagramViewPrefs(storage) {
  const get = (key) => { try { return storage?.getItem(key); } catch { return null; } };
  const layout = get('diagramView.layout');
  const sort = get('diagramView.sort');
  let families = DIAGRAM_FAMILIES;
  try {
    const parsed = JSON.parse(get('diagramView.families'));
    if (Array.isArray(parsed)) families = DIAGRAM_FAMILIES.filter((family) => parsed.includes(family));
  } catch { /* défaut */ }
  return {
    layout: DIAGRAM_LAYOUTS.includes(layout) ? layout : 'gallery',
    sort: DIAGRAM_SORTS.includes(sort) ? sort : 'name',
    families,
  };
}

export function writeDiagramViewPrefs(storage, { layout, sort, families }) {
  try {
    storage?.setItem('diagramView.layout', layout);
    storage?.setItem('diagramView.sort', sort);
    storage?.setItem('diagramView.families', JSON.stringify(families));
  } catch { /* stockage indisponible : préférences de session seulement */ }
}

/** Chemins d'événements du watcher qui concernent la vue (diagrammes, notes, exports). */
export function touchesDiagramView(paths) {
  return [...paths].some((path) => diagramFileKind(path) || /\.(md|svg|png)$/i.test(path));
}

/** Tous les chemins sont des diagrammes natifs : la liste des notes n'a pas à être relue. */
export function onlyNativeDiagrams(paths) {
  const list = [...paths];
  return list.length > 0 && list.every((path) => ['excalidraw', 'drawio'].includes(diagramFileKind(path)));
}
