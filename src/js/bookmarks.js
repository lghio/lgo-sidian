// Helpers purs pour les favoris (bookmarks) : testables sous Node sans DOM.
// Les chemins sont toujours normalisés en '/' pour comparaison et stockage.

function normalizePath(path) {
  return typeof path === 'string' ? path.replace(/\\/g, '/') : '';
}

function isValidBookmarkPath(path) {
  if (!path || path.startsWith('/') || path.includes(':') ) return false;
  if (path.split('/').some((part) => part === '..' || part === '')) return false;
  return path.toLowerCase().endsWith('.md');
}

/** Normalise une liste brute : chemins valides, triés, dédupliqués (casse ignorée). */
export function normalizeBookmarkList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const path = normalizePath(item);
    if (!isValidBookmarkPath(path)) continue;
    const key = path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** Appartenance à la liste, comparaison insensible à la casse. */
export function isBookmarked(list, relativePath) {
  const target = normalizePath(relativePath).toLowerCase();
  return Array.isArray(list) && list.some((p) => normalizePath(p).toLowerCase() === target);
}

/** Bascule un chemin dans la liste (ajout ou retrait) et renvoie la liste normalisée. */
export function toggleBookmarkInList(list, relativePath) {
  const path = normalizePath(relativePath);
  const current = normalizeBookmarkList(list);
  if (isBookmarked(current, path)) {
    return current.filter((p) => p.toLowerCase() !== path.toLowerCase());
  }
  return normalizeBookmarkList([...current, path]);
}

/** Notes du vault présentes dans les favoris, dans l'ordre de `notes`. */
export function bookmarkedNotes(notes, bookmarks) {
  if (!Array.isArray(notes)) return [];
  return notes.filter((note) => isBookmarked(bookmarks, note?.relativePath));
}
