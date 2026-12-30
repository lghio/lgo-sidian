let toastTimer = null;

export function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

export function formatDate(rfc3339) {
  if (!rfc3339) return '';
  const d = new Date(rfc3339);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatDateTime(rfc3339) {
  if (!rfc3339) return '';
  const d = new Date(rfc3339);
  if (Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `${date} ${time}`;
}

/** Notes « Attachment Sidecar » d'Obsidian (`image.png.sidecar.md`), masquées par défaut. */
export function isSidecarPath(path) {
  return typeof path === 'string' && path.toLowerCase().endsWith('.sidecar.md');
}

export const SHOW_SIDECAR_KEY = 'showSidecarFiles';

/** Retire les notes sidecar d'une liste de notes `{ relativePath }`, sauf si `show` est vrai. */
export function filterSidecarNotes(notes, show = false) {
  if (show || !Array.isArray(notes)) return notes;
  return notes.filter((note) => !isSidecarPath(note?.relativePath));
}

export function decodeWikiTarget(href) {
  if (!href.startsWith('vault-note:')) return null;
  try {
    return decodeURIComponent(href.slice('vault-note:'.length));
  } catch {
    return href.slice('vault-note:'.length);
  }
}

export function parseStoredStringArray(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Affiche le badge de version dans un élément (textContent uniquement).
 * Renvoie true si le badge a pu être rempli ; en cas d'info absente ou
 * invalide l'élément reste masqué (échec non bloquant).
 */
export function applyAppVersion(element, info) {
  if (!element) return false;
  const version = typeof info?.version === 'string' ? info.version.trim() : '';
  if (!version) return false;
  element.textContent = /^v/i.test(version) ? version : `v${version}`;
  element.hidden = false;
  return true;
}

export async function ensureNoteSaved({ isDirty, saveCurrent }) {
  if (!isDirty()) return true;
  try {
    const saved = await saveCurrent();
    return saved === true && !isDirty();
  } catch {
    return false;
  }
}
