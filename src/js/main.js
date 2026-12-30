import { open } from '@tauri-apps/plugin-dialog';
import {
  IS_TAURI, getWebToken, setWebToken,
  createDefaultVault, createNote, deleteNote, getAppInfo,
  listNotes, loadPreferences, openServerVault, openVault, readNote, readDiagram,
  renderMarkdown, saveNote, savePreferences, searchNotes, reindexVault, createDiagram,
  listBookmarks, toggleBookmark, queryTasks, getBacklinks, subscribeVaultEvents,
  setMenuState, subscribeMenuActions, quitApp,
  listFolders, moveNote, createFolder, listDashboard,
  listTags, getTagTree, saveTagTree,
  listAttachments, readAttachment, listGalleryImages,
} from './transport.js';
import { createTagTreeView } from './tagTreeView.js';
import {
  normalizeBookmarkList, isBookmarked, bookmarkedNotes,
} from './bookmarks.js';
import { getLanguage, setLanguage, t } from './i18n.js';
import { MODES, modeLabelKey, normalizeMode, nextMode } from './modes.js';
import { createEditor } from './editor.js';
import {
  applyAppVersion, decodeWikiTarget, filterSidecarNotes, formatDate, formatDateTime,
  parseStoredStringArray, showToast, SHOW_SIDECAR_KEY,
} from './utils.js';
import { initSidebar, renderMarkdownNoteCount, SIDEBAR_STORAGE_KEY } from './sidebar.js';
import { initSearch } from './search.js';
import { initTasks } from './tasks.js';
import { selectFileSafely, navigateToNoteLine } from './noteSelection.js';
import { changeVaultSafely } from './vaultTransition.js';
import { createUpdaterController } from './updater.js';
import { initBacklinks } from './backlinks.js';
import { initQuickSwitcher } from './quickSwitcher.js';
import { commandForEvent } from './shortcuts.js';
import { batchVaultEvents, reconcileWatchedNote } from './vaultWatcher.js';
import { createMenuStateSync, nativeActionCommand, quitSafely } from './nativeMenu.js';
import { memoizeEmbedRenderer, translateEmbedErrors } from './embeds.js';
import { errorKey, initDiagrams } from './diagrams/dialog.js';
import { initInlineDiagram } from './diagrams/inlineDiagram.js';
import { loadDiagramEngine } from './diagrams/engines.js';
import { createEmbeddedDiagram, newDiagramPath } from './diagrams/insertDiagram.js';
import {
  createDiagramPreviewLoader, createExcalidrawMarkdownPreviewLoader,
  hydrateDiagramPreviews, hydrateExcalidrawMarkdownPreviews,
  prepareExcalidrawNotePreview, hydrateExcalidrawNotePreview,
} from './diagrams/previews.js';
import { decodeDiagramLink } from './diagrams/paths.js';
import { filterFolders, initMovePicker, moveNoteSafely } from './moveNote.js';
import { attachmentMime, initAttachmentViewer, matchesAttachment } from './attachments.js';
import { createGalleryHydrator, initGalleryLightbox } from './gallery.js';
import { initSettings } from './settings.js';
import { createBuiltinModules } from './builtinModules.js';
import { copyMarkdownAsHtml } from './copyAsHtml.js';
import { createDashboard } from './dashboard.js';
import { createFileContextMenu, opensInNewTab } from './fileContextMenu.js';
import { externalMarkdownLink } from './externalLink.js';
import { createSpellcheckSettings } from './spellcheckSettings.js';
import '../css/dashboard.css';
import '../css/fileWorkspace.css';
import '../css/tagTreeView.css';

const $ = (id) => document.getElementById(id);
const drawingButtons = document.querySelectorAll('.format-bar button[data-create-diagram]');
const modules = createBuiltinModules();
const spelling = createSpellcheckSettings();
const diagramsEnabled = () => modules.isEnabled('diagrams');

const state = {
  notes: [],
  attachments: [],
  folders: [],
  revealedFolder: '',
  attachment: null,
  current: null, // { relativePath, content, modifiedAt, revision }
  dirty: false,
  vaultTransition: false,
  quitting: false,
  moving: false,
  noteMissing: false,
  vaultEpoch: 0,
  rootPath: '',
  mode: normalizeMode(localStorage.getItem('editorMode')),
  defaultMode: normalizeMode(localStorage.getItem('editorMode')),
  dashboard: false,
  tabs: [],
  activeTab: null,
  recentOpened: [],
  saveTimer: null,
  previewTimer: null,
  filter: '',
  view: ['files', 'recent', 'bookmarks', 'tags'].includes(localStorage.getItem('sidebarView'))
    ? localStorage.getItem('sidebarView')
    : 'files',
  bookmarks: [],
  showSidecar: localStorage.getItem(SHOW_SIDECAR_KEY) === 'true',
};

// Notes proposées dans les listes (arbre, récents, favoris, compteur, Ctrl+P, `[[`) :
// les notes sidecar d'Obsidian sont masquées par défaut, jamais modifiées sur disque.
const listedNotes = () => filterSidecarNotes(state.notes, state.showSidecar);

const RECENT_LIMIT = 20;

// Galeries `img-gallery` (aperçu et Live Preview) : un seul hydrateur pour borner
// les lectures concurrentes et révoquer les URL blob des galeries remplacées.
let galleryLightbox;
const galleries = createGalleryHydrator({
  listImages: (folder) => listGalleryImages(folder, state.rootPath),
  readImage: (path) => readAttachment(path, state.rootPath),
  isEnabled: () => modules.isEnabled('galleries'),
  onOpen: (image, blob) => { if (!isLocked() && !hasModal()) galleryLightbox?.open(image, blob); },
});

let syncingScroll = false;
let searchController = null;
let attachmentViewer;
let tasksController = null;
let updaterController = null;
let diagrams = null;
let inlineDiagram;
let creatingDrawing = false;
let switcher = null;
let settings;
let backlinks = null;
let watcher = null;
let embedContext;
let selectToken = 0;
let editRevision = 0;
let listToken = 0;
let attachmentListToken = 0;
let folderListToken = 0;
let tabId = 0;
let previewRestore;
let previewToken = 0;
let pendingSelection;
let pendingSave;
let pendingCrud = 0;
let bookmarkToken = 0;
let statusKey = 'noNote';
let statusClass = '';
const syncMenu = createMenuStateSync(setMenuState);
const isLocked = () => state.vaultTransition || state.quitting || state.moving;
const contextMenu = createFileContextMenu($('fileContextMenu'), t, () => !isLocked() && !hasModal());
const dashboard = createDashboard({
  panel: $('dashboard-panel'), listDashboard, getLang: getLanguage,
  onOpen: (file, newTab) => void activateFile(file.relativePath, file.kind, { newTab }),
});

// Vue « Tags » : arborescence configurable (fichier .lgo-sidian/tag-tree.json).
// Les notes sont listées à plat sous chaque nœud ; un clic ouvre la note.
const tagTreeView = createTagTreeView({
  getTagTree,
  saveTagTree,
  listTags,
  getRoot: () => state.rootPath,
  isLocked,
  renderNote: (note) => {
    const meta = state.notes.find((n) => n.relativePath === note.relativePath) || note;
    const folder = note.relativePath.split('/').slice(0, -1).join('/');
    return renderNoteItem(meta, folder);
  },
  requestRender: () => { if (state.view === 'tags') renderNoteList(); },
  onError: showToast,
});

function syncPreviewScroll() {
  if (state.mode !== 'split' || syncingScroll || !state.current) return;
  syncingScroll = true;
  const pane = $('previewPane');
  const max = pane.scrollHeight - pane.clientHeight;
  pane.scrollTop = editor.scrollRatio() * Math.max(0, max);
  requestAnimationFrame(() => { syncingScroll = false; });
}

function jumpPreviewToSource(el) {
  const text = (el.textContent || '').trim();
  if (!text || !state.current) return;
  const clean = (s) => s.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '')
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s?)?/, '').replace(/^\s*\d+\.\s+/, '').trim();
  const target = clean(text.split('\n')[0]);
  const idx = state.current.content.split('\n').findIndex((l) => clean(l) === target);
  if (idx >= 0) editor.moveToLine(idx);
}

const editor = createEditor($('cmHost'), {
  spellcheckLanguages: spelling.getLanguages(),
  getNotes: () => listedNotes(),
  diagramContext: {
    open: (path, position) => void inlineDiagram?.open(path, position),
    update: () => inlineDiagram?.update(),
    language: getLanguage,
  },
  onScroll: syncPreviewScroll,
  onChange: (content) => {
    if (!state.current) return;
    state.current.content = content;
    state.dirty = true;
    editRevision += 1;
    showUnsaved();
    if (isLocked()) return;
    if (!state.noteMissing) scheduleSave();
    schedulePreview();
  },
  onSave: () => saveCurrent(true),
});

function setStatus(key, cls = '') {
  statusKey = key;
  statusClass = cls;
  const el = $('saveStatus');
  el.textContent = t(key);
  el.className = `save-status ${cls}`.trim();
}

function showUnsaved() {
  setStatus(state.noteMissing ? 'noteDeletedDirty' : 'unsaved', state.noteMissing ? 'error' : 'dirty');
}

function applyMode(mode, { remember = true } = {}) {
  if (state.attachment) return;
  const next = normalizeMode(mode);
  if (!['edit', 'live'].includes(next) && inlineDiagram?.redirectToSession()) return;
  state.mode = next;
  if (state.activeTab?.kind === 'note') state.activeTab.mode = next;
  updateDrawingButtons();
  updateTableTools();
  document.body.dataset.mode = state.mode;
  if (remember) {
    state.defaultMode = state.mode;
    localStorage.setItem('editorMode', state.mode);
  }
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === state.mode));
  });
  editor.setLivePreview(state.mode === 'live');
  updateInlineDiagramTools();
  editor.refresh();
  schedulePreview();
  if (IS_TAURI) void syncMenu(getLanguage(), state.mode);
}

// ---- Arborescence du vault (dossiers pliables + notes) ----

const TREE_OPEN_KEY = 'vaultTreeOpen';
const treeOpenFolders = new Set(parseStoredStringArray(localStorage.getItem(TREE_OPEN_KEY)));

function persistTreeState() {
  try { localStorage.setItem(TREE_OPEN_KEY, JSON.stringify([...treeOpenFolders])); }
  catch { /* The tree stays expanded in memory when storage is unavailable. */ }
}

// Construit un arbre { name, path, folders[], notes[] } à partir des chemins relatifs.
function buildVaultTree(notes, physicalFolders) {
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

function countNotes(node) {
  return node.notes.length + node.folders.reduce((n, f) => n + countNotes(f), 0);
}

// Dossiers parents d'un chemin relatif : 'a/b/c.md' -> ['a', 'a/b']
function ancestorsOf(relativePath) {
  const parts = relativePath.split('/');
  const out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
  return out;
}

function renderTreeFolder(folder, forceExpand, physicalFolders) {
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tree-folder';
  btn.title = folder.path;
  const expanded = forceExpand || treeOpenFolders.has(folder.path);
  btn.setAttribute('aria-expanded', String(expanded));
  const arrow = document.createElement('span');
  arrow.className = 'tree-arrow';
  arrow.textContent = '▶';
  const label = document.createElement('span');
  label.className = 'tree-label';
  label.textContent = folder.name;
  const count = document.createElement('span');
  count.className = 'tree-count';
  count.textContent = String(countNotes(folder));
  btn.append(arrow, label, count);
  const group = document.createElement('ul');
  group.className = 'tree-group';
  group.hidden = !expanded;
  btn.addEventListener('click', () => {
    const open = treeOpenFolders.has(folder.path);
    if (open) treeOpenFolders.delete(folder.path);
    else treeOpenFolders.add(folder.path);
    persistTreeState();
    btn.setAttribute('aria-expanded', String(!open));
    group.hidden = open;
  });
  for (const sub of folder.folders) group.appendChild(renderTreeFolder(sub, forceExpand, physicalFolders));
  for (const note of folder.notes) group.appendChild(renderTreeItem(note));
  const row = document.createElement('div');
  row.className = 'file-folder-row';
  row.append(btn);
  if (physicalFolders.has(folder.path)) contextMenu.bind(row, btn, folder.name, {
    key: 'newFolderTitle', run: () => showNewFolderDialog(folder.path),
  });
  li.append(row, group);
  return li;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// Icône marque-page construite par DOM (jamais de HTML injecté dans les listes).
function bookmarkSvgNode() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z');
  svg.appendChild(path);
  return svg;
}

function renderBookmarkButton(note) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'note-bookmark';
  const active = isBookmarked(state.bookmarks, note.relativePath);
  btn.setAttribute('aria-pressed', String(active));
  btn.setAttribute('aria-label', t(active ? 'bookmarkRemove' : 'bookmarkAdd'));
  btn.title = t(active ? 'bookmarkRemove' : 'bookmarkAdd');
  btn.appendChild(bookmarkSvgNode());
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    void toggleBookmarkNote(note.relativePath);
  });
  return btn;
}

// Item de note commun aux 3 vues : bouton d'ouverture + favori au survol.
function renderNoteItem(note, subText) {
  const isAttachment = Boolean(attachmentMime(note.relativePath));
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'note-item';
  btn.title = note.relativePath;
  btn.setAttribute('aria-current', String((state.attachment ?? state.current?.relativePath) === note.relativePath));
  btn.textContent = note.name;
  const sub = document.createElement('span');
  sub.className = 'note-sub';
  sub.textContent = subText;
  btn.appendChild(sub);
  const openFile = (newTab) => void activateFile(note.relativePath, isAttachment ? 'attachment' : 'note', { newTab });
  btn.addEventListener('click', (event) => {
    // macOS may deliver Ctrl+click as contextmenu; Cmd+click is the direct action.
    if (event.ctrlKey && !event.metaKey && /Mac/.test(navigator.platform)) return;
    openFile(opensInNewTab(event));
  });
  li.appendChild(btn);
  if (!isAttachment) li.appendChild(renderBookmarkButton(note));
  contextMenu.bind(li, btn, note.name, { key: 'openFileInNewTab', run: () => openFile(true) });
  return li;
}

function renderTreeItem(note) {
  return renderNoteItem(note, formatDate(note.modifiedAt));
}

async function toggleBookmarkNote(relativePath) {
  if (isLocked()) return;
  const token = ++bookmarkToken;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  try {
    const next = await toggleBookmark(relativePath, rootPath);
    if (token !== bookmarkToken || epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    ++bookmarkToken;
    state.bookmarks = normalizeBookmarkList(next);
    renderNoteList();
  } catch (error) {
    showToast(String(error));
  }
}

async function loadBookmarksForVault() {
  const token = bookmarkToken;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  try {
    const list = await listBookmarks(rootPath);
    if (token !== bookmarkToken || epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.bookmarks = normalizeBookmarkList(list);
    renderNoteList();
  } catch {
    // Favoris indisponibles : liste vide, non bloquant pour l'édition.
  }
}

function renderNoteList() {
  contextMenu.close();
  const notes = listedNotes();
  renderMarkdownNoteCount($('markdownNoteCount'), { ...state, notes });
  const q = state.filter.trim().toLowerCase();
  const filterActive = Boolean(q);
  const visible = notes.filter((n) => !filterActive || n.relativePath.toLowerCase().includes(q));
  if (state.view === 'recent') renderRecentList(visible);
  else if (state.view === 'bookmarks') renderBookmarkList(visible);
  else if (state.view === 'tags') tagTreeView.render($('noteList'), state.filter);
  else renderTreeList([...visible, ...state.attachments.filter((file) => !filterActive ||
    matchesAttachment(file.relativePath, q))], q);
  $('deleteNoteBtn').disabled = isLocked() || state.dashboard || !state.current || state.noteMissing;
  $('moveNoteBtn').disabled = !canMoveNote();
  $('newNoteBtn').disabled = isLocked() || !state.rootPath;
  $('dashboardBtn').disabled = isLocked() || !state.rootPath;
  syncDashboard();
  switcher?.refresh();
}

function revealSelectedFile() {
  const path = state.attachment ?? state.current?.relativePath;
  const attachment = Boolean(state.attachment);
  const files = attachment ? state.attachments : listedNotes();
  if (!files.some((file) => file.relativePath === path)) return;

  const filter = state.filter.trim().toLowerCase();
  const matches = attachment ? matchesAttachment(path, filter) : path.toLowerCase().includes(filter);
  if (!matches) {
    state.filter = '';
    $('noteFilter').value = '';
  }
  if (state.view !== 'files' || !matches) applySidebarView('files');

  const list = $('noteList');
  const selected = list.querySelector('.note-item[aria-current="true"]');
  if (!selected) return;
  const row = selected.getBoundingClientRect();
  const top = list.getBoundingClientRect().top + list.clientTop;
  const bottom = top + list.clientHeight;
  if (row.top < top) list.scrollTop += row.top - top;
  else if (row.bottom > bottom) list.scrollTop += row.bottom - bottom;
}

// Vue arborescente : dossiers pliables + notes.
function renderTreeList(visible, filter) {
  const list = $('noteList');
  list.innerHTML = '';

  const selectedPath = state.attachment ?? state.current?.relativePath;
  if (selectedPath) {
    const revealed = ancestorsOf(selectedPath);
    if (revealed.some((f) => !treeOpenFolders.has(f))) {
      revealed.forEach((f) => treeOpenFolders.add(f));
      persistTreeState();
    }
  }

  const physical = new Set(state.folders);
  const tree = buildVaultTree(visible, state.folders.filter((path) => path &&
    (!filter || path === state.revealedFolder || path.toLowerCase().includes(filter))));
  for (const folder of tree.folders) list.appendChild(renderTreeFolder(folder, Boolean(filter), physical));
  for (const note of tree.notes) list.appendChild(renderTreeItem(note));
}

// Vue « Récents » : dernières notes modifiées, date + heure.
function renderRecentList(visible) {
  const list = $('noteList');
  list.innerHTML = '';
  const sorted = [...visible].sort((a, b) =>
    (Date.parse(b.modifiedAt) || 0) - (Date.parse(a.modifiedAt) || 0));
  for (const note of sorted.slice(0, RECENT_LIMIT)) {
    const dt = formatDateTime(note.modifiedAt);
    const subText = note.relativePath.includes('/')
      ? `${note.relativePath.split('/').slice(0, -1).join('/')} · ${dt}`
      : dt;
    list.appendChild(renderNoteItem(note, subText));
  }
}

// Vue « Bookmarks » : notes favorites du vault (fichier .lgo-sidian/bookmarks.json).
function renderBookmarkList(visible) {
  const list = $('noteList');
  list.innerHTML = '';
  const favorites = bookmarkedNotes(visible, state.bookmarks);
  if (!favorites.length) {
    const empty = document.createElement('li');
    empty.className = 'note-list-empty';
    empty.textContent = t('bookmarksEmpty');
    list.appendChild(empty);
    return;
  }
  for (const note of favorites) {
    list.appendChild(renderNoteItem(note, note.relativePath));
  }
}

function applySidebarView(view) {
  state.dashboard = false;
  state.view = ['files', 'recent', 'bookmarks', 'tags'].includes(view) ? view : 'files';
  localStorage.setItem('sidebarView', state.view);
  $('viewFilesBtn').setAttribute('aria-pressed', String(state.view === 'files'));
  $('viewRecentBtn').setAttribute('aria-pressed', String(state.view === 'recent'));
  $('viewBookmarksBtn').setAttribute('aria-pressed', String(state.view === 'bookmarks'));
  $('viewTagsBtn').setAttribute('aria-pressed', String(state.view === 'tags'));
  updateWorkspace();
  renderTabs();
  renderNoteList();
}

function syncDashboard() {
  $('dashboardBtn').setAttribute('aria-pressed', String(state.dashboard));
  dashboard.setContext({
    rootPath: state.rootPath, visible: state.dashboard,
    bookmarks: state.bookmarks, recentOpened: state.recentOpened,
  });
}

function showDashboard() {
  if (isLocked() || !state.rootPath || hasModal() || inlineDiagram?.redirectToSession()) return;
  state.dashboard = true;
  updateInputLock();
  dashboard.focus();
}

function updateWorkspace() {
  $('welcome').hidden = Boolean(state.rootPath);
  $('editorView').hidden = !state.rootPath || state.dashboard || Boolean(state.attachment);
  $('attachmentView').hidden = state.dashboard || !state.attachment;
  $('dashboard-panel').inert = isLocked();
}

function renderTabs() {
  const strip = $('fileTabs');
  const focused = strip.contains(document.activeElement) ? document.activeElement.id : '';
  strip.hidden = !state.tabs.length;
  strip.replaceChildren();
  const activate = (tab) => void activateFile(tab.path, tab.kind, { targetTab: tab, focusTab: true });
  for (const [index, tab] of state.tabs.entries()) {
    const active = tab === state.activeTab;
    const row = document.createElement('span');
    row.className = `file-tab${active ? ' active' : ''}`;
    row.setAttribute('role', 'presentation');
    const button = document.createElement('button');
    button.id = `file-tab-${tab.id}`;
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(active && !state.dashboard));
    button.setAttribute('aria-controls', tab.kind === 'note' ? 'editorView' : 'attachmentView');
    button.tabIndex = active || (!state.activeTab && index === 0) ? 0 : -1;
    button.disabled = isLocked();
    button.title = tab.path;
    button.setAttribute('aria-label', tab.path);
    button.textContent = tab.path.split('/').at(-1);
    button.addEventListener('click', () => activate(tab));
    button.addEventListener('keydown', (event) => {
      const last = state.tabs.length - 1;
      const target = { ArrowLeft: index ? index - 1 : last, ArrowRight: index < last ? index + 1 : 0,
        Home: 0, End: last }[event.key];
      if (typeof target === 'number') {
        event.preventDefault();
        activate(state.tabs[target]);
      } else if (event.key === 'Delete') {
        event.preventDefault();
        void closeFileTab(tab);
      }
    });
    const close = document.createElement('button');
    close.id = `file-tab-close-${tab.id}`;
    close.type = 'button';
    close.className = 'file-tab-close';
    close.disabled = isLocked();
    close.textContent = '×';
    close.title = t('closeFileTab');
    close.setAttribute('aria-label', `${t('closeFileTab')}: ${tab.path}`);
    close.addEventListener('click', () => void closeFileTab(tab));
    row.append(button, close);
    strip.append(row);
    if (active) $(tab.kind === 'note' ? 'editorView' : 'attachmentView').setAttribute('aria-labelledby', button.id);
  }
  if (focused && !isLocked()) $(focused)?.focus({ preventScroll: true });
}

function rememberActiveTab(tab) {
  if (!tab) return;
  if (state.current) {
    tab.snapshot = editor.captureTab();
    tab.revision = state.current.revision;
    const pane = $('previewPane');
    tab.preview = { top: pane.scrollTop, left: pane.scrollLeft };
  } else if (state.attachment) {
    tab.preview = attachmentViewer.snapshot();
  }
}

function recordOpened(path) {
  state.recentOpened = [path, ...state.recentOpened.filter((old) => old !== path)].slice(0, 40);
}

function forgetTab(tab) {
  if (tab) state.tabs = state.tabs.filter((entry) => entry !== tab);
}

function dropMissingCurrent(status) {
  forgetTab(state.activeTab);
  state.activeTab = null;
  clearCurrent(status);
}

function setVaultTransition(active) {
  state.vaultTransition = active;
  if (active) {
    selectToken += 1;
    stopWatchingVault();
  }
  updateInputLock();
  if (!active) {
    watchVault();
    refreshBacklinks();
    refreshLiveEmbeds();
    schedulePreview();
    if (state.dirty && !state.noteMissing) scheduleSave();
  }
}

function updateInputLock() {
  const locked = isLocked();
  updateWorkspace();
  $('attachmentView').inert = locked;
  document.querySelectorAll('.mode-btn').forEach((button) => { button.disabled = locked || state.dashboard || Boolean(state.attachment); });
  editor.setReadOnly(locked || !state.current);
  document.querySelectorAll('.format-bar button').forEach((button) => { button.disabled = locked || !state.current; });
  updateDrawingButtons();
  updateTableTools();
  for (const id of ['openVaultBtn', 'welcomeOpenBtn', 'welcomeDefaultBtn', 'tokenInput']) {
    $(id).disabled = locked;
  }
  $('checkUpdatesBtn').inert = locked;
  renderTabs();
  renderNoteList();
}

function setVault(info) {
  state.vaultEpoch += 1;
  selectToken += 1;
  state.rootPath = info.rootPath;
  state.notes = info.notes;
  state.attachments = [];
  state.folders = [];
  state.revealedFolder = '';
  state.bookmarks = [];
  state.tabs = [];
  state.activeTab = null;
  state.recentOpened = [];
  state.dashboard = false;
  tagTreeView.reset();
  localStorage.setItem('vaultPath', info.rootPath);
  $('vaultName').textContent = info.rootPath;
  clearAttachment();
  clearCurrent();
  if (!state.vaultTransition) watchVault();
  void loadBookmarksForVault();
  void refreshAttachments();
  void refreshFolders();
}

function clearAttachment() {
  state.attachment = null;
  attachmentViewer.close();
}

function clearCurrent(status = 'noNote') {
  state.current = null;
  state.dirty = false;
  state.noteMissing = false;
  embedContext = undefined;
  previewRestore = undefined;
  editor.setValue('');
  $('preview').replaceChildren();
  galleries.sweep();
  $('noteTitle').textContent = '';
  setStatus(status, status === 'noNote' ? '' : 'error');
  updateInputLock();
  refreshBacklinks();
}

function markCurrentMissing() {
  state.noteMissing = true;
  showUnsaved();
  $('deleteNoteBtn').disabled = true;
  $('moveNoteBtn').disabled = true;
  updateDrawingButtons();
}

function refreshBacklinks() {
  const { current, rootPath, vaultEpoch } = state;
  void backlinks?.refresh(current?.relativePath, rootPath,
    () => !state.vaultTransition && current === state.current && vaultEpoch === state.vaultEpoch);
}

function createEmbedPreviewHydrator(rootPath, isCurrent) {
  const native = createDiagramPreviewLoader((path) => readDiagram(path, rootPath), isCurrent);
  const markdown = createExcalidrawMarkdownPreviewLoader((path) => readNote(path, rootPath), isCurrent);
  return (el, resize) => {
    updateDiagramLinks(el);
    hydrateDiagramPreviews(el, native, isCurrent, resize);
    hydrateExcalidrawMarkdownPreviews(el, markdown, isCurrent, resize);
  };
}

function newEmbedContext() {
  if (!state.current) return undefined;
  const { current, rootPath, vaultEpoch } = state;
  const context = {
    render: memoizeEmbedRenderer((line) => renderMarkdown(line, current.relativePath, rootPath)),
    isCurrent: () => !state.vaultTransition && embedContext === context &&
      current === state.current && vaultEpoch === state.vaultEpoch,
    openLink: openWikiLink,
  };
  context.hydrateDiagrams = createEmbedPreviewHydrator(rootPath, context.isCurrent);
  if (modules.isEnabled('galleries')) {
    context.hydrateGallery = (el, source) =>
      galleries.hydrateBlock(el, source, context.isCurrent, current.relativePath);
    context.releaseGallery = (el) => galleries.release(el);
  }
  return context;
}

function refreshLiveEmbeds() {
  embedContext = newEmbedContext();
  editor.setEmbedContext(embedContext);
}

function schedulePreview() {
  clearTimeout(state.previewTimer);
  const token = ++previewToken;
  const { current, rootPath, vaultEpoch } = state;
  if (!current || state.vaultTransition || !['split', 'view'].includes(state.mode)) return;
  const { content, relativePath } = current;
  const isCurrent = () => token === previewToken && current === state.current &&
    vaultEpoch === state.vaultEpoch && !state.vaultTransition;
  state.previewTimer = setTimeout(async () => {
    if (!isCurrent()) return;
    try {
      const drawing = prepareExcalidrawNotePreview(content);
      const html = await renderMarkdown(drawing?.markdown ?? content, relativePath, rootPath);
      if (!isCurrent()) return;
      const pane = $('previewPane');
      const { scrollTop, scrollLeft } = pane;
      const wasSyncing = syncingScroll;
      syncingScroll = true;
      $('preview').innerHTML = html; // HTML sûr provenant uniquement du renderer Rust.
      hydrateExcalidrawNotePreview($('preview'), drawing, isCurrent, syncPreviewScroll);
      translateEmbedErrors($('preview'));
      tasksController?.hydrate($('preview'));
      galleries.hydrate($('preview'), isCurrent, relativePath);
      createEmbedPreviewHydrator(rootPath, isCurrent)($('preview'));
      pane.scrollTop = previewRestore?.top ?? scrollTop;
      pane.scrollLeft = previewRestore?.left ?? scrollLeft;
      previewRestore = undefined;
      if (!wasSyncing) requestAnimationFrame(() => { syncingScroll = false; });
    } catch (e) {
      if (isCurrent()) showToast(String(e));
    }
  }, 120);
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => saveCurrent(false), 800);
}

async function saveCurrent(manual, allowLocked = false) {
  if (isLocked() && !allowLocked) return false;
  if (pendingSave) return pendingSave;
  clearTimeout(state.saveTimer);
  if (!state.current || !state.dirty) return !state.dirty;
  if (state.noteMissing) {
    showUnsaved();
    return false;
  }
  pendingSave = writeCurrent(manual);
  try { return await pendingSave; }
  finally { pendingSave = undefined; }
}

async function writeCurrent(manual) {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const current = state.current;
  const target = { ...state.current };
  setStatus('saving');
  try {
    const saved = await saveNote(target.relativePath, target.content, target.modifiedAt, rootPath, target.revision);
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath || current !== state.current) return false;
    if (current.relativePath !== saved.relativePath) return false;
    state.current.modifiedAt = saved.modifiedAt;
    state.current.revision = saved.revision;
    if (state.current.content === saved.content) state.dirty = false;
    // Mise à jour locale des métadonnées : le re-listing complet du vault
    // (GET /api/notes, ~1,7 s pour 1184 fichiers) est trop coûteux à chaque sauvegarde.
    const meta = state.notes.find((n) => n.relativePath === saved.relativePath);
    if (meta) meta.modifiedAt = saved.modifiedAt;
    // Le cache des tâches a changé côté backend : rafraîchit les blocs tasks.
    refreshDerivedViews();
    if (state.dirty) {
      showUnsaved();
      if (!isLocked()) scheduleSave();
    } else {
      setStatus('saved');
    }
    // La vue arborescente ne dépend pas de la date : seul « Récents » réordonne.
    if (state.view === 'recent') renderNoteList();
    return !state.dirty;
  } catch (e) {
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath || current !== state.current) return false;
    if (state.noteMissing) { showUnsaved(); return false; }
    const msg = String(e);
    if (msg.includes('VAULT_CHANGED')) {
      setStatus('unsaved', 'dirty');
      showToast(t('noteSaveRequired'));
      return false;
    }
    setStatus('conflict', 'error');
    showToast(msg.startsWith('CONFLICT:') ? t('conflict') : msg);
    if (!manual) clearTimeout(state.saveTimer);
    return false;
  }
}

async function refreshList(isRelevant = () => !state.vaultTransition) {
  if (!state.rootPath) return false;
  const token = ++listToken;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const notes = await listNotes(rootPath);
  if (!isRelevant() || epoch !== state.vaultEpoch || rootPath !== state.rootPath || token !== listToken) return false;
  state.notes = notes;
  renderNoteList();
  return true;
}

async function refreshAttachments() {
  const token = ++attachmentListToken;
  const { rootPath, vaultEpoch } = state;
  const current = () => token === attachmentListToken && rootPath === state.rootPath && vaultEpoch === state.vaultEpoch;
  try {
    const files = await listAttachments(rootPath);
    if (!current()) return;
    const present = new Set(files.map((file) => file.relativePath));
    const removed = new Set(state.attachments.filter((file) => !present.has(file.relativePath)).map((file) => file.relativePath));
    const shouldClose = state.activeTab?.kind === 'attachment' && removed.has(state.attachment);
    state.tabs = state.tabs.filter((tab) => tab === state.activeTab || tab.kind !== 'attachment' || !removed.has(tab.path));
    state.attachments = files;
    if (shouldClose && !isLocked()) void closeFileTab(state.activeTab);
    renderTabs();
    if (state.view === 'files') renderNoteList();
  } catch {
    if (current()) showToast(t('attachmentListError'));
  }
}

async function refreshFolders() {
  const token = ++folderListToken;
  const { rootPath, vaultEpoch } = state;
  if (!rootPath) return;
  const paths = await listFolders(rootPath).catch(() => null);
  if (paths && token === folderListToken && rootPath === state.rootPath && vaultEpoch === state.vaultEpoch) {
    const previous = new Set(state.folders);
    if (paths.length === previous.size && paths.every((path) => previous.has(path))) return;
    state.folders = paths;
    if (state.view === 'files') renderNoteList();
  }
}

function refreshDerivedViews() {
  if (state.vaultTransition) return;
  dashboard.invalidate();
  refreshBacklinks();
  searchController?.refreshActive();
  // L'index des tags a changé côté backend : relit l'arbre résolu (pas la note ouverte).
  tagTreeView.invalidate(state.view === 'tags');
  if (state.current?.content.includes('![[')) {
    refreshLiveEmbeds();
    if (['split', 'view'].includes(state.mode)) {
      schedulePreview(); // Le nouveau HTML réhydrate aussi les blocs Tasks.
      return;
    }
  }
  tasksController?.refresh();
}

function stopWatchingVault() {
  watcher?.abort();
  watcher = null;
}

function watchVault() {
  stopWatchingVault();
  if (!state.rootPath || state.vaultTransition || state.moving) return;
  const controller = new AbortController();
  const { signal } = controller;
  watcher = controller;
  const { rootPath, vaultEpoch } = state;
  const sameVault = () => !signal.aborted && vaultEpoch === state.vaultEpoch && rootPath === state.rootPath;
  const receive = batchVaultEvents({
    rootPath, signal,
    reconcile: async ({ paths, resync }) => {
      if (resync || [...paths].some(attachmentMime)) {
        await refreshAttachments();
        if (!sameVault()) return;
        if (!resync && [...paths].every(attachmentMime)) {
          searchController?.refreshActive();
          dashboard.invalidate();
          return;
        }
      }
      // Wait for a preexisting selection rather than applying a reload to its predecessor.
      if (pendingSelection) await pendingSelection;
      if (!sameVault()) return;
      const { current } = state;
      const token = selectToken;
      const revision = editRevision;
      const base = current?.modifiedAt;
      const wasDirty = state.dirty;
      const previousPaths = state.notes;
      const listed = await refreshList(sameVault);
      if (!sameVault()) return;
      if (!listed) {
        receive({ resync: true });
        return;
      }
      if (resync || previousPaths.length !== state.notes.length ||
        previousPaths.some((note, i) => note.relativePath !== state.notes[i].relativePath)) {
        void loadBookmarksForVault();
        void refreshFolders();
        const present = new Set(state.notes.map((note) => note.relativePath));
        const removed = new Set(previousPaths.filter((note) => !present.has(note.relativePath)).map((note) => note.relativePath));
        state.tabs = state.tabs.filter((tab) => tab === state.activeTab || tab.kind !== 'note' || !removed.has(tab.path));
        renderTabs();
      }
      const isCurrent = () => sameVault() && token === selectToken && current === state.current;
      const canReload = () => !isLocked() && !wasDirty && !state.dirty &&
        revision === editRevision && current.modifiedAt === base;
      if (current && isCurrent() && !state.quitting) {
        const path = current.relativePath;
        const meta = state.notes.find((note) => note.relativePath === path);
        if (meta && state.noteMissing) {
          state.noteMissing = false;
          $('deleteNoteBtn').disabled = isLocked();
          $('moveNoteBtn').disabled = !canMoveNote();
          if (state.dirty) showUnsaved();
        }
        await reconcileWatchedNote({
          note: current,
          present: Boolean(meta),
          affected: resync || paths.has(path) || meta?.modifiedAt !== base,
          isCurrent,
          canReload,
          readNote: (relativePath) => readNote(relativePath, rootPath),
          onMissing: () => {
            if (state.dirty || inlineDiagram?.active) markCurrentMissing();
            else if (canReload()) dropMissingCurrent('noteDeletedExternally');
          },
          onReload: (disk) => {
            editor.reloadValue(disk.content);
            Object.assign(current, disk);
            schedulePreview();
          },
        });
      }
      if (!sameVault()) return;
      if (token !== selectToken && (resync || paths.has(state.current?.relativePath) || pendingSelection)) {
        receive({ resync: true });
      }
      refreshDerivedViews();
    },
  });
  void subscribeVaultEvents(receive, signal)?.catch(() => {
    if (!signal.aborted) console.warn('Could not subscribe to desktop vault events.');
  });
}

async function selectFile(relativePath, { readFile, onSelected, onReadError }) {
  if (isLocked() || !state.rootPath || inlineDiagram?.redirectToSession()) return 'stale';
  const token = ++selectToken;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const selection = selectFileSafely({
    relativePath,
    isSelectionCurrent: () => !isLocked() && !inlineDiagram?.active &&
      token === selectToken && epoch === state.vaultEpoch && rootPath === state.rootPath,
    isDirty: () => state.dirty,
    saveCurrent: () => saveCurrent(false),
    readFile: readFile && ((path) => readFile(path, rootPath)),
    onSaveError: () => showToast(t('noteSaveRequired')),
    onReadError,
    onSelected: (file) => onSelected(file, rootPath),
  });
  pendingSelection = selection;
  try { return await selection; }
  finally { if (pendingSelection === selection) pendingSelection = undefined; }
}

function focusWorkspaceTab(tab) {
  const target = $(`file-tab-${tab.id}`);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function activateFile(path, kind, { newTab = false, targetTab, closing, focusTab = false } = {}) {
  if (!['note', 'attachment'].includes(kind) || hasModal() || isLocked() || !state.rootPath) return 'stale';
  const existing = targetTab ?? state.tabs.find((tab) => tab.path === path && tab.kind === kind);
  if (existing && existing === state.activeTab && !closing) {
    if (inlineDiagram?.redirectToSession()) return 'stale';
    selectToken += 1;
    state.dashboard = false;
    updateInputLock();
    if (focusTab) focusWorkspaceTab(existing);
    else if (kind === 'attachment') $('attachmentTitle').focus();
    else if (state.mode === 'view') $('previewPane').focus();
    else editor.focus();
    revealSelectedFile();
    return 'selected';
  }
  return selectFile(path, {
    readFile: kind === 'note' ? readNote : null,
    onReadError: (error) => showToast(String(error)),
    onSelected: (note, rootPath) => {
      if (targetTab && !state.tabs.includes(targetTab)) return;
      const previous = state.activeTab;
      const tab = existing ?? { id: ++tabId, kind, path, mode: state.defaultMode };
      if (!existing) {
        if (previous && !newTab && !closing) {
          state.tabs[state.tabs.indexOf(previous)] = tab;
          tab.mode = previous.kind === 'note' ? previous.mode : state.defaultMode;
        } else state.tabs.push(tab);
      }
      if (!closing && state.tabs.includes(previous)) rememberActiveTab(previous);
      forgetTab(closing);
      state.activeTab = tab;
      state.dashboard = false;
      recordOpened(path);

      if (kind === 'attachment') {
        state.attachment = path;
        clearCurrent();
        revealSelectedFile();
        void attachmentViewer.open(path, rootPath, { snapshot: tab.preview, focus: !focusTab });
      } else {
        clearAttachment();
        state.current = note;
        state.dirty = false;
        state.noteMissing = false;
        embedContext = newEmbedContext();
        const unchanged = Boolean(tab.revision && tab.revision === note.revision);
        editor.setValue(note.content, embedContext, unchanged ? tab.snapshot : undefined);
        $('preview').replaceChildren();
        $('previewPane').scrollTop = 0;
        $('previewPane').scrollLeft = 0;
        previewRestore = unchanged ? tab.preview : undefined;
        $('noteTitle').textContent = note.relativePath;
        setStatus('saved');
        updateInputLock();
        applyMode(tab.mode, { remember: false });
        refreshBacklinks();
        if (!focusTab) {
          if (state.mode === 'view') $('previewPane').focus();
          else editor.focus();
        }
        revealSelectedFile();
      }
      if (focusTab) focusWorkspaceTab(tab);
    },
  });
}

function selectNote(path, newTab = false) { return activateFile(path, 'note', { newTab }); }
function openAttachment(path) { return activateFile(path, 'attachment'); }

async function closeFileTab(tab) {
  if (!tab || isLocked() || hasModal() || !state.tabs.includes(tab)) return;
  if (tab !== state.activeTab) {
    // A read already in flight must not reopen an explicitly closed tab.
    selectToken += 1;
    forgetTab(tab);
    renderTabs();
    if (state.activeTab) focusWorkspaceTab(state.activeTab);
    else $('noteFilter').focus();
    return;
  }
  const index = state.tabs.indexOf(tab);
  const next = state.tabs[index + 1] ?? state.tabs[index - 1];
  if (next) {
    const token = selectToken + 1;
    const result = await activateFile(next.path, next.kind, { targetTab: next, closing: tab, focusTab: true });
    if (result !== 'read-failed' || token !== selectToken || tab !== state.activeTab) return;
    // The neighbor went away before the watcher could update the tabs.
    // Close only the requested tab and leave the other tabs selectable.
  }
  await selectFile(tab.path, { onSelected: () => {
    forgetTab(tab);
    state.activeTab = null;
    clearAttachment();
    clearCurrent();
    if (next) focusWorkspaceTab(next);
    else $('noteFilter').focus();
  } });
}
function vaultTransitionOptions(openSelectedVault, previousRoot) {
  return {
    isTransitioning: isLocked,
    setTransitioning: setVaultTransition,
    isDirty: () => state.dirty,
    saveCurrent: () => saveCurrent(true, true),
    openVault: openSelectedVault,
    rollback: async () => {
      if (previousRoot) await openVault(previousRoot);
      state.vaultEpoch += 1;
      selectToken += 1;
    },
    onOpened: setVault,
    onSaveError: () => showToast(t('noteSaveRequired')),
    onOpenError: (error) => showToast(String(error?.message || error)),
  };
}

async function openVaultDialog() {
  if (isLocked() || inlineDiagram?.redirectToSession()) return;
  try {
    const previousRoot = state.rootPath;
    let openSelectedVault;
    if (IS_TAURI) {
      const path = await open({ directory: true, multiple: false, title: t('openVault') });
      if (!path || inlineDiagram?.redirectToSession()) return;
      openSelectedVault = () => openVault(path);
    } else {
      openSelectedVault = openServerVault;
    }
    await changeVaultSafely(vaultTransitionOptions(openSelectedVault, previousRoot));
  } catch (e) {
    showToast(String(e.message || e));
  }
}

async function openDefaultVault() {
  if (inlineDiagram?.redirectToSession()) return;
  try {
    await changeVaultSafely(vaultTransitionOptions(createDefaultVault, state.rootPath));
  } catch (e) {
    showToast(String(e.message || e));
  }
}

async function searchCurrentVault(query, limit) {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const response = await searchNotes(query, limit, rootPath);
  if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) throw new Error('VAULT_CHANGED');
  return response;
}

async function queryTasksForVault(query) {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const result = await queryTasks(query, rootPath);
  if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) throw new Error('VAULT_CHANGED');
  return result;
}

// Résultats Tasks et backlinks : jamais de saut dans une note différente.
const openNoteAtLine = (path, line) => navigateToNoteLine({
  path, line, selectNote,
  getSelection: () => ({ token: selectToken, epoch: state.vaultEpoch, path: state.current?.relativePath, dirty: state.dirty || isLocked() }),
  moveToLine: (index) => {
    if (state.mode === 'view') applyMode('split');
    editor.moveToLine(index, true);
  },
  onError: (error) => showToast(String(error?.message || error)),
});

async function reindexCurrentVault() {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const status = await reindexVault(rootPath);
  if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) throw new Error('VAULT_CHANGED');
  return status;
}

// Badge de version dans la barre supérieure (getAppInfo : invoke Tauri / GET /api/info).
// Échec non bloquant : le badge reste masqué.
async function showAppVersion() {
  try {
    applyAppVersion($('appVersion'), await getAppInfo());
  } catch {
    // Version indisponible (serveur injoignable au démarrage) : badge masqué.
  }
}

function openWikiLink(link, event) {
  const href = link.getAttribute('href');
  if (href?.startsWith('vault-diagram:')) {
    if (!diagramsEnabled()) return;
    const path = decodeDiagramLink(href);
    if (path) diagrams?.open(path);
    else showToast(t('diagramPathInvalid'));
    return;
  }
  const decoded = decodeWikiTarget(href);
  if (!decoded) return;
  const newTab = event ? opensInNewTab(event) : false;
  const exact = state.notes.find((note) => note.relativePath === decoded);
  const embed = link.closest('.note-embed');
  if (exact || (embed?.firstElementChild === link && /\.md$/i.test(decoded))) {
    void selectNote(exact?.relativePath || decoded, newTab);
    return;
  }
  const target = decoded.split('#')[0].toLowerCase();
  if (!target) return;
  const base = target.split('/').at(-1);
  const found = state.notes.find((note) => note.relativePath.toLowerCase() === target)
    || state.notes.find((note) =>
      note.relativePath.toLowerCase().endsWith(`/${base}`) || note.name.toLowerCase() === base);
  if (found) void selectNote(found.relativePath, newTab);
  else showToast(t('noteNotFound'));
}

const hasModal = () => Boolean(document.querySelector('dialog[open]'));

function updateDrawingButtons() {
  const enabled = diagramsEnabled();
  const disabled = !enabled || creatingDrawing || isLocked() || !state.current || state.noteMissing || state.mode === 'view';
  drawingButtons.forEach((button) => { button.hidden = !enabled; button.disabled = disabled; });
  $('diagramsBtn').hidden = !enabled;
  $('diagramsBtn').disabled = !enabled || isLocked() || !state.rootPath;
}

function updateInlineDiagramTools() {
  editor.setInlineDiagramsEnabled(diagramsEnabled() && ['edit', 'live'].includes(state.mode));
}

function updateDiagramLinks(root) {
  const enabled = diagramsEnabled();
  for (const link of root.querySelectorAll('a[href^="vault-diagram:"]')) {
    if (enabled) {
      link.removeAttribute('aria-disabled');
      link.removeAttribute('tabindex');
    } else {
      link.setAttribute('aria-disabled', 'true');
      link.tabIndex = -1;
    }
  }
}

async function createDrawingInNote(format) {
  const { current, rootPath, mode, vaultEpoch } = state;
  if (!diagramsEnabled() || !current || !rootPath || state.noteMissing || mode === 'view' || isLocked() ||
      hasModal() || creatingDrawing || inlineDiagram.redirectToSession()) return;

  const path = newDiagramPath(format);
  const target = editor.prepareDiagramEmbed(path);
  if (!target) { showToast(t('diagramInsertOutsideCode')); return; }
  const token = selectToken;
  const webIdentity = IS_TAURI ? null : getWebToken();
  const isCurrent = () => state.current === current && state.rootPath === rootPath &&
    state.vaultEpoch === vaultEpoch && selectToken === token && state.mode === mode && !state.noteMissing &&
    diagramsEnabled() && !isLocked() && !hasModal() && !inlineDiagram.active && target.isCurrent() &&
    (IS_TAURI || getWebToken() === webIdentity);

  creatingDrawing = true;
  updateDrawingButtons();
  try {
    const result = await createEmbeddedDiagram({
      path, root: rootPath, loadEngine: loadDiagramEngine, create: createDiagram, isCurrent,
      insert: target.insert,
      open(diagram, position) {
        if (mode === 'split') diagrams.open(diagram.relativePath);
        else void inlineDiagram.open(diagram.relativePath, position, diagram);
      },
    });
    if (result === 'detached') showToast(`${t('diagramCreatedWithoutEmbed')} ${path}`);
  } catch (error) {
    if (isCurrent()) showToast(t(errorKey(error, 'create')));
  } finally {
    creatingDrawing = false;
    updateDrawingButtons();
  }
}

function canMoveNote() {
  return !isLocked() && !state.dashboard && !pendingCrud && !state.noteMissing && /\.md$/i.test(state.current?.relativePath || '');
}

function beginMoveNote() {
  if (!canMoveNote() || inlineDiagram?.redirectToSession()) return null;
  const { current, vaultEpoch, rootPath } = state;
  selectToken += 1; // Invalidate a read/navigation that started before the modal.
  stopWatchingVault();
  state.moving = true;
  updateInputLock();
  const slash = current.relativePath.lastIndexOf('/');
  return { current, vaultEpoch, rootPath, sourceFolder: slash < 0 ? '' : current.relativePath.slice(0, slash) };
}

function endMoveNote() {
  state.moving = false;
  updateInputLock();
  watchVault(); // Resync any events that arrived while the move owned the note.
  refreshDerivedViews();
  if (state.dirty && !state.noteMissing) scheduleSave();
}

async function commitMoveNote({ current, vaultEpoch, rootPath }, folder) {
  const isCurrent = () => state.moving && !state.noteMissing && current === state.current &&
    vaultEpoch === state.vaultEpoch && rootPath === state.rootPath && !inlineDiagram?.active;
  const { message, moved } = await moveNoteSafely({
    current, folder, isCurrent, isDirty: () => state.dirty,
    save: () => saveCurrent(true, true),
    move: (request) => moveNote(request, rootPath),
  });
  if (!moved) return { message };
  if (!isCurrent()) return { message: 'moveConflict' };

  const { note, bookmarks } = moved;
  const { relativePath, modifiedAt } = note;
  const oldPath = current.relativePath;
  // Keep CodeMirror's selection, viewport and undo history. Any late editor
  // transaction stays dirty on the new path, using the moved file as its base.
  state.current = state.dirty ? { ...note, content: current.content } : note;
  if (state.activeTab?.path === oldPath) state.activeTab.path = relativePath;
  recordOpened(relativePath);
  state.recentOpened = state.recentOpened.filter((path) => path !== oldPath);
  state.noteMissing = false;
  ++selectToken;
  ++listToken;
  ++bookmarkToken;
  if (bookmarks) state.bookmarks = normalizeBookmarkList(bookmarks);
  state.notes = state.notes.filter((meta) => meta.relativePath !== oldPath && meta.relativePath !== relativePath);
  state.notes.push({
    relativePath, name: relativePath.split('/').at(-1).slice(0, -3), modifiedAt,
    sizeBytes: new TextEncoder().encode(note.content).length,
  });
  state.notes.sort((a, b) => a.relativePath.toLowerCase().localeCompare(b.relativePath.toLowerCase()));
  $('noteTitle').textContent = relativePath;
  if (state.dirty) showUnsaved();
  else setStatus('saved');
  refreshLiveEmbeds();
  schedulePreview();
  return { notice: bookmarks ? 'moveDone' : 'moveBookmarkWarning' };
}

async function showNewNoteDialog() {
  if (isLocked() || !state.rootPath || hasModal() || inlineDiagram?.redirectToSession()) return;
  const dialog = $('newNoteDialog');
  const context = { rootPath: state.rootPath, epoch: state.vaultEpoch };
  newNoteContext = context;
  dialog.returnValue = '';
  $('newNoteTitleInput').value = '';
  $('newNoteFolder').replaceChildren(new Option(t('moveRoot'), ''));
  $('newNoteFolder').disabled = $('newNoteCreate').disabled = true;
  $('newNoteFolderStatus').textContent = t('moveLoading');
  dialog.showModal();
  $('newNoteTitleInput').focus();
  try {
    const folders = await listFolders(context.rootPath);
    if (!dialog.open || newNoteContext !== context || !sameDialogVault(context)) return;
    $('newNoteFolder').replaceChildren(...filterFolders(folders, '', t('moveRoot')).map(({ path, label }) => new Option(label, path)));
    $('newNoteFolder').disabled = $('newNoteCreate').disabled = false;
    $('newNoteFolderStatus').textContent = '';
  } catch {
    if (newNoteContext === context && dialog.open) $('newNoteFolderStatus').textContent = t('moveFoldersFailed');
  }
}

let newNoteContext;
let folderContext;
let externalLinkContext;
const sameDialogVault = (context) => context && !isLocked() &&
  context.rootPath === state.rootPath && context.epoch === state.vaultEpoch;

function showNewFolderDialog(parent) {
  if (isLocked() || hasModal() || !state.folders.includes(parent)) return;
  folderContext = { parent, rootPath: state.rootPath, epoch: state.vaultEpoch, busy: false };
  $('newFolderParent').textContent = parent;
  $('newFolderName').value = '';
  $('newFolderStatus').textContent = '';
  $('newFolderDialog').showModal();
  $('newFolderName').focus();
}

async function submitNewFolder(event) {
  event.preventDefault();
  const context = folderContext;
  const dialog = $('newFolderDialog');
  if (!dialog.open || !sameDialogVault(context) || context.busy) return;
  context.busy = true;
  for (const id of ['newFolderCancel', 'newFolderCreate', 'newFolderName']) $(id).disabled = true;
  const input = $('newFolderName');
  $('newFolderStatus').textContent = '';
  try {
    const path = await createFolder(context.parent, input.value, context.rootPath);
    if (!sameDialogVault(context) || folderContext !== context) return;
    ++folderListToken;
    state.folders = [...new Set([...state.folders, path])].sort((a, b) => a.localeCompare(b));
    treeOpenFolders.add(context.parent);
    persistTreeState();
    state.revealedFolder = path;
    dialog.close('created');
    renderNoteList();
    // The opening trigger was in the old tree. Restore focus to the parent in its replacement.
    [...$('noteList').querySelectorAll('.file-folder-row > .tree-folder')]
      .find((button) => button.title === context.parent)?.focus({ preventScroll: true });
    dashboard.invalidate();
    void refreshFolders();
  } catch (error) {
    if (folderContext !== context || !dialog.open) return;
    const code = error?.code ?? String(error?.message ?? error);
    const key = {
      folder_exists: 'newFolderExists', invalid_folder_name: 'newFolderInvalid',
      folder_parent_not_found: 'moveFolderMissing', invalid_folder_parent: 'moveFolderMissing',
      VAULT_CHANGED: 'moveConflict',
    }[code] ?? 'newFolderFailed';
    $('newFolderStatus').textContent = t(key);
  } finally {
    context.busy = false;
    for (const id of ['newFolderCancel', 'newFolderCreate', 'newFolderName']) $(id).disabled = false;
    if (dialog.open) input.focus();
  }
}

function showExternalLinkDialog() {
  if (!canUseEditor() || hasModal() || inlineDiagram?.redirectToSession()) return;
  const edit = editor.prepareExternalLink();
  if (!edit) return;
  externalLinkContext = { edit, current: state.current, rootPath: state.rootPath, epoch: state.vaultEpoch };
  $('externalLinkUrl').value = '';
  $('externalLinkUrl').removeAttribute('aria-invalid');
  $('externalLinkLabel').value = edit.label.replace(/\s*\r?\n\s*/g, ' ');
  $('externalLinkLabel').readOnly = Boolean(edit.label);
  $('externalLinkStatus').textContent = '';
  $('externalLinkDialog').showModal();
  $('externalLinkUrl').focus();
}

function submitExternalLink(event) {
  event.preventDefault();
  const dialog = $('externalLinkDialog');
  if (!dialog.open || !externalLinkContext) return;
  const url = $('externalLinkUrl');
  const { edit, current } = externalLinkContext;
  const text = externalMarkdownLink(url.value, edit.label || $('externalLinkLabel').value);
  if (!text) {
    url.setAttribute('aria-invalid', 'true');
    $('externalLinkStatus').textContent = t('externalLinkInvalid');
    url.focus();
    return;
  }
  if (!sameDialogVault(externalLinkContext) || current !== state.current || !canUseEditor() || !edit.insert(text)) {
    dialog.close();
    showToast(t('externalLinkStale'));
    return;
  }
  dialog.close('inserted');
}

function showPreferences(tab = 'general') {
  if (isLocked() || hasModal()) return;
  $('settingsModulesStatus').textContent = '';
  $('spellcheckStatus').textContent = '';
  const enabled = spelling.getLanguages();
  document.querySelectorAll('[data-spellcheck-language]').forEach((input) => {
    input.checked = enabled.includes(input.dataset.spellcheckLanguage);
  });
  settings?.open(tab);
}

function changeBuiltinModule(id, enabled) {
  const status = $('settingsModulesStatus');
  status.textContent = '';
  if (isLocked()) return false;
  if (id === 'diagrams' && !enabled && (creatingDrawing || inlineDiagram?.active || $('diagramDialog').open)) {
    status.textContent = t('moduleDiagramsFinish');
    return false;
  }
  const { changed, persisted } = modules.setEnabled(id, enabled);
  if (persisted === false) status.textContent = t('settingsModulesNotSaved');
  if (!changed) return;
  const preview = $('preview');
  if (id === 'tables') updateTableTools();
  if (id === 'galleries') {
    if (enabled) schedulePreview();
    else galleries.restore(preview);
    if (state.current) refreshLiveEmbeds();
  }
  if (id === 'tasks') {
    if (enabled) schedulePreview();
    else tasksController?.restore(preview);
  }
  if (id === 'diagrams') {
    updateDrawingButtons();
    updateInlineDiagramTools();
    updateDiagramLinks(preview);
    updateDiagramLinks($('cmHost'));
  }
}

function canUseEditor() {
  return Boolean(state.current && state.mode !== 'view' && !state.dashboard && !state.attachment && !isLocked());
}

function canCopyHtml() {
  return canUseEditor() && modules.isEnabled('copy-html');
}

function captureCopyHtmlSelection() {
  if (!canCopyHtml()) return;
  const markdown = editor.getSelectedMarkdown();
  const { current, vaultEpoch, rootPath } = state;
  const { relativePath, content } = current;
  return { markdown, current, vaultEpoch, rootPath, relativePath, content };
}

async function copyHtml(snapshot) {
  if (!canCopyHtml()) return;
  if (!snapshot?.markdown.trim()) { showToast(t('copyHtmlEmpty')); return; }
  const { markdown, current, vaultEpoch, rootPath, relativePath, content } = snapshot;
  const result = await copyMarkdownAsHtml({
    markdown,
    isCurrent: () => canCopyHtml() && !hasModal() && state.current === current &&
      current.relativePath === relativePath && current.content === content && state.vaultEpoch === vaultEpoch,
    render: (selected) => renderMarkdown(selected, relativePath, rootPath),
  });
  const messages = {
    empty: 'copyHtmlEmpty', render: 'copyHtmlRenderFailed', stale: 'copyHtmlStale',
    denied: 'copyHtmlDenied', unavailable: 'copyHtmlUnavailable',
  };
  showToast(t(result.ok ? 'copyHtmlDone' : messages[result.reason] || 'copyHtmlUnavailable'));
}

function updateTableTools() {
  const enabled = modules.isEnabled('tables');
  $('tableToolsBtn').hidden = !enabled;
  $('tableToolsBtn').disabled = !enabled || !canUseEditor();
  $('simpleTableBtn').hidden = enabled;
  $('simpleTableBtn').disabled = enabled || !canUseEditor();
  editor.setTableEditing(enabled && canUseEditor());
}

const tableHeaders = () => [t('tableColumn1'), t('tableColumn2')];
const tableErrors = new Map([
  ['not-in-table', 'tableNeedsCell'], ['unsafe-table', 'tableUnsafe'],
  ['unsafe-insert', 'tableUnsafeInsert'], ['unsafe-selection', 'tableSelection'],
  ['boundary', 'tableBoundary'], ['table-too-large', 'tableTooLarge'], ['input-active', 'tableInputActive'],
]);

function showTableTools() {
  if (!canUseEditor() || !modules.isEnabled('tables') || hasModal()) return;
  $('tableStatus').textContent = '';
  $('tableCommand').value = editor.tableContext() ? 'format' : 'insert';
  $('tableDialog').showModal();
  $('tableCommand').focus();
}

function downloadTable(csv) {
  const link = document.createElement('a');
  if (!('download' in link)) throw new Error('Download unavailable');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  try {
    link.href = url;
    link.download = 'table.csv';
    link.hidden = true;
    ($('tableDialog').open ? $('tableDialog') : document.body).append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function applyTableCommand(action) {
  const dialog = $('tableDialog');
  const report = (key) => {
    if (dialog.open) $('tableStatus').textContent = t(key);
    else showToast(t(key));
  };
  if (!canUseEditor() || (!dialog.open && hasModal())) return;
  if (!modules.isEnabled('tables')) {
    if (!dialog.open && action === 'insert') {
      editor.applyFormat('table', { headers: tableHeaders() });
      editor.focus();
    }
    return;
  }
  if (dialog.open) $('tableStatus').textContent = '';
  try {
    const result = editor.tableAction(action, { headers: tableHeaders(), locale: getLanguage() });
    if (!result.ok) { report(tableErrors.get(result.reason) || 'tableFailed'); return; }
    if (action === 'export-csv') { downloadTable(result.csv); return; }
    if (dialog.open) dialog.close();
    editor.focus();
  } catch {
    report(action === 'export-csv' ? 'tableExportFailed' : 'tableFailed');
  }
}

const actions = [
  ...MODES.map((mode) => ({ id: `mode-${mode}`, labelKey: modeLabelKey(mode), run: () => applyMode(mode), available: () => !state.attachment })),
  { id: 'next-mode', labelKey: 'switcherNextMode', run: () => applyMode(nextMode(state.mode)), available: () => !state.attachment },
  { id: 'new-note', labelKey: 'newNote', run: showNewNoteDialog, available: () => Boolean(state.rootPath) },
  { id: 'diagrams', labelKey: 'diagrams', run: () => diagrams?.open(), available: () => diagramsEnabled() && Boolean(state.rootPath) },
  { id: 'table-tools', labelKey: 'tableTools', run: showTableTools, available: () => canUseEditor() && modules.isEnabled('tables') },
  { id: 'table-insert', labelKey: 'tableInsert', run: () => applyTableCommand('insert'), available: canUseEditor },
  { id: 'copy-html', labelKey: 'copyAsHtml', run: copyHtml, available: canCopyHtml },
  { id: 'open-vault', labelKey: IS_TAURI ? 'openVault' : 'connectServer', run: openVaultDialog },
  { id: 'settings', labelKey: 'settings', run: () => showPreferences('general') },
  { id: 'whats-new', labelKey: 'settingsWhatsNew', run: () => showPreferences('whats-new') },
  { id: 'about', labelKey: 'settingsAbout', run: () => showPreferences('about') },
  { id: 'search', labelKey: 'searchTitle', run: () => searchController?.open() },
  { id: 'view-files', labelKey: 'viewFilesTooltip', run: () => applySidebarView('files') },
  { id: 'view-recent', labelKey: 'viewRecentTooltip', run: () => applySidebarView('recent') },
  { id: 'view-bookmarks', labelKey: 'viewBookmarksTooltip', run: () => applySidebarView('bookmarks') },
  { id: 'view-tags', labelKey: 'viewTagsTooltip', run: () => applySidebarView('tags') },
  { id: 'dashboard', labelKey: 'dashboardNavigator', run: showDashboard, available: () => Boolean(state.rootPath) },
];

function runAction(id, context) {
  if (isLocked() || hasModal()) return;
  const action = actions.find((entry) => entry.id === id);
  if (action && (!action.available || action.available())) void action.run(context);
}

function onNativeAction(action) {
  if (action !== 'quit') {
    const command = nativeActionCommand(action, MODES);
    if (command) runAction(command);
    return;
  }
  if (inlineDiagram?.redirectToSession()) return;
  void quitSafely({
    isBusy: () => isLocked() || hasModal(),
    setLocked: (active) => {
      state.quitting = active;
      if (active) selectToken += 1;
      updateInputLock();
      if (!active && state.dirty && !state.noteMissing) scheduleSave();
    },
    isDirty: () => state.dirty,
    saveCurrent: () => saveCurrent(true, true),
    quit: quitApp,
    onSaveError: () => showToast(t('quitSaveRequired')),
    onQuitError: () => showToast(t('quitFailed')),
  });
}

async function init() {
  setLanguage(localStorage.getItem('uiLanguage') || 'fr');
  $('languageSelect').value = getLanguage();
  void showAppVersion();
  applyMode(state.mode);
  applySidebarView(state.view);
  initSidebar({
    loadPreferences,
    savePreferences,
    onRefresh: () => editor.refresh(),
    onPersistenceError: () => showToast(t('preferencesSaveFailed')),
  });
  attachmentViewer = initAttachmentViewer({
    title: $('attachmentTitle'),
    body: $('attachmentBody'), status: $('attachmentStatus'), controls: $('attachmentPages'),
    previous: $('attachmentPrevious'), next: $('attachmentNext'), pageNumber: $('attachmentPageNumber'),
    read: readAttachment,
  });
  $('attachmentCloseBtn').addEventListener('click', () => {
    if (state.attachment) void closeFileTab(state.activeTab);
  });
  galleryLightbox = initGalleryLightbox({
    dialog: $('galleryLightbox'), title: $('galleryLightboxTitle'), image: $('galleryLightboxImage'),
    openButton: $('galleryLightboxOpen'), closeButton: $('galleryLightboxClose'),
    onOpenFile: (path) => void openAttachment(path),
  });
  settings = initSettings({
    dialog: $('settingsDialog'),
    closeButton: $('settingsCloseBtn'),
    tabs: [...document.querySelectorAll('#settingsDialog [data-settings-tab]')],
    panels: [...document.querySelectorAll('#settingsDialog [data-settings-panel]')],
    sidecarToggle: $('showSidecarToggle'),
    moduleToggles: document.querySelectorAll('[data-builtin-module]'),
    whatsNew: $('settingsPanelWhatsNew'),
    about: {
      version: $('aboutVersion'), buildDate: $('aboutBuildDate'),
      runtimeLabel: $('aboutRuntimeLabel'), runtimeVersion: $('aboutRuntimeVersion'), link: $('aboutRepoLink'),
    },
    isSidecarShown: () => state.showSidecar,
    onSidecarChange: (show) => {
      state.showSidecar = show;
      try { localStorage.setItem(SHOW_SIDECAR_KEY, String(show)); } catch { /* préférence locale best-effort */ }
      renderNoteList();
    },
    isModuleEnabled: modules.isEnabled,
    onModuleChange: changeBuiltinModule,
    getRuntimeInfo: getAppInfo,
    // Sur desktop, le lien passe par le navigateur système (plugin opener) ;
    // sur le web, le lien <a target="_blank" rel="noopener noreferrer"> suffit.
    openExternal: IS_TAURI ? async (url) => {
      try {
        const { openUrl } = await import('@tauri-apps/plugin-opener');
        await openUrl(url);
      } catch {
        showToast(t('aboutLinkFailed'));
      }
    } : undefined,
  });
  $('settingsBtn').addEventListener('click', () => showPreferences('general'));
  searchController = initSearch({
    searchNotes: searchCurrentVault,
    reindexVault: reindexCurrentVault,
    onOpen: selectNote,
    onOpenAttachment: openAttachment,
  });
  tasksController = initTasks({
    queryTasks: queryTasksForVault,
    onOpenNote: openNoteAtLine,
    isEnabled: () => modules.isEnabled('tasks'),
  });
  const diagramsSaved = () => { dashboard.invalidate(); refreshLiveEmbeds(); schedulePreview(); };
  inlineDiagram = initInlineDiagram({
    pane: $('editorPane'), panel: $('drawioInlinePanel'), cmHost: $('cmHost'), editor,
    getRoot: () => state.rootPath, isLocked, canEdit: diagramsEnabled, onSaved: diagramsSaved, notify: showToast,
  });
  diagrams = initDiagrams({
    getRoot: () => state.rootPath,
    isLocked,
    canOpen: () => diagramsEnabled() && !inlineDiagram.redirectToSession(),
    hasNote: () => Boolean(state.current && !state.noteMissing && !isLocked()),
    insertLink: (path, embed) => {
      if (state.mode === 'view') applyMode('edit');
      editor.insertDiagramLink(path, embed);
    },
    onSaved: diagramsSaved,
  });
  backlinks = initBacklinks({
    panel: $('backlinksPanel'), status: $('backlinksStatus'), list: $('backlinksList'),
    getBacklinks, onOpen: openNoteAtLine,
  });
  switcher = initQuickSwitcher({
    dialog: $('switcherDialog'), input: $('switcherInput'), list: $('switcherList'), status: $('switcherStatus'),
    closeButton: $('switcherCloseBtn'),
    getNotes: () => isLocked() ? [] : listedNotes(),
    getCommands: () => isLocked() ? [] : actions.filter((action) => !action.available || action.available()),
    captureContext: captureCopyHtmlSelection,
    onChoose: (item, context) => item.path ? selectNote(item.path) : runAction(item.command, context),
  });
  const movePicker = initMovePicker({
    dialog: $('moveDialog'), input: $('moveInput'), list: $('moveFolders'), status: $('moveStatus'),
    source: $('moveSource'), closeButton: $('moveCloseBtn'), submitButton: $('moveSubmitBtn'),
    begin: beginMoveNote, end: endMoveNote, getFolders: listFolders, onMove: commitMoveNote,
    focusNote: () => state.mode === 'view' ? $('previewPane').focus() : editor.focus(),
    notify: showToast,
  });
  $('moveNoteBtn').addEventListener('click', movePicker.open);
  let menuLifetime;
  function listenToMenu() {
    if (!IS_TAURI) return;
    const controller = new AbortController();
    menuLifetime = controller;
    void subscribeMenuActions(onNativeAction, controller.signal).catch(() => {
      if (!controller.signal.aborted) console.warn('Could not subscribe to native menu actions.');
    });
  }
  listenToMenu();
  window.addEventListener('pagehide', () => { stopWatchingVault(); menuLifetime?.abort(); });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    watchVault();
    listenToMenu();
  });
  if (IS_TAURI) {
    updaterController = createUpdaterController({
      isTauri: IS_TAURI,
      isDirty: () => state.dirty || state.moving || inlineDiagram.active,
      saveCurrent: () => inlineDiagram.active ? false : saveCurrent(true),
      t,
    });
    updaterController.init();
  }

  if (!IS_TAURI) {
    $('openVaultBtn').hidden = true;
    $('welcomeDefaultBtn').hidden = true;
    $('welcomeOpenBtn').textContent = t('connectServer');
    $('tokenField').hidden = false;
    $('tokenInput').value = getWebToken();
    $('tokenInput').addEventListener('change', async (e) => {
      const input = e.target;
      const previous = getWebToken();
      const next = (input.value || '').trim();
      if (next === previous) return;
      if (inlineDiagram.redirectToSession()) { input.value = previous; return; }

      // L'ancienne identité doit rester active jusqu'à la fin de la sauvegarde.
      input.disabled = true;
      let saved = false;
      try {
        saved = await saveCurrent(true);
      } catch {
        // Une sauvegarde interrompue interdit tout changement d'identité.
      }
      if (!saved || state.dirty || isLocked() || inlineDiagram.active) {
        input.value = previous;
        input.disabled = false;
        return;
      }

      try {
        localStorage.removeItem(SIDEBAR_STORAGE_KEY);
      } catch {
        input.value = previous;
        input.disabled = false;
        return;
      }
      setWebToken(next);
      // Change d'identité runtime : recharge les préférences sans réutiliser celles du token précédent.
      window.location.reload();
    });
  }

  $('openVaultBtn').addEventListener('click', openVaultDialog);
  $('welcomeOpenBtn').addEventListener('click', openVaultDialog);
  $('welcomeDefaultBtn').addEventListener('click', openDefaultVault);
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyMode(btn.dataset.mode));
  });
  document.querySelectorAll('.format-bar button[data-format]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (!canUseEditor() || hasModal()) return;
      if (btn.dataset.format === 'table') {
        if (!modules.isEnabled('tables')) applyTableCommand('insert');
        return;
      }
      editor.applyFormat(btn.dataset.format);
      editor.focus();
    });
  });
  $('tableToolsBtn').addEventListener('click', showTableTools);
  $('tableCloseBtn').addEventListener('click', () => $('tableDialog').close());
  $('tableForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('tableDialog').open) applyTableCommand($('tableCommand').value);
  });
  $('externalLinkBtn').addEventListener('mousedown', (event) => event.preventDefault());
  $('externalLinkBtn').addEventListener('click', showExternalLinkDialog);
  $('externalLinkCancel').addEventListener('click', () => $('externalLinkDialog').close('cancel'));
  $('externalLinkForm').addEventListener('submit', submitExternalLink);
  $('externalLinkDialog').addEventListener('close', () => {
    if ($('externalLinkDialog').open) return;
    externalLinkContext = undefined;
    if (canUseEditor() && !hasModal()) editor.focus();
  });
  const languageToggles = [...document.querySelectorAll('[data-spellcheck-language]')];
  for (const control of languageToggles) control.addEventListener('change', () => {
    const { persisted } = spelling.setLanguages(languageToggles.filter((input) => input.checked).map((input) => input.dataset.spellcheckLanguage));
    editor.setSpellcheckLanguages(spelling.getLanguages());
    $('spellcheckStatus').textContent = persisted === false ? t('settingsModulesNotSaved') : '';
  });
  drawingButtons.forEach((button) => {
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => void createDrawingInNote(button.dataset.createDiagram));
  });
  $('languageSelect').addEventListener('change', (e) => {
    setLanguage(e.target.value);
    renderMarkdownNoteCount($('markdownNoteCount'), { ...state, notes: listedNotes() });
    settings?.refresh();
    searchController?.refreshStatus();
    tasksController?.refresh();
    updaterController?.refreshLanguage();
    setStatus(statusKey, statusClass);
    backlinks?.refreshLanguage();
    switcher?.refresh();
    inlineDiagram.refreshLanguage();
    editor.redrawInlineDiagrams();
    renderNoteList();
    renderTabs();
    dashboard.refreshLocale();
    translateEmbedErrors($('preview'));
    translateEmbedErrors($('cmHost'));
    if (IS_TAURI) void syncMenu(getLanguage(), state.mode);
  });
  $('noteFilter').addEventListener('input', (e) => {
    state.revealedFolder = '';
    state.filter = e.target.value;
    renderNoteList();
  });
  $('viewFilesBtn').addEventListener('click', () => applySidebarView('files'));
  $('viewRecentBtn').addEventListener('click', () => applySidebarView('recent'));
  $('viewBookmarksBtn').addEventListener('click', () => applySidebarView('bookmarks'));
  $('viewTagsBtn').addEventListener('click', () => applySidebarView('tags'));
  $('dashboardBtn').addEventListener('click', () => state.dashboard ? applySidebarView(state.view) : showDashboard());
  applySidebarView(state.view);
  $('newNoteBtn').addEventListener('click', showNewNoteDialog);
  $('newNoteCancel').addEventListener('click', () => $('newNoteDialog').close('cancel'));
  $('newFolderCancel').addEventListener('click', () => $('newFolderDialog').close('cancel'));
  $('newFolderDialog').addEventListener('cancel', (event) => { if (folderContext?.busy) event.preventDefault(); });
  $('newFolderForm').addEventListener('submit', submitNewFolder);
  $('newNoteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dialog = $('newNoteDialog');
    if (!dialog.open || $('newNoteCreate').disabled || !sameDialogVault(newNoteContext)) return;
    const title = $('newNoteTitleInput').value.trim();
    if (!title) return;
    const folder = $('newNoteFolder').value;
    dialog.close('create');
    const epoch = state.vaultEpoch;
    const rootPath = state.rootPath;
    pendingCrud += 1;
    $('moveNoteBtn').disabled = true;
    try {
      const created = await createNote(folder, title, rootPath);
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      await refreshList();
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      refreshDerivedViews();
      if (!isLocked()) await selectNote(created.relativePath);
    } catch (err) {
      showToast(String(err));
    } finally {
      pendingCrud -= 1;
      $('moveNoteBtn').disabled = !canMoveNote();
    }
  });
  $('deleteNoteBtn').addEventListener('click', () => {
    if (isLocked() || state.dashboard || !state.current || inlineDiagram.redirectToSession()) return;
    const dialog = $('deleteDialog');
    dialog.returnValue = '';
    $('deleteNoteName').textContent = state.current.relativePath;
    dialog.showModal();
  });
  $('deleteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dialog = $('deleteDialog');
    const action = e.submitter?.value || dialog.returnValue;
    if (action !== 'delete' || !state.current || isLocked()) return;
    dialog.close(action);
    const current = state.current;
    const rel = current.relativePath;
    const revision = editRevision;
    const epoch = state.vaultEpoch;
    const rootPath = state.rootPath;
    pendingCrud += 1;
    $('moveNoteBtn').disabled = true;
    try {
      await deleteNote(rel, rootPath);
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      // Le backend a déjà retiré la note du fichier de favoris.
      state.bookmarks = state.bookmarks.filter((p) => p.toLowerCase() !== rel.toLowerCase());
      if (current === state.current && !isLocked()) {
        if (editRevision !== revision && state.dirty) markCurrentMissing();
        else dropMissingCurrent();
      }
      state.recentOpened = state.recentOpened.filter((path) => path !== rel);
      await refreshList();
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      refreshDerivedViews();
      showToast(t('deleted'));
    } catch (err) {
      showToast(String(err));
    } finally {
      pendingCrud -= 1;
      $('moveNoteBtn').disabled = !canMoveNote();
    }
  });
  $('previewPane').addEventListener('scroll', () => {
    if (state.mode !== 'split' || syncingScroll) return;
    syncingScroll = true;
    const pane = $('previewPane');
    const max = pane.scrollHeight - pane.clientHeight;
    const ratio = max > 0 ? pane.scrollTop / max : 0;
    const scroller = $('cmHost').querySelector('.cm-scroller');
    if (scroller) scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight);
    requestAnimationFrame(() => { syncingScroll = false; });
  }, { passive: true });

  $('preview').addEventListener('click', (e) => {
    const link = e.target.closest('a[href^="vault-note:"], a[href^="vault-diagram:"]');
    if (!link) {
      if (state.mode === 'split' && !e.target.closest('.note-embed') && !window.getSelection()?.toString()) {
        const el = e.target.closest('h1,h2,h3,h4,h5,h6,li,p,td,th,pre,blockquote');
        if (el) jumpPreviewToSource(el);
      }
      return;
    }
    e.preventDefault();
    openWikiLink(link, e);
  });

  const modeShortcutIds = [...MODES.map((mode) => `mode-${mode}`), 'next-mode'];
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || hasModal() || state.attachment || state.dashboard) return;
    const id = commandForEvent(e, modeShortcutIds);
    if (!id) return;
    e.preventDefault();
    if (id === 'next-mode') applyMode(nextMode(state.mode));
    else applyMode(id.slice('mode-'.length));
  });

  const savedPath = localStorage.getItem('vaultPath');
  if ((IS_TAURI && savedPath) || !IS_TAURI) {
    setVaultTransition(true);
    try { setVault(await (IS_TAURI ? openVault(savedPath) : openServerVault())); }
    catch (e) {
      if (IS_TAURI) localStorage.removeItem('vaultPath');
      if (e.status === 401) showToast(t('tokenRequired'));
    } finally {
      setVaultTransition(false);
    }
  } else {
    updateInputLock();
  }

  // Échec réseau non bloquant : le contrôleur capture et journalise l'erreur.
  if (updaterController) void updaterController.checkForUpdates({ startup: true });
}

init();
