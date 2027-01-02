const SORT_KEYS = new Set(['name', 'date']);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export const sidebarSortKey = (value) => SORT_KEYS.has(value) ? value : 'name';

export function readSidebarPref(storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}

export function writeSidebarPref(storage, key, value) {
  try { storage.setItem(key, value); } catch { /* Session only. */ }
}

// Date: newest first by default. Keep the name tie-break ascending in either direction.
export function sortSidebarEntries(entries, sort, reversed, title) {
  const byName = (a, b) => collator.compare(title(a), title(b)) ||
    collator.compare(a.relativePath, b.relativePath);
  const stamp = (item) => Date.parse(item.modifiedAt) || 0;
  const direction = reversed ? -1 : 1;
  return [...entries].sort(sort === 'date'
    ? (a, b) => direction * (stamp(b) - stamp(a)) || byName(a, b)
    : (a, b) => direction * byName(a, b));
}

export function sidebarSortDirection(sort, reversed) {
  return (sort === 'date') !== reversed ? 'desc' : 'asc';
}

export function syncSidebarDirection(button, t, sort, reversed) {
  const direction = sidebarSortDirection(sort, reversed);
  const label = t(direction === 'asc' ? 'sidebarSortAscending' : 'sidebarSortDescending');
  button.title = label;
  button.setAttribute('aria-label', label);
  button.firstElementChild.textContent = direction === 'asc' ? '↑' : '↓';
}

export function nextSidebarTab(visible, current, key) {
  const index = visible.indexOf(current);
  if (index === -1) return undefined;
  if (key === 'Home') return visible[0];
  if (key === 'End') return visible.at(-1);
  if (key === 'ArrowRight') return visible[(index + 1) % visible.length];
  if (key === 'ArrowLeft') return visible[(index + visible.length - 1) % visible.length];
  return undefined;
}

export function bindSidebarRail(rail, activate) {
  rail.addEventListener('click', (event) => {
    const tab = event.target.closest('[role="tab"]');
    if (tab && !tab.hidden) activate(tab.dataset.view);
  });
  rail.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const tabs = [...rail.querySelectorAll('[role="tab"]:not([hidden])')];
    const next = nextSidebarTab(tabs, event.target, event.key);
    if (!next) return;
    event.preventDefault();
    activate(next.dataset.view);
    next.focus();
  });
}

// In a filtered tree, store temporary closures rather than rewriting the ordinary fold state.
export function setTreeBranch(folds, key, open, defaultOpen = false) {
  if (open === defaultOpen) folds.delete(key);
  else folds.add(key);
}

/** Construct a folder tree from relative paths, preserving item order in each branch. */
export function buildVaultTree(notes, physicalFolders = []) {
  const root = { name: '', path: '', folders: [], notes: [] };
  const index = new Map([['', root]]);
  const ensureFolder = (path) => {
    if (index.has(path)) return index.get(path);
    const parts = path.split('/');
    const name = parts.pop();
    const parent = ensureFolder(parts.join('/'));
    const folder = { name, path, folders: [], notes: [] };
    index.set(path, folder);
    parent.folders.push(folder);
    return folder;
  };
  for (const path of physicalFolders) ensureFolder(path);
  for (const note of notes) {
    const parts = note.relativePath.split('/');
    const folderPath = parts.slice(0, -1).join('/');
    (folderPath ? ensureFolder(folderPath) : root).notes.push(note);
  }
  return root;
}

export function countVaultTreeItems(node) {
  return node.notes.length + node.folders.reduce((n, f) => n + countVaultTreeItems(f), 0);
}
