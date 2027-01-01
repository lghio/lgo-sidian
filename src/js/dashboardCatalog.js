// Presentation categories can be finer than the transport's `kind`. A category
// is not an opening capability: only kind=note or kind=attachment can open.
const extensions = {
  images: 'avif bmp gif heic heif ico jpeg jpg jxl png svg tif tiff webp',
  audio: 'aac aif aiff flac m4a mid midi mp3 oga ogg opus wav wma',
  video: '3gp avi m4v mkv mov mp4 mpeg mpg ogv webm wmv',
  pdf: 'pdf',
  canvas: 'canvas',
  bases: 'base',
};
const categoryByExtension = new Map(Object.entries(extensions)
  .flatMap(([category, list]) => list.split(' ').map((ext) => [ext, category])));

export const DASHBOARD_CATEGORIES = [
  'markdown', 'images', 'audio', 'video', 'pdf', 'diagrams', 'canvas', 'bases', 'other',
];
export const DASHBOARD_PAGE_SIZE = 25;

const fold = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const tagKey = (tag) => tag.replace(/^#/, '').normalize('NFC').toLowerCase();
const parseTags = (text) => [...new Set(text.split(/[\s,]+/u).map(tagKey).filter(Boolean))];
const parseTimestamp = (value) => value ? Date.parse(value) : NaN;
const pathOrder = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function categoryOf(file) {
  if (file.kind === 'note') return 'markdown';
  if (file.kind === 'diagram') return 'diagrams';
  const extension = file.name.lastIndexOf('.');
  return extension > 0 ? categoryByExtension.get(file.name.slice(extension + 1).toLowerCase()) ?? 'other' : 'other';
}

/** Notes et pièces jointes ; diagrammes natifs seulement si le module Diagrammes est actif. */
export function canOpenDashboardFile(file, options) {
  const diagrams = typeof options === 'object' && options !== null && options.diagrams === true;
  return file.kind === 'note' || file.kind === 'attachment' || (diagrams && file.kind === 'diagram');
}

export function prepareDashboardCatalog({ folders, files }) {
  const counts = Object.fromEntries(DASHBOARD_CATEGORIES.map((category) => [category, 0]));
  const byPath = new Map();
  const bookmarkAliases = new Map();
  const entries = files.map((file) => {
    const category = categoryOf(file);
    counts[category] += 1;
    const entry = {
      file,
      category,
      searchText: fold(`${file.name}\n${file.relativePath}`),
      tags: new Set(file.tags.map(tagKey)),
      modifiedAt: parseTimestamp(file.modifiedAt),
      createdAt: parseTimestamp(file.createdAt),
    };
    byPath.set(file.relativePath, entry);
    if (file.kind === 'note') {
      const key = file.relativePath.toLowerCase();
      // Only use a case-insensitive fallback if it is unambiguous.
      bookmarkAliases.set(key, bookmarkAliases.has(key) ? null : entry);
    }
    return entry;
  });
  return { entries, counts, byPath, bookmarkAliases, folderCount: folders.filter(Boolean).length };
}

/** Reconcile parent-provided paths in their supplied order, ignoring missing files. */
export function dashboardShortcuts(catalog, paths, bookmarks = false) {
  const found = new Set();
  for (const raw of paths) {
    const path = raw.replace(/\\/g, '/');
    const entry = catalog.byPath.get(path) ?? (bookmarks ? catalog.bookmarkAliases.get(path.toLowerCase()) : null);
    if (entry) found.add(entry);
  }
  return found;
}

// Date controls describe local calendar days, just like the displayed dates.
function localDay(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function invalidDashboardDateRange({ dateFrom, dateTo }) {
  return Boolean(dateFrom && dateTo && dateFrom > dateTo);
}

function matchProperties(properties, name, value) {
  return Object.entries(properties).some(([key, data]) =>
    (!name || fold(key) === name) &&
    (!value || fold(typeof data === 'string' ? data : JSON.stringify(data)).includes(value)));
}

export function filterDashboard(catalog, {
  query = '', category = '', source = '', includeTags = '', excludeTags = '',
  dateField = 'modifiedAt', dateFrom = '', dateTo = '', propertyName = '', propertyValue = '',
} = {}, shortcuts = {}) {
  if (invalidDashboardDateRange({ dateFrom, dateTo })) return [];
  const terms = fold(query.replace(/\\/g, '/')).trim().split(/\s+/u).filter(Boolean);
  const include = parseTags(includeTags);
  const exclude = parseTags(excludeTags);
  const name = fold(propertyName.trim());
  const value = fold(propertyValue.trim());
  const subset = source && shortcuts[source];
  return catalog.entries.filter((entry) => {
    if ((source && !subset?.has(entry)) || (category && entry.category !== category)) return false;
    if (!terms.every((term) => entry.searchText.includes(term))) return false;
    if (!include.every((tag) => entry.tags.has(tag)) || exclude.some((tag) => entry.tags.has(tag))) return false;
    if (dateFrom || dateTo) {
      const day = localDay(dateField === 'createdAt' ? entry.createdAt : entry.modifiedAt);
      if (!day || (dateFrom && day < dateFrom) || (dateTo && day > dateTo)) return false;
    }
    return (!name && !value) || matchProperties(entry.file.properties, name, value);
  });
}

export function sortDashboard(entries, field, direction, collator) {
  const compareText = (a, b) => collator.compare(a, b);
  const comparePath = (a, b) =>
    compareText(a.file.relativePath, b.file.relativePath) || pathOrder(a.file.relativePath, b.file.relativePath);
  const order = direction === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    let delta;
    if (field === 'modifiedAt' || field === 'createdAt') {
      const left = a[field];
      const right = b[field];
      // Unknown creation dates come last, regardless of sort direction.
      if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : comparePath(a, b);
      if (!Number.isFinite(right)) return -1;
      delta = left - right;
    } else if (field === 'name' || field === 'relativePath') {
      delta = compareText(a.file[field], b.file[field]);
    } else {
      delta = a.file[field] - b.file[field];
    }
    return delta * order || comparePath(a, b);
  });
}

export function dashboardPage(entries, requestedPage) {
  const pageCount = Math.max(1, Math.ceil(entries.length / DASHBOARD_PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, requestedPage));
  const start = (page - 1) * DASHBOARD_PAGE_SIZE;
  return { page, pageCount, start, entries: entries.slice(start, start + DASHBOARD_PAGE_SIZE) };
}
