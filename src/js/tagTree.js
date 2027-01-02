// Arborescence de tags : fonctions pures (aucun accès DOM ni réseau).
// Les nœuds de configuration ont la forme { id, label, tag, children }, où tag
// contient un ou plusieurs tags séparés par des virgules. Les nœuds résolus
// ajoutent { count, notes: [{ relativePath, name }] }.
// Chaque opération renvoie un NOUVEAU tableau, ou le même si elle est sans effet.

export const TAG_TREE_VERSION = 1;
export const MAX_TREE_DEPTH = 8;
export const MAX_TREE_NODES = 500;
export const MAX_LABEL_CHARS = 120;
export const MAX_TAG_CHARS = 200;

// Même définition que le cœur Rust (tasks/extract.rs `TAG_FORBIDDEN_CHARS`).
const TAG_FORBIDDEN = ' !@#$%^&*(),.?":{}|<>';

export const TAG_TREE_ERROR_KEYS = {
  tag_tree_corrupt: 'tagTreeCorrupt',
  invalid_tag_tree: 'tagTreeInvalid',
  tag_tree_unavailable: 'tagTreeUnavailable',
  tags_unavailable: 'tagTreeUnavailable',
};

/** Tag saisi → forme canonique (minuscules, sans `#`), ou '' s'il est invalide. */
export function normalizeTag(raw) {
  const trimmed = String(raw ?? '').trim();
  const tag = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).toLowerCase();
  if (!tag || [...tag].length > MAX_TAG_CHARS) return '';
  for (const ch of tag) {
    if (/\s/u.test(ch) || TAG_FORBIDDEN.includes(ch)) return '';
  }
  return tag;
}

export function normalizeTagQuery(raw) {
  const tags = new Set();
  for (const group of raw.split(',')) {
    for (const part of group.trim().split(/\s+/u)) {
      const tag = normalizeTag(part);
      if (!tag) return '';
      tags.add(tag);
    }
  }
  const query = [...tags].join(',');
  return [...query].length <= MAX_TAG_CHARS ? query : '';
}

export function formatTagQuery(query) {
  return query.split(',').map((tag) => `#${tag}`).join(', ');
}

/** Libellé rogné et valide, ou '' (vide, trop long, caractères de contrôle). */
export function normalizeLabel(raw) {
  const label = String(raw ?? '').trim();
  // eslint-disable-next-line no-control-regex
  if (!label || [...label].length > MAX_LABEL_CHARS || /[\u0000-\u001f\u007f-\u009f]/u.test(label)) return '';
  return label;
}

/** Identifiant de nœud `[A-Za-z0-9_-]{1,64}` absent de `existing`. */
export function newNodeId(existing = new Set(), random = Math.random) {
  for (;;) {
    const id = `n${Date.now().toString(36)}${Math.floor(random() * 1e9).toString(36)}`.slice(0, 64);
    if (!existing.has(id)) return id;
  }
}

export function collectIds(nodes, out = new Set()) {
  for (const node of nodes) {
    out.add(node.id);
    collectIds(node.children || [], out);
  }
  return out;
}

export function countNodes(nodes) {
  return nodes.reduce((n, node) => n + 1 + countNodes(node.children || []), 0);
}

/** Hauteur d'un sous-arbre (1 pour une feuille). */
function height(node) {
  return 1 + Math.max(0, ...(node.children || []).map(height));
}

/** Localise un nœud : { list (tableau frère), index, depth (1 = racine), parentPath }. */
export function locate(nodes, id, depth = 1, path = []) {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node.id === id) return { list: nodes, index, depth, path: [...path, index] };
    const found = locate(node.children || [], id, depth + 1, [...path, index]);
    if (found) return found;
  }
  return null;
}

// Remplace le tableau frère désigné par `path` (indices des ancêtres) par `fn(list)`.
function updateList(nodes, parentPath, fn) {
  if (!parentPath.length) return fn(nodes);
  const [head, ...rest] = parentPath;
  return nodes.map((node, i) => (i === head
    ? { ...node, children: updateList(node.children || [], rest, fn) }
    : node));
}

/** Ajoute un nœud à la fin de la racine (ou des enfants de `parentId`). */
export function addNode(nodes, node, parentId = null) {
  const entry = { id: node.id, label: node.label, tag: node.tag, children: [] };
  if (countNodes(nodes) >= MAX_TREE_NODES) return nodes;
  if (parentId == null) return [...nodes, entry];
  const parent = locate(nodes, parentId);
  if (!parent || parent.depth >= MAX_TREE_DEPTH) return nodes;
  return updateList(nodes, parent.path.slice(0, -1), (list) => list.map((n) => (n.id === parentId
    ? { ...n, children: [...(n.children || []), entry] }
    : n)));
}

export function renameNode(nodes, id, label) {
  const clean = normalizeLabel(label);
  const found = locate(nodes, id);
  if (!clean || !found || found.list[found.index].label === clean) return nodes;
  return updateList(nodes, found.path.slice(0, -1), (list) =>
    list.map((n) => (n.id === id ? { ...n, label: clean } : n)));
}

/** Supprime un nœud ; ses enfants prennent sa place (aucune note n'est touchée). */
export function removeNode(nodes, id) {
  const found = locate(nodes, id);
  if (!found) return nodes;
  return updateList(nodes, found.path.slice(0, -1), (list) => {
    const next = [...list];
    next.splice(found.index, 1, ...(list[found.index].children || []));
    return next;
  });
}

/** Déplace parmi ses frères (delta -1 = monter, +1 = descendre). */
export function moveNode(nodes, id, delta) {
  const found = locate(nodes, id);
  if (!found) return nodes;
  const target = found.index + delta;
  if (target < 0 || target >= found.list.length) return nodes;
  return updateList(nodes, found.path.slice(0, -1), (list) => {
    const next = [...list];
    const [moved] = next.splice(found.index, 1);
    next.splice(target, 0, moved);
    return next;
  });
}

export function canIndent(nodes, id, maxDepth = MAX_TREE_DEPTH) {
  const found = locate(nodes, id);
  return Boolean(found && found.index > 0 && found.depth + height(found.list[found.index]) <= maxDepth);
}

/** Devient le dernier enfant du frère précédent (profondeur bornée). */
export function indentNode(nodes, id, maxDepth = MAX_TREE_DEPTH) {
  if (!canIndent(nodes, id, maxDepth)) return nodes;
  const found = locate(nodes, id);
  return updateList(nodes, found.path.slice(0, -1), (list) => {
    const node = list[found.index];
    const previous = list[found.index - 1];
    const next = [...list];
    next.splice(found.index - 1, 2, { ...previous, children: [...(previous.children || []), node] });
    return next;
  });
}

/** Remonte d'un niveau, juste après son ancien parent. */
export function outdentNode(nodes, id) {
  const found = locate(nodes, id);
  if (!found || found.depth === 1) return nodes;
  const parentPath = found.path.slice(0, -1);
  const node = found.list[found.index];
  return updateList(nodes, parentPath.slice(0, -1), (list) => {
    const parentIndex = parentPath[parentPath.length - 1];
    const parent = list[parentIndex];
    const next = [...list];
    next.splice(parentIndex, 1,
      { ...parent, children: parent.children.filter((child) => child.id !== id) },
      node);
    return next;
  });
}

/** Arbre résolu → configuration enregistrable `{ version, nodes }`. */
export function toConfig(nodes) {
  const strip = (list) => (list || []).map((node) => ({
    id: node.id,
    label: node.label,
    tag: node.tag,
    children: strip(node.children),
  }));
  return { version: TAG_TREE_VERSION, nodes: strip(nodes) };
}

/**
 * Filtre de la barre latérale. Un nœud dont le libellé ou le tag contient la
 * requête garde toutes ses notes ; sinon seules les notes dont le chemin la
 * contient sont gardées. Un nœud reste visible s'il garde une note ou un enfant.
 */
export function filterTagTree(nodes, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return nodes;
  const tags = normalizeTagQuery(q) || q.replace(/^#/, '');
  const walk = (list) => {
    const out = [];
    for (const node of list || []) {
      const matches = node.label.toLowerCase().includes(q) || node.tag.includes(tags);
      const notes = matches
        ? node.notes || []
        : (node.notes || []).filter((note) => note.relativePath.toLowerCase().includes(q));
      const children = walk(node.children);
      if (matches || notes.length || children.length) out.push({ ...node, notes, children });
    }
    return out;
  };
  return walk(nodes);
}

/** Code stable d'une erreur IPC (chaîne) ou HTTP (`err.code`). */
export function errorCode(error) {
  if (error && typeof error === 'object' && error.code) return String(error.code);
  const text = String(error?.message ?? error ?? '');
  return Object.keys(TAG_TREE_ERROR_KEYS).find((code) => text.includes(code)) || '';
}

export function errorKey(error) {
  return TAG_TREE_ERROR_KEYS[errorCode(error)] || 'tagTreeUnavailable';
}
