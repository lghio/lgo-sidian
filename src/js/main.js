import { open } from '@tauri-apps/plugin-dialog';
import {
  IS_TAURI, getWebToken, setWebToken,
  createDefaultVault, createNote, deleteNote, getAppInfo,
  listNotes, loadPreferences, openServerVault, openVault, readNote, readDiagram,
  renderMarkdown, saveNote, savePreferences, searchNotes, reindexVault, createDiagram,
  listBookmarks, toggleBookmark, queryTasks, getBacklinks, getOutgoingLinks, getUnlinkedMentions, linkMention,
  subscribeVaultEvents,
  setMenuState, subscribeMenuActions, quitApp,
  listFolders, moveNote, moveImage, renameFolder, renameAttachment, updateLinks, createFolder, listDashboard,
  listTags, getTagTree, saveTagTree, getFileStyles, saveFileStyles,
  listAttachments, readAttachment, listGalleryImages, saveAttachment, revealNote, exportDrawing,
  listDiagrams, deleteDiagram, revealDiagram, getIndexStatus, getOcrStatus,
} from './transport.js';
import { initOcrSettings } from './ocrSettings.js';
import {
  MAX_ATTACHMENT_UPLOAD_BYTES, attachmentFolder, attachmentLinksText, attachmentSaveErrorKey,
  createAttachmentSettings, pickImageFiles, createPasteNameSettings, expandPasteName, frontmatterImageNameKey,
} from './attachmentPaste.js';
import { createTagTreeView } from './tagTreeView.js';
import {
  normalizeBookmarkList, isBookmarked, bookmarkedNotes,
} from './bookmarks.js';
import { getLanguage, setLanguage, t } from './i18n.js';
import { MODES, MODE_ICONS, modeLabelKey, normalizeMode, nextMode } from './modes.js';
import { createEditor } from './editor.js';
import {
  applyAppVersion, decodeWikiTarget, filterSidecarNotes, formatDate, formatDateTime, isSidecarPath,
  parseStoredStringArray, showToast, SHOW_SIDECAR_KEY,
} from './utils.js';
import { initSidebar, renderMarkdownNoteCount, SIDEBAR_STORAGE_KEY } from './sidebar.js';
import {
  bindSidebarRail, buildVaultTree, countVaultTreeItems, readSidebarPref, setTreeBranch, sidebarSortKey, sortSidebarEntries,
  syncSidebarDirection, writeSidebarPref,
} from './sidebarControls.js';
import { initSearch } from './search.js';
import { initTasks } from './tasks.js';
import { selectFileSafely, navigateToNoteLine } from './noteSelection.js';
import { changeVaultSafely } from './vaultTransition.js';
import { createUpdaterController } from './updater.js';
import { initBacklinks } from './backlinks.js';
import { initOutgoingLinks, initUnlinkedMentions } from './linkPanes.js';
import { initQuickSwitcher } from './quickSwitcher.js';
import { commandForEvent } from './shortcuts.js';
import { batchVaultEvents, reconcileWatchedNote } from './vaultWatcher.js';
import { createMenuStateSync, nativeActionCommand, quitSafely } from './nativeMenu.js';
import { memoizeEmbedRenderer, translateEmbedErrors } from './embeds.js';
import { errorKey, initDiagrams } from './diagrams/dialog.js';
import { initInlineDiagram } from './diagrams/inlineDiagram.js';
import { createDrawingExportSettings, initDrawingView } from './diagrams/drawingView.js';
import { excalidrawNoteFor, loadEmbeddedFiles, newExcalidrawNote, VAULT_PATH_MIME } from './diagrams/excalidrawNote.js';
import { loadDiagramEngine } from './diagrams/engines.js';
import { createEmbeddedDiagram, newDiagramPath } from './diagrams/insertDiagram.js';
import {
  cacheMissingDiagramReads, createDiagramPreviewLoader, createExcalidrawMarkdownPreviewLoader,
  hydrateDiagramPreviews, hydrateExcalidrawMarkdownPreviews,
  prepareExcalidrawNotePreview, hydrateExcalidrawNotePreview,
} from './diagrams/previews.js';
import { decodeDiagramLink } from './diagrams/paths.js';
import { createDiagramSidebar } from './diagrams/sidebarView.js';
import {
  diagramFileKind, diagramLinkText, diagramRenameSuffix, diagramRevealTarget, diagramTitle, isDiagramFileKind,
  onlyNativeDiagrams, suggestDiagramPath, touchesDiagramView,
} from './diagrams/sidebarModel.js';
import { initFolderCombobox, initMovePicker, moveErrorKey, moveNoteSafely, normalizeRenameInput } from './moveNote.js';
import { absoluteVaultPath, copyText } from './filePath.js';
import { iconMarkup, setupFormatToolbar } from './formatToolbar.js';
import { setupTableToolbar } from './tableToolbar.js';
import {
  applyFileStyle, buildFileMeta, emptyFileStyles, normalizeFileStyles, relocateFileStyles, resolveFileStyle,
  rulesNeedMeta, withItemStyle,
} from './fileStyles.js';
import { createFileStylePicker, initFileStyleSettings } from './fileStyleDialog.js';
import { historyTarget, renameInHistory, stepTabHistory } from './tabHistory.js';
import { attachmentMime, initAttachmentViewer, matchesAttachment } from './attachments.js';
import { createVaultGallery } from './vaultGallery.js';
import { createGalleryHydrator, initGalleryLightbox } from './gallery.js';
import { createVaultImageHydrator } from './vaultImages.js';
import { hydrateRich, renderMermaidThumbnail } from './richRender.js';
import { initSettings } from './settings.js';
import { createThemeController } from './theme.js';
import { createBuiltinModules } from './builtinModules.js';
import { copyMarkdownAsHtml } from './copyAsHtml.js';
import { highlightHtmlForExport } from './codeHighlight.js';
import { createDashboard, isDashboardAccessRefusal } from './dashboard.js';
import { createUtilityTabs, UTILITY_TABS } from './utilityTabs.js';
import { createIndexStatusView } from './indexStatus.js';
import { refreshHelpShortcuts } from './help.js';
import { createFileContextMenu, opensInNewTab } from './fileContextMenu.js';
import { externalMarkdownLink } from './externalLink.js';
import { createSpellcheckSettings } from './spellcheckSettings.js';
import { createOutlineView } from './outlineView.js';
import { createDetailPanel, DETAIL_BLOCKS, migrateSidebarView } from './detailPanel.js';
import { formatNoteStats, noteStats } from './wordCount.js';
import { createFrontmatter, parseProperties } from './properties.js';
import { openAddProperty, renderProperties, requestAddProperty } from './propertiesView.js';
import '../css/dashboard.css';
import '../css/fileWorkspace.css';
import '../css/utilityPanels.css';
import '../css/tagTreeView.css';
import '../css/diagramSidebar.css';
import '../css/sidebarControls.css';
import '../css/vaultGallery.css';

const $ = (id) => document.getElementById(id);
const drawingButtons = document.querySelectorAll('.format-bar button[data-create-diagram]');
const topDiagramButtons = ['topNewExcalidrawBtn', 'topNewDrawioBtn', 'topImportDiagramBtn'];
const modules = createBuiltinModules();
const spelling = createSpellcheckSettings();
const attachmentSettings = createAttachmentSettings();
const pasteNameSettings = createPasteNameSettings();
const drawingExportSettings = createDrawingExportSettings();
const diagramsEnabled = () => modules.isEnabled('diagrams');
// « outline » a rejoint le panneau de détails (detailPanel.js) ; ancienne préférence migrée.
const SIDEBAR_VIEWS = ['files', 'recent', 'bookmarks', 'tags', 'diagrams'];
const SIDEBAR_FILTER_LABELS = {
  files: 'filterFiles', recent: 'filterRecent', bookmarks: 'filterFavorites',
  tags: 'filterTags', diagrams: 'filterDiagrams', images: 'filterImages',
};
const BOOKMARK_SORT_KEY = 'bookmarkView.sort';
const BOOKMARK_REVERSE_KEY = 'bookmarkView.reverseSort';
let bookmarkSort = sidebarSortKey(readSidebarPref(localStorage, BOOKMARK_SORT_KEY));
let bookmarkReversed = readSidebarPref(localStorage, BOOKMARK_REVERSE_KEY) === 'true';
const TAG_SORT_KEY = 'tagView.sort';
const TAG_REVERSE_KEY = 'tagView.reverseSort';
let tagSort = sidebarSortKey(readSidebarPref(localStorage, TAG_SORT_KEY));
let tagReversed = readSidebarPref(localStorage, TAG_REVERSE_KEY) === 'true';
migrateSidebarView(localStorage);

const state = {
  notes: [],
  attachments: [],
  attachmentStatus: 'loading',
  folders: [],
  revealedFolder: '',
  revealedFile: '',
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
  tabs: [],
  activeTab: null, // File tab retained behind a utility view.
  recentOpened: [],
  saveTimer: null,
  previewTimer: null,
  filter: '',
  view: SIDEBAR_VIEWS.includes(localStorage.getItem('sidebarView'))
    ? localStorage.getItem('sidebarView')
    : 'files',
  bookmarks: [],
  fileStyles: emptyFileStyles(),
  fileMeta: null,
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
// Images `![[img.png]]` / `![](img.png)` de l'aperçu et du Live Preview (URL blob).
const vaultImages = createVaultImageHydrator({ read: (path) => readAttachment(path, state.rootPath) });
const openVaultImage = (path) => { if (path && !isLocked() && !hasModal()) void openAttachment(path); };

let syncingScroll = false;
let searchController = null;
let attachmentViewer;
let tasksController = null;
let updaterController = null;
let diagrams = null;
let inlineDiagram;
let drawingView;
let creatingDrawing = false;
let switcher = null;
let openMovePicker = null;
let settings;
let backlinks = null;
let outgoingLinks = null;
let unlinkedMentions = null;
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
let webSaveRejection;
let webAccessRejected = false;
let serverTokenReloading = false;
let pendingCrud = 0;
let treeRename = null;
let headerRename = null;
let bookmarkToken = 0;
let fileStylesToken = 0;
let fileMetaToken = 0;
let fileMetaTimer = 0;
let fileStylePicker = null;
let fileStyleSettings = null;
let styleRenderPending = false;
let statusKey = 'noNote';
let statusClass = '';
const syncMenu = createMenuStateSync(setMenuState);
const isLocked = () => state.vaultTransition || state.quitting || state.moving || serverTokenReloading;
const contextMenu = createFileContextMenu($('fileContextMenu'), t, () => !isLocked() && !hasModal());
const utilityTabs = createUtilityTabs();
const indexStatus = createIndexStatusView({
  panel: $('index-panel'), t, getLang: getLanguage, getIndexStatus, getOcrStatus, reindexCurrentVault,
  onBusyChange: (busy) => {
    // A running rebuild stays visible on the toolbar even after leaving the Indexing tab.
    const button = $('indexBtn');
    button.classList.toggle('is-busy', busy);
    button.setAttribute('aria-busy', String(busy));
  },
});
const ocrSettings = initOcrSettings({ getOcrStatus, t });
const dashboard = createDashboard({
  panel: $('dashboard-panel'), listDashboard, getLang: getLanguage,
  onOpen: (file) => {
    // Diagrammes natifs : fenêtre Diagrammes (si le module est actif).
    if (file.kind === 'diagram') {
      if (diagramsEnabled()) diagrams?.open(file.relativePath);
      return;
    }
    void activateFile(file.relativePath, file.kind, { newTab: true });
  },
  canOpenDiagrams: diagramsEnabled,
  // Miniatures : lecture paresseuse via le transport habituel (token côté web).
  readImage: async (path, rootPath) => {
    const { type, bytes } = await readAttachment(path, rootPath);
    return new Blob([bytes], { type });
  },
});

// Vue « Diagrammes » : un item par fichier diagramme et par note Mermaid.
const diagramSidebar = createDiagramSidebar({
  list: $('noteList'),
  bar: $('diagramViewBar'),
  chips: $('diagramFamilies'),
  t,
  listDiagrams,
  readNote,
  readAttachment,
  renderMermaid: renderMermaidThumbnail,
  getRoot: () => state.rootPath,
  getFilter: () => state.filter,
  getImageFiles: () => new Map(state.attachments.map((file) => [file.relativePath, file.modifiedAt])),
  isActive: () => state.view === 'diagrams' && Boolean(state.rootPath),
  isCurrentPath: (path) => (state.attachment ?? state.current?.relativePath) === path,
  open: openDiagramEntry,
  menuEntries: diagramMenuEntries,
  bindMenu: (...args) => contextMenu.bind(...args),
  dragMime: VAULT_PATH_MIME,
  formatDate,
  renameField: diagramRenameField,
  requestRender: renderNoteList,
});

const vaultGallery = createVaultGallery({
  $, t, getLanguage, readAttachment, canOpen: () => !isLocked() && !hasModal(),
  onReveal: (path) => revealFileInTree(path, { attachment: true, revealFrom: 'gallery' }),
  onCopyPath: (path) => void copyFilePath(path),
  onMove: (path) => void openMovePicker?.(undefined, path),
  onRefresh: () => void refreshAttachments(),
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
    const details = [folder, tagSort === 'date' && formatDateTime(meta.modifiedAt)].filter(Boolean).join(' · ');
    return renderNoteItem(meta, details, 'tags');
  },
  requestRender: () => { if (state.view === 'tags') renderNoteList(); },
  onError: showToast,
});

function syncPreviewScroll() {
  if (state.mode !== 'split' || syncingScroll || utilityTabs.active || !state.current) return;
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
  getTags: () => vaultTagNames(),
  getAttachments: () => (isLocked() ? [] : state.attachments),
  diagramContext: {
    open: (path, position) => void openInlineDiagram(path, position),
    update: () => inlineDiagram?.update(),
    language: getLanguage,
  },
  onScroll: syncPreviewScroll,
  onSelection: () => scheduleNoteInfo(120),
  onChange: (content) => {
    if (!state.current) return;
    state.current.content = content;
    state.dirty = true;
    editRevision += 1;
    showUnsaved();
    scheduleNoteInfo();
    if (isLocked()) return;
    if (!state.noteMissing) scheduleSave();
    schedulePreview();
  },
  onSave: () => saveCurrent(true),
  onFiles: (dataTransfer, kind, track) => pasteImageFiles(dataTransfer, kind, track),
});

function setStatus(key, cls = '') {
  statusKey = key;
  statusClass = cls;
  const el = $('saveStatus');
  el.textContent = t(key);
  el.className = `save-status ${cls}`.trim();
  refreshServerConnectionHelp();
}

function showUnsaved() {
  if (state.noteMissing) setStatus('noteDeletedDirty', 'error');
  else if (webSaveRejection?.target.current === state.current) setStatus('serverTokenSaveStatus', 'error');
  else setStatus('unsaved', 'dirty');
}

// ---- Plan de la note (panneau de détails) et compteur de mots (en-tête) ----
// Calculés hors du chemin de saisie : délai + requestIdleCallback quand disponible.
const hasOutlineNote = () => Boolean(state.current) && !utilityTabs.active && !state.attachment;
const outlineView = createOutlineView({
  list: $('detailOutlineList'), preview: $('preview'), previewPane: $('previewPane'), editor, t, getLanguage,
  getText: () => editor.getValue(),
  hasNote: hasOutlineNote,
  getNoteKey: () => (hasOutlineNote() ? `${state.activeTab?.id ?? ''}:${state.current.relativePath}` : ''),
  getFilter: () => '',
  getMode: () => state.mode,
  canNavigate: () => hasOutlineNote() && !isLocked() && !hasModal() && !inlineDiagram?.redirectToSession(),
});
// Panneau de détails : registre de blocs (ordre/activation persistés), bouton d'en-tête.
const detailBlockElement = (id) => document.querySelector(`#detailBlocks [data-detail-block="${id}"]`);
const detailPanel = createDetailPanel({
  panel: $('detailPanel'), container: $('detailBlocks'), toggleButton: $('detailPanelBtn'),
  closeButton: $('detailCloseBtn'), settingsButton: $('detailSettingsBtn'), settings: $('detailSettings'),
  blocks: DETAIL_BLOCKS.map((block) => ({ ...block, element: detailBlockElement(block.id) })), t,
  onChange: ({ visible }) => { if (visible.includes('outline')) outlineView.render(); },
});
const outlineShown = () => detailPanel.isBlockVisible('outline');
let noteInfoTimer;
let noteInfoIdle;
let statsCache = { text: null, stats: null };

function renderWordCount() {
  const el = $('wordCount');
  if (!hasOutlineNote()) {
    el.hidden = true;
    el.textContent = '';
    statsCache = { text: null, stats: null };
    return;
  }
  const text = editor.getValue();
  const ranges = state.mode === 'view' ? [] : editor.selectionRanges();
  let stats = !ranges.length && statsCache.text === text ? statsCache.stats : null;
  if (!stats) {
    stats = noteStats(text, ranges);
    if (!ranges.length) statsCache = { text, stats };
  }
  el.textContent = formatNoteStats(stats, t, getLanguage());
  el.title = t(stats.selection ? 'wordCountSelectionTitle' : 'wordCountNoteTitle');
  el.classList.toggle('is-selection', stats.selection);
  el.hidden = false;
}

function updateNoteInfo() {
  clearTimeout(noteInfoTimer);
  if (noteInfoIdle !== undefined) window.cancelIdleCallback?.(noteInfoIdle);
  noteInfoIdle = undefined;
  renderWordCount();
  if (outlineShown()) outlineView.render();
}

function scheduleNoteInfo(delay = 250) {
  clearTimeout(noteInfoTimer);
  if (noteInfoIdle !== undefined) window.cancelIdleCallback?.(noteInfoIdle);
  noteInfoIdle = undefined;
  noteInfoTimer = setTimeout(() => {
    if (!window.requestIdleCallback) return updateNoteInfo();
    noteInfoIdle = window.requestIdleCallback(() => { noteInfoIdle = undefined; updateNoteInfo(); }, { timeout: 400 });
  }, delay);
}

function applyMode(mode, { remember = true } = {}) {
  if (utilityTabs.active || state.attachment) return;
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
  scheduleNoteInfo(0);
  if (IS_TAURI) void syncMenu(getLanguage(), state.mode);
}

// ---- Arborescence du vault (dossiers pliables + notes) ----

const TREE_OPEN_KEY = 'vaultTreeOpen';
const treeOpenFolders = new Set(parseStoredStringArray(localStorage.getItem(TREE_OPEN_KEY)));
const treeFilterClosed = new Set();
let treeFilterQuery = '';
let fileTree = null;

function persistTreeState() {
  try { localStorage.setItem(TREE_OPEN_KEY, JSON.stringify([...treeOpenFolders])); }
  catch { /* The tree stays expanded in memory when storage is unavailable. */ }
}

// Dossiers parents d'un chemin relatif : 'a/b/c.md' -> ['a', 'a/b']
function ancestorsOf(relativePath) {
  const parts = relativePath.split('/');
  const out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
  return out;
}

function expandFileAncestors(path) {
  const folders = ancestorsOf(path);
  let changed = false;
  for (const folder of folders) {
    if (!treeOpenFolders.has(folder)) {
      treeOpenFolders.add(folder);
      changed = true;
    }
    if (treeFilterClosed.delete(folder)) changed = true;
  }
  if (changed) persistTreeState();
  return changed;
}

const treeFolderMatches = (path, filter) => path.toLowerCase().includes(filter);

function renderTreeFolder(folder, filter, physicalFolders, temporarySidecar) {
  const filtered = Boolean(filter);
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tree-folder';
  btn.title = folder.path;
  const folds = filtered ? treeFilterClosed : treeOpenFolders;
  const expanded = folds.has(folder.path) !== filtered;
  btn.setAttribute('aria-expanded', String(expanded));
  const arrow = document.createElement('span');
  arrow.className = 'tree-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '▶';
  const label = document.createElement('span');
  label.className = 'tree-label';
  label.textContent = folder.name;
  const count = document.createElement('span');
  count.className = 'tree-count';
  const containsTemporarySidecar = temporarySidecar?.startsWith(`${folder.path}/`);
  count.textContent = String(countVaultTreeItems(folder) - (containsTemporarySidecar ? 1 : 0));
  btn.append(arrow, label, count);
  const updateFolderIcon = styleTreeButton(btn, folder.path, true, { folderExpanded: expanded, before: label });
  const group = document.createElement('ul');
  group.className = 'tree-group';
  group.hidden = !expanded;
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-expanded') !== 'true';
    setTreeBranch(folds, folder.path, next, filtered);
    if (!filtered) persistTreeState();
    btn.setAttribute('aria-expanded', String(next));
    group.hidden = !next;
    updateFolderIcon?.(next);
  });
  for (const sub of folder.folders) group.appendChild(renderTreeFolder(sub, filter, physicalFolders, temporarySidecar));
  for (const note of folder.notes) group.appendChild(renderTreeItem(note, filtered));
  const row = document.createElement('div');
  row.className = 'file-folder-row';
  if (filtered && treeFolderMatches(folder.path, filter)) row.classList.add('file-filter-match');
  row.append(btn);
  if (physicalFolders.has(folder.path)) {
    contextMenu.bind(row, btn, folder.name, [
      { key: 'newNoteInFolder', run: () => void showNewNoteDialog(folder.path) },
      { key: 'newFolderTitle', run: () => showNewFolderDialog(folder.path) },
      { key: 'renameFolder', run: () => startFolderRename(folder.path) },
      { key: 'fileStyleMenu', run: () => void editFileStyle(folder.path) },
      ...pathMenuEntries(folder.path),
    ]);
    btn.addEventListener('keydown', (event) => {
      if (event.key !== 'F2' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      startFolderRename(folder.path);
    });
  }
  if (treeRename?.folder && treeRename.path === folder.path) {
    btn.hidden = true;
    row.append(renameInput(folder.path, treeRename, () => {
      treeRename = null;
      renderNoteList();
    }, renameFolderTo));
  }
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

// Ligne commune aux notes et pièces jointes.
function renderNoteItem(note, subText, origin) {
  const path = note.relativePath;
  const fromCollection = origin === 'bookmarks' || origin === 'tags';
  const mime = attachmentMime(path);
  const isAttachment = Boolean(mime);
  const isImage = mime?.startsWith('image/');
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'note-item';
  btn.title = path;
  if (origin === 'files' && state.revealedFile === path) btn.classList.add('is-revealed');
  btn.setAttribute('aria-current', String((state.attachment ?? state.current?.relativePath) === path));
  btn.textContent = note.name;
  const sub = document.createElement('span');
  sub.className = 'note-sub';
  sub.textContent = subText;
  btn.appendChild(sub);
  styleTreeButton(btn, path, false, origin === 'files' ? { fallbackPath: path } : undefined);
  // Drag a file onto a drawing (link or image) or into the editor (Obsidian wiki link).
  btn.draggable = true;
  btn.addEventListener('dragstart', (event) => {
    const target = /\.md$/i.test(note.relativePath) ? note.relativePath.slice(0, -3) : note.relativePath;
    event.dataTransfer.setData(VAULT_PATH_MIME, note.relativePath);
    event.dataTransfer.setData('text/plain', `${isAttachment ? '!' : ''}[[${target}]]`);
    event.dataTransfer.effectAllowed = 'copyLink';
  });
  const openFile = (newTab, keepSidebarView = false) =>
    void activateFile(path, isAttachment ? 'attachment' : 'note', { newTab, keepSidebarView });
  btn.addEventListener('click', (event) => {
    // macOS may deliver Ctrl+click as contextmenu; Cmd+click is the direct action.
    if (event.ctrlKey && !event.metaKey && /Mac/.test(navigator.platform)) return;
    const plainClick = event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    openFile(opensInNewTab(event), fromCollection && plainClick);
  });
  li.appendChild(btn);
  if (!isAttachment) li.appendChild(renderBookmarkButton(note));
  const renamable = /\.md$/i.test(path);
  const rename = () => (isAttachment ? startAttachmentRename : startTreeRename)(note.relativePath);
  if (renamable || isAttachment) btn.addEventListener('keydown', (event) => {
    if (event.key !== 'F2' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    rename();
  });
  contextMenu.bind(li, btn, note.name, [
    { key: 'openFileInNewTab', run: () => openFile(true) },
    fromCollection && {
      key: 'revealInFilesView',
      run: () => revealFileInTree(path, { attachment: isAttachment, revealFrom: origin }),
    },
    (renamable || isAttachment) && { key: 'renameFile', run: rename },
    renamable && { key: 'moveFile', run: () => void moveFileTo(note.relativePath) },
    isImage && { key: 'moveFile', run: () => void openMovePicker?.(undefined, note.relativePath) },
    renamable && { key: 'copyFile', run: () => void openMovePicker?.(note.relativePath) },
    renamable && IS_TAURI && {
      key: 'revealInExplorer',
      run: () => void revealNote(note.relativePath, state.rootPath).catch((err) => showToast(String(err))),
    },
    { key: 'fileStyleMenu', run: () => void editFileStyle(note.relativePath) },
    ...pathMenuEntries(note.relativePath),
    !isAttachment && renamable && { key: 'deleteNoteMenu', run: () => askDelete(path) },
  ]);
  if (treeRename?.path === note.relativePath) {
    btn.hidden = true;
    li.insertBefore(renameInput(note.relativePath, treeRename, () => {
      treeRename = null;
      renderNoteList();
      [...$('noteList').querySelectorAll('.note-item')].find((item) => item.title === note.relativePath)
        ?.focus({ preventScroll: true });
    }, isAttachment ? renameAttachmentTo : commitNoteRename), btn);
  }
  return li;
}

function renderTreeItem(note, filtered) {
  const row = renderNoteItem(note, formatDate(note.modifiedAt), 'files');
  // Les notes et pièces jointes de l'arbre ont déjà passé leurs filtres respectifs.
  if (filtered) row.classList.add('file-filter-match');
  return row;
}

// ---- Vue « Diagrammes » : ouverture, menu contextuel, renommage, corbeille ----

// Ouvrir depuis la vue « Diagrammes » la laisse affichée (comme Favoris/Tags) ;
// « Révéler dans la vue Fichiers » reste disponible au clic droit.
function openDiagramEntry(entry, { newTab = false } = {}) {
  const path = entry.relativePath;
  const keepSidebarView = true;
  if (entry.kind === 'excalidraw' || entry.kind === 'drawio') {
    if (diagramsEnabled()) diagrams?.open(path);
  } else if (entry.kind === 'drawioSvg' || entry.kind === 'drawioPng') {
    void activateFile(path, 'attachment', { newTab, keepSidebarView });
  } else if (entry.kind === 'mermaid' && !newTab) {
    void navigateToNoteLine({
      ...noteLineNavigation,
      path, line: entry.mermaidLine,
      selectNote: (target) => activateFile(target, 'note', { keepSidebarView }),
    });
  } else {
    void activateFile(path, 'note', { newTab, keepSidebarView });
  }
}

function diagramMenuEntries(entry) {
  const path = entry.relativePath;
  const file = isDiagramFileKind(entry.kind);
  const tabbable = !['excalidraw', 'drawio'].includes(entry.kind);
  const reveal = diagramRevealTarget(entry);
  return [
    { key: 'diagramMenuOpen', run: () => openDiagramEntry(entry) },
    tabbable && { key: 'openFileInNewTab', run: () => openDiagramEntry(entry, { newTab: true }) },
    reveal && {
      key: 'revealInFilesView',
      run: () => revealFileInTree(reveal.path, { attachment: reveal.attachment, revealFrom: 'diagrams' }),
    },
    { key: 'renameFile', run: () => diagramSidebar.startRename(path) },
    { key: 'diagramMenuDelete', run: () => askDelete(path, { diagram: file }) },
    IS_TAURI && {
      key: 'revealInExplorer',
      run: () => void (file ? revealDiagram : revealNote)(path, state.rootPath).catch((err) => showToast(String(err))),
    },
    { key: 'diagramMenuReferences', run: () => void showDiagramReferences(entry) },
    { key: 'diagramMenuCopyLink', run: () => void copyDiagramLink(entry) },
    ...pathMenuEntries(path),
  ];
}

async function copyDiagramLink(entry) {
  const text = diagramLinkText(entry);
  showToast(await copyText(text) ? `${t('diagramLinkCopied')} ${text}` : t('pathCopyFailed'));
}

let diagramRename = null;

function diagramRenameField(entry, done) {
  if (diagramRename?.path !== entry.relativePath) {
    const value = isDiagramFileKind(entry.kind) ? diagramTitle(entry) : fileName(entry.relativePath).replace(/\.md$/i, '');
    diagramRename = { path: entry.relativePath, value };
  }
  const commit = isDiagramFileKind(entry.kind) ? renameDiagramFileTo : commitNoteRename;
  return renameInput(entry.relativePath, diagramRename, () => {
    diagramRename = null;
    done();
  }, commit);
}

// `.excalidraw`, `.drawio`, `.drawio.svg|png` gardent leur type complet ; les exports
// voisins `.excalidraw.svg|png` suivent (renvoyés par le cœur dans `companions`).
async function renameDiagramFileTo(path, value) {
  const suffix = diagramRenameSuffix({ relativePath: path, kind: diagramFileKind(path) });
  let name = value.trim();
  if (name.toLowerCase().endsWith(suffix.toLowerCase())) name = name.slice(0, -suffix.length).trimEnd();
  if (!name || `${name}${suffix}` === fileName(path)) return {};
  if (/[\\/]/.test(name)) return { message: 'renameInvalid' };
  return runPathRename(async (rootPath) => {
    const renamed = await renameAttachment({ relativePath: path, name: `${name}${suffix}` }, rootPath);
    const moves = [{ from: path, to: renamed.relativePath }, ...(renamed.companions ?? [])];
    const map = (p) => moves.find((move) => move.from === p)?.to ?? p;
    return { map, moves, attachment: true, notice: 'renameAttachmentDone' };
  });
}

async function showDiagramReferences(entry) {
  if (hasModal() || isLocked() || !state.rootPath) return;
  const dialog = $('diagramRefsDialog');
  const list = $('diagramRefsList');
  const status = $('diagramRefsStatus');
  const { rootPath, vaultEpoch } = state;
  $('diagramRefsTarget').textContent = entry.relativePath;
  list.replaceChildren();
  status.textContent = t('diagramLoadingList');
  dialog.showModal();
  try {
    const links = await getBacklinks(entry.relativePath, rootPath);
    if (!dialog.open || rootPath !== state.rootPath || vaultEpoch !== state.vaultEpoch) return;
    status.textContent = links.length ? '' : t('diagramNoReferences');
    for (const link of links) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn diagram-ref';
      button.textContent = `${link.source.replace(/\.md$/i, '')} · ${t('diagramLineShort')} ${link.line}`;
      button.title = link.source;
      button.addEventListener('click', () => {
        dialog.close();
        void openNoteAtLine(link.source, link.line);
      });
      li.append(button);
      list.append(li);
    }
  } catch (error) {
    if (dialog.open) status.textContent = String(error?.message || error);
  }
}

// Création autonome depuis la barre du haut, sans embed.
function showNewDiagramDialog(format) {
  const folder = state.current?.relativePath.includes('/')
    ? state.current.relativePath.slice(0, state.current.relativePath.lastIndexOf('/'))
    : '';
  const existing = [...state.notes, ...state.attachments, ...diagramSidebar.entries()].map((file) => file.relativePath);
  return diagrams?.create(suggestDiagramPath(existing, { folder, base: t('diagramDefaultName'), format }));
}

const importDiagramFile = () => diagrams?.importDiagram();

let deleteTarget = null;
const pendingNoteDeletes = new Map();

function deleteCurrentNote() {
  if (isLocked() || !canDeleteFromSettings() || !state.current || state.noteMissing) return;
  // Comme l'ancien dialogue : quitter Paramètres pour revenir à la note, puis confirmer.
  if (utilityTabs.active) closeUtilityTab(utilityTabs.active);
  askDelete(state.current.relativePath);
}

// Confirmation commune aux menus contextuels, aux Paramètres et à la palette.
function askDelete(path, { diagram = false } = {}) {
  if (isLocked() || hasModal() || !path || !state.rootPath ||
      (!diagram && sameDialogVault(pendingNoteDeletes.get(path))) || inlineDiagram?.redirectToSession()) return;
  deleteTarget = { path, diagram, rootPath: state.rootPath, epoch: state.vaultEpoch };
  const dialog = $('deleteDialog');
  dialog.returnValue = '';
  const title = $('deleteTitle');
  title.dataset.i18n = diagram ? 'deleteDiagramTitle' : 'deleteNoteTitle';
  title.textContent = t(title.dataset.i18n);
  $('deleteNoteName').textContent = path;
  dialog.showModal();
}

async function deleteDiagramFile({ path, rootPath, epoch }) {
  pendingCrud += 1;
  try {
    await deleteDiagram(path, rootPath);
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.recentOpened = state.recentOpened.filter((item) => item !== path);
    if (attachmentMime(path)) await refreshAttachments();
    diagramSidebar.invalidate();
    refreshDerivedViews();
    showToast(t('deleted'));
  } catch (err) {
    showToast(t(errorKey(err, 'delete')));
  } finally {
    pendingCrud -= 1;
  }
}

// Obsidian "Copy path": vault-relative everywhere, absolute only on desktop where
// the vault path belongs to this machine (the web root is a server path).
async function copyFilePath(path, absolute = false) {
  const text = absolute ? absoluteVaultPath(state.rootPath, path) : path;
  if (!text) return;
  showToast(await copyText(text) ? `${t('pathCopied')} ${text}` : t('pathCopyFailed'));
}

function activeFilePath() {
  return utilityTabs.active ? '' : state.attachment ?? state.current?.relativePath ?? '';
}

function pathMenuEntries(path) {
  return [
    { key: 'copyRelativePath', run: () => void copyFilePath(path) },
    IS_TAURI && { key: 'copyAbsolutePath', run: () => void copyFilePath(path, true) },
  ];
}

const fileName = (path) => path.split('/').at(-1);

function canRenameNote() {
  return !isLocked() && !hasModal() && !pendingCrud && Boolean(state.rootPath);
}

// The folder picker works on the active note, so open the target first (Obsidian "Move file to…").
async function moveFileTo(path) {
  const { vaultEpoch, rootPath } = state;
  if (utilityTabs.active || state.current?.relativePath !== path) await activateFile(path, 'note');
  if (sameDestinationVault({ vaultEpoch, rootPath }) && !utilityTabs.active &&
      state.current?.relativePath === path) void openMovePicker?.();
}

// Obsidian "Make a copy": `Name 1.md` in the chosen folder; createNote never overwrites
// (falls back to `Name 1 (2).md`), then the source bytes replace the stub body.
async function commitCopyNote(context, folder) {
  const { path, rootPath } = context;
  if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
  if (state.current?.relativePath === path &&
      (!await saveCurrent(false, true) || state.dirty)) return { message: 'copySaveRequired' };
  if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
  try {
    const source = await readNote(path, rootPath);
    if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
    const created = await createNote(folder, `${fileName(path).replace(/\.md$/i, '')} 1`, rootPath);
    if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
    await saveNote(created.relativePath, source.content, created.modifiedAt, rootPath, created.revision);
    if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
    await refreshList();
    return isDestinationCurrent(context) ? { copiedPath: created.relativePath } : { message: 'moveConflict' };
  } catch (err) {
    return { message: moveErrorKey(err) === 'moveConflict' ? 'moveConflict' : 'copyFailed' };
  }
}

function startTreeRename(path) {
  if (!canRenameNote()) return;
  treeRename = { path, value: fileName(path).replace(/\.md$/i, ''), focus: true };
  renderNoteList();
}

function startFolderRename(path) {
  if (!canRenameNote()) return;
  treeRename = { path, folder: true, value: fileName(path), focus: true };
  renderNoteList();
}

function startAttachmentRename(path) {
  if (!canRenameNote()) return;
  const name = fileName(path);
  treeRename = { path, attachment: true, value: name.slice(0, name.lastIndexOf('.')), focus: true };
  renderNoteList();
}

async function commitNoteRename(path, value) {
  const parsed = normalizeRenameInput(value, fileName(path));
  if (parsed.error) return { message: parsed.error };
  return parsed.name ? renameNote(path, parsed.name) : {};
}

// Obsidian renames a folder in place and keeps every link to its notes working.
async function renameFolderTo(path, value) {
  const name = value.trim();
  if (!name || name === fileName(path)) return {};
  if (/[\\/]/.test(name)) return { message: 'renameInvalid' };
  return runPathRename(async (rootPath) => {
    const renamed = await renameFolder({ folder: path, name }, rootPath);
    const prefix = `${path}/`;
    const map = (p) => (p === path ? renamed.folder : p?.startsWith(prefix) ? `${renamed.folder}/${p.slice(prefix.length)}` : p);
    const moves = renamed.notes.map(([from, to]) => ({ from, to }));
    return { map, moves, notice: 'renameFolderDone' };
  });
}

// Attachments keep their extension, like the Obsidian inline rename.
async function renameAttachmentTo(path, value) {
  const ext = path.slice(path.lastIndexOf('.'));
  let name = value.trim();
  if (name.toLowerCase().endsWith(ext.toLowerCase())) name = name.slice(0, -ext.length).trimEnd();
  if (!name || `${name}${ext}` === fileName(path)) return {};
  if (/[\\/]/.test(name)) return { message: 'renameInvalid' };
  return runPathRename(async (rootPath) => {
    const renamed = await renameAttachment({ relativePath: path, name: `${name}${ext}` }, rootPath);
    const moves = [{ from: path, to: renamed.relativePath }];
    return { map: (p) => (p === path ? renamed.relativePath : p), moves, attachment: true, notice: 'renameAttachmentDone' };
  });
}

async function runPathRename(rename) {
  if (!canRenameNote()) return { message: 'moveConflict' };
  // Links may be rewritten in the open note: save it first.
  if (state.dirty && !await saveCurrent(true)) return { message: 'moveSaveRequired' };
  const { vaultEpoch, rootPath } = state;
  selectToken += 1;
  stopWatchingVault();
  state.moving = true;
  updateInputLock();
  try {
    const { map, moves, attachment, notice } = await rename(rootPath);
    if (vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return { message: 'moveConflict' };
    applyRenamedPaths(map);
    await Promise.all([refreshList(), refreshAttachments(), refreshFolders(), loadBookmarksForVault(), loadFileStylesForVault()]);
    diagramSidebar.invalidate();
    rewriteLinksLater(moves, { attachment });
    return { notice };
  } catch (error) {
    return { message: moveErrorKey(error) };
  } finally {
    endMoveNote();
  }
}

// Obsidian-like: links always follow a moved file. The rewrite runs after the
// move, outside the input lock, so a large vault never freezes the interface.
function rewriteLinksLater(moves, { attachment = false, movedPath } = {}) {
  if (!moves?.length) return;
  const { vaultEpoch, rootPath } = state;
  void (async () => {
    let links;
    try {
      links = await updateLinks({ moves, ...(attachment ? { attachment: true } : {}) }, rootPath);
    } catch {
      if (rootPath === state.rootPath) showToast(t('linksUpdateError'));
      return;
    }
    if (vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    const { current } = state;
    if (current && !state.dirty && !state.moving && links.updated.includes(current.relativePath)) {
      try {
        const disk = await readNote(current.relativePath, rootPath);
        if (current === state.current && !state.dirty && !state.moving) {
          editor.reloadValue(disk.content);
          Object.assign(current, disk);
          drawingView?.reload(disk.content);
          schedulePreview();
        }
      } catch { /* The watcher resyncs the note. */ }
    }
    if (links.updated.length) refreshDerivedViews();
    const summary = linkSummary(links, movedPath);
    if (summary) showToast(summary);
  })();
}

function applyRenamedPaths(map) {
  for (const tab of state.tabs) {
    tab.path = map(tab.path);
    if (tab.history) tab.history = tab.history.map((entry) => ({ ...entry, path: map(entry.path) }));
  }
  if (state.current) state.current.relativePath = map(state.current.relativePath);
  if (state.attachment) state.attachment = map(state.attachment);
  state.recentOpened = [...new Set(state.recentOpened.map(map))];
  const open = [...treeOpenFolders].map(map);
  treeOpenFolders.clear();
  for (const folder of open) treeOpenFolders.add(folder);
  persistTreeState();
  if (state.revealedFolder) state.revealedFolder = map(state.revealedFolder);
  renderTabs();
  renderNoteTitle();
}

// Inline name editor shared by the file tree and the note header (Obsidian-like):
// Enter or blur commits, Escape cancels, the `.md` extension stays implicit.
function renameInput(path, draft, done, commitRename = commitNoteRename) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'rename-input';
  input.value = draft.value;
  input.spellcheck = false;
  input.setAttribute('aria-label', t(draft.folder ? 'renameFolderLabel' : 'renameFileLabel'));
  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    if (commit) {
      const result = await commitRename(path, input.value);
      if (result?.message) showToast(t(result.message));
      else if (result?.notice) showToast(t(result.notice));
    }
    done();
  };
  input.addEventListener('input', () => { draft.value = input.value; });
  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      void finish(false);
    }
  });
  input.addEventListener('blur', () => {
    // Re-rendering may detach the field; only a real focus loss commits.
    setTimeout(() => { if (input.isConnected && document.activeElement !== input) void finish(true); });
  });
  if (draft.focus) {
    draft.focus = false;
    queueMicrotask(() => {
      input.focus({ preventScroll: true });
      input.select();
      input.scrollIntoView({ block: 'nearest' });
    });
  }
  return input;
}

function renderNoteTitle() {
  const host = $('noteTitle');
  const path = state.current?.relativePath ?? '';
  host.replaceChildren();
  if (!path) return;
  const parts = path.split('/');
  parts.slice(0, -1).forEach((segment, index) => {
    const folder = parts.slice(0, index + 1).join('/');
    const crumb = document.createElement('button');
    crumb.type = 'button';
    crumb.className = 'note-crumb';
    crumb.textContent = segment;
    crumb.title = `${t('revealFolder')}: ${folder}`;
    crumb.addEventListener('click', () => revealFolder(folder));
    const separator = document.createElement('span');
    separator.className = 'note-crumb-separator';
    separator.setAttribute('aria-hidden', 'true');
    separator.textContent = '/';
    host.append(crumb, separator);
  });
  const name = parts.at(-1);
  if (headerRename?.path === path) {
    host.append(renameInput(path, headerRename, () => {
      headerRename = null;
      renderNoteTitle();
      host.querySelector('.note-crumb-name')?.focus({ preventScroll: true });
    }));
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'note-crumb note-crumb-name';
  button.textContent = name;
  button.title = t('renameFile');
  button.disabled = !/\.md$/i.test(name);
  button.addEventListener('click', () => {
    if (!canMoveNote() || hasModal()) return;
    headerRename = { path, value: name.replace(/\.md$/i, ''), focus: true };
    renderNoteTitle();
  });
  host.append(button);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'note-copy-path';
  copy.title = t(IS_TAURI ? 'copyPathHeaderDesktop' : 'copyPathHeader');
  copy.setAttribute('aria-label', t('copyRelativePath'));
  copy.append(copySvgNode());
  copy.addEventListener('click', (event) => void copyFilePath(path, IS_TAURI && event.shiftKey));
  host.append(copy);
}

function copySvgNode() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of [
    ['rect', { x: 8, y: 8, width: 14, height: 14, rx: 2 }],
    ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
  ]) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    svg.append(node);
  }
  return svg;
}

function revealFolder(folder) {
  if (isLocked() || !state.rootPath) return;
  for (const path of [...ancestorsOf(folder), folder]) treeOpenFolders.add(path);
  for (const path of [...ancestorsOf(folder), folder]) treeFilterClosed.delete(path);
  persistTreeState();
  const filter = state.filter.trim().toLowerCase();
  if (filter && !folder.toLowerCase().includes(filter)) {
    state.filter = '';
    $('noteFilter').value = '';
  }
  state.revealedFolder = folder;
  applySidebarView('files');
  const target = [...$('noteList').querySelectorAll('.tree-folder')].find((button) => button.title === folder);
  target?.scrollIntoView({ block: 'nearest' });
  target?.focus({ preventScroll: true });
}

function linkSummary(links, movedPath) {
  const updated = links.updated.filter((path) => path !== movedPath).length;
  const parts = [];
  if (updated) parts.push(t(updated === 1 ? 'linksUpdatedSingle' : 'linksUpdatedPlural').replace('{count}', String(updated)));
  if (links.failed.length) parts.push(t('linksFailed').replace('{paths}', links.failed.join(', ')));
  return parts.join(' ');
}

async function renameNote(path, name) {
  if (!canRenameNote()) return { message: 'moveConflict' };
  const slash = path.lastIndexOf('/');
  const folder = slash < 0 ? '' : path.slice(0, slash);
  if (path === state.current?.relativePath) {
    const context = beginNoteDestination();
    if (!context) return { message: 'moveConflict' };
    try { return await commitMoveNote(context, folder, name); }
    catch { return { message: 'moveFailed' }; }
    finally { endMoveNote(); }
  }
  // Rewritten links may touch the open note: persist its edits first.
  if (state.dirty && !await saveCurrent(true)) return { message: 'moveSaveRequired' };
  // Background note: rename it without opening it, guarded by its current revision.
  const { vaultEpoch, rootPath } = state;
  selectToken += 1;
  stopWatchingVault();
  state.moving = true;
  updateInputLock();
  try {
    const note = await readNote(path, rootPath);
    if (vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return { message: 'moveConflict' };
    const moved = await moveNote({ relativePath: path, folder, expectedRevision: note.revision, name }, rootPath);
    if (vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return { message: 'moveConflict' };
    applyRenamedNote(path, moved.note, moved.bookmarks);
    const to = moved.note.relativePath;
    rewriteLinksLater([{ from: path, to }], { movedPath: to });
    return { notice: moved.bookmarks ? 'renameDone' : 'moveBookmarkWarning' };
  } catch (error) {
    return { message: moveErrorKey(error) };
  } finally {
    endMoveNote();
  }
}

function applyRenamedNote(oldPath, note, bookmarks) {
  const { relativePath, modifiedAt } = note;
  for (const tab of state.tabs) {
    if (tab.kind === 'note' && tab.path === oldPath) tab.path = relativePath;
    renameInHistory(tab, oldPath, relativePath);
  }
  state.recentOpened = [...new Set(state.recentOpened.map((path) => path === oldPath ? relativePath : path))];
  ++listToken;
  ++bookmarkToken;
  if (bookmarks) state.bookmarks = normalizeBookmarkList(bookmarks);
  // Le cœur a déjà reporté le style sur disque ; miroir local immédiat.
  ++fileStylesToken;
  state.fileStyles = relocateFileStyles(state.fileStyles, oldPath, relativePath);
  state.notes = state.notes.filter((meta) => meta.relativePath !== oldPath && meta.relativePath !== relativePath);
  state.notes.push({
    relativePath, name: relativePath.split('/').at(-1).slice(0, -3), modifiedAt,
    sizeBytes: new TextEncoder().encode(note.content).length,
  });
  state.notes.sort((a, b) => a.relativePath.toLowerCase().localeCompare(b.relativePath.toLowerCase()));
  renderTabs();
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

// ---- Apparence des fichiers et dossiers (icône, couleur, règles) ----
async function loadFileStylesForVault() {
  const token = ++fileStylesToken;
  const { vaultEpoch, rootPath } = state;
  try {
    const styles = await getFileStyles(rootPath);
    if (token !== fileStylesToken || vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.fileStyles = normalizeFileStyles(styles);
    renderNoteList();
    fileStyleSettings?.render();
    scheduleFileMeta(0);
  } catch (error) {
    // Réglages illisibles : arbre sans styles, l'édition reste possible.
    if (String(error?.code ?? error?.message ?? error).includes('file_styles_corrupt')) showToast(t('fileStyleCorrupt'));
  }
}

// Tags/propriétés des notes, chargés seulement si une règle `tag`/`property` existe.
function scheduleFileMeta(delay = 800) {
  clearTimeout(fileMetaTimer);
  if (!rulesNeedMeta(state.fileStyles)) {
    fileMetaToken++;
    state.fileMeta = null;
    return;
  }
  if (delay === 0 && state.fileMeta) return;
  fileMetaTimer = setTimeout(() => void loadFileMeta(), delay);
}

async function loadFileMeta() {
  const token = ++fileMetaToken;
  const { vaultEpoch, rootPath } = state;
  if (!rootPath) return;
  try {
    const catalog = await listDashboard(rootPath);
    if (token !== fileMetaToken || vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.fileMeta = buildFileMeta(catalog?.files);
    renderNoteList();
  } catch {
    // Catalogue indisponible : les règles tag/propriété restent inactives.
  }
}

async function persistFileStyles(next) {
  const token = ++fileStylesToken;
  const { vaultEpoch, rootPath } = state;
  const previous = state.fileStyles;
  state.fileStyles = normalizeFileStyles(next);
  scheduleFileMeta(0);
  renderNoteList();
  try {
    const saved = await saveFileStyles(state.fileStyles, rootPath);
    if (token !== fileStylesToken || vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.fileStyles = normalizeFileStyles(saved);
  } catch (error) {
    if (token === fileStylesToken && vaultEpoch === state.vaultEpoch) state.fileStyles = previous;
    const code = String(error?.code ?? error?.message ?? error);
    showToast(code.includes('file_styles_corrupt') ? t('fileStyleCorrupt') : `${t('fileStyleSaveError')} ${code}`);
    throw error;
  } finally {
    renderNoteList();
  }
}

async function editFileStyle(path) {
  if (!fileStylePicker || isLocked() || hasModal() || !state.rootPath) return;
  const { vaultEpoch } = state;
  const style = await fileStylePicker.open({
    title: t('fileStyleTitle'), target: path, style: state.fileStyles.items[path],
  });
  if (!style || vaultEpoch !== state.vaultEpoch) return;
  await persistFileStyles(withItemStyle(state.fileStyles, path, style)).catch(() => {});
}

// Les icônes Lucide arrivent par import dynamique : un seul rendu une fois chargées.
function rerenderAfterIcons() {
  if (styleRenderPending) return;
  styleRenderPending = true;
  queueMicrotask(() => {
    styleRenderPending = false;
    renderNoteList();
  });
}

const styleTreeButton = (button, path, isFolder, iconOptions) =>
  applyFileStyle(button, resolveFileStyle(state.fileStyles, path, isFolder, state.fileMeta),
    rerenderAfterIcons, iconOptions);

function renderNoteList() {
  contextMenu.close();
  if (treeRename) {
    const known = treeRename.attachment ? state.attachments : state.notes;
    if (!treeRename.folder && !known.some((note) => note.relativePath === treeRename.path)) treeRename = null;
    else if (document.activeElement?.classList.contains('rename-input') && $('noteList').contains(document.activeElement)) {
      treeRename.focus = true;
    }
  }
  const notes = listedNotes();
  renderMarkdownNoteCount($('markdownNoteCount'), { ...state, notes });
  const q = state.filter.trim().toLowerCase();
  const filterActive = Boolean(q);
  const visible = notes.filter((n) => !filterActive || n.relativePath.toLowerCase().includes(q));
  syncSidebarControls();
  if (state.view !== 'diagrams' || !state.rootPath) diagramSidebar.release();
  if (!state.rootPath) $('noteList').replaceChildren(sidebarListMessage('noVault'));
  else if (state.view === 'recent') renderRecentList(visible);
  else if (state.view === 'bookmarks') renderBookmarkList(visible);
  else if (state.view === 'tags') renderTagList();
  else if (state.view === 'diagrams') diagramSidebar.render();
  else {
    const attachments = state.attachments.filter((file) => !filterActive || matchesAttachment(file.relativePath, q));
    const path = state.revealedFile;
    let temporarySidecar;
    if (path && !visible.some((note) => note.relativePath === path) &&
        !attachments.some((file) => file.relativePath === path)) {
      // Uniquement la cible révélée depuis Tags, hors des autres listes et compteurs.
      const sidecar = !state.showSidecar && isSidecarPath(path) && path.toLowerCase().includes(q)
        && state.notes.find((note) => note.relativePath === path);
      if (sidecar) {
        temporarySidecar = path;
        visible.push(sidecar);
      } else state.revealedFile = '';
    }
    renderTreeList([...visible, ...attachments], q, temporarySidecar);
  }
  syncDeleteNoteButton();
  $('topNewNoteBtn').disabled = isLocked() || !state.rootPath;
  syncDashboard();
  switcher?.refresh();
}

function revealSelectedFile() {
  revealFileInTree(state.attachment ?? state.current?.relativePath, { attachment: Boolean(state.attachment) });
}

function revealFileInTree(path, { attachment = false, revealFrom } = {}) {
  const allowHiddenSidecar = revealFrom === 'tags' && isSidecarPath(path);
  const files = attachment ? state.attachments : (allowHiddenSidecar ? state.notes : listedNotes());
  if (!files.some((file) => file.relativePath === path)) return;

  const filter = state.filter.trim().toLowerCase();
  const matches = attachment ? matchesAttachment(path, filter) : path.toLowerCase().includes(filter);
  if (!matches) {
    state.filter = '';
    $('noteFilter').value = '';
  }
  const expanded = expandFileAncestors(path);
  if (revealFrom) {
    if (treeRename?.path === path) treeRename = null;
    applySidebarView('files', { revealedFile: path });
  } else if (state.view !== 'files' || !matches) applySidebarView('files');
  else if (expanded) renderNoteList();

  const list = $('noteList');
  const target = list.querySelector(`.note-item[title="${CSS.escape(path)}"]`);
  if (!target) return;
  const row = target.getBoundingClientRect();
  const top = list.getBoundingClientRect().top + list.clientTop;
  const bottom = top + list.clientHeight;
  if (row.top < top) list.scrollTop += row.top - top;
  else if (row.bottom > bottom) list.scrollTop += row.bottom - bottom;
  if (revealFrom) target.focus({ preventScroll: true });
}

// Vue arborescente : dossiers pliables + notes.
function renderTreeList(visible, filter, temporarySidecar) {
  const list = $('noteList');
  list.innerHTML = '';

  if (filter !== treeFilterQuery) {
    treeFilterQuery = filter;
    treeFilterClosed.clear();
  }
  const physical = new Set(state.folders);
  fileTree = buildVaultTree(visible, state.folders.filter((path) => path &&
    (!filter || path === state.revealedFolder || treeFolderMatches(path, filter))));
  for (const folder of fileTree.folders) list.appendChild(renderTreeFolder(folder, filter, physical, temporarySidecar));
  for (const note of fileTree.notes) list.appendChild(renderTreeItem(note, Boolean(filter)));
  if (!list.childElementCount && filter) list.appendChild(sidebarListMessage('sidebarNoMatches'));
}

// `depth` : nombre de niveaux de dossiers ouverts (0 = tout replier, Infinity = tout déplier).
function setSidebarTreeExpanded(expand, depth = expand ? Infinity : 0) {
  if (!state.rootPath) return;
  if (state.view === 'tags') tagTreeView.setAllExpanded(expand);
  else if (state.view === 'diagrams') diagramSidebar.setAllExpanded(expand);
  else if (state.view === 'files' && fileTree) {
    const filtered = Boolean(treeFilterQuery);
    const folds = filtered ? treeFilterClosed : treeOpenFolders;
    const visit = (node, level) => {
      for (const folder of node.folders) {
        setTreeBranch(folds, folder.path, level <= depth, filtered);
        visit(folder, level + 1);
      }
    };
    visit(fileTree, 1);
    if (!filtered) persistTreeState();
    renderNoteList();
  }
}

function sidebarListMessage(key) {
  const item = document.createElement('li');
  item.className = 'note-list-empty';
  item.textContent = t(key);
  return item;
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
    list.appendChild(renderNoteItem(note, subText, 'recent'));
  }
  if (!sorted.length && state.filter.trim()) list.appendChild(sidebarListMessage('sidebarNoMatches'));
}

// Vue « Bookmarks » : notes favorites du vault (fichier .lgo-sidian/bookmarks.json).
function renderBookmarkList(visible) {
  const list = $('noteList');
  list.innerHTML = '';
  const favorites = sortSidebarEntries(bookmarkedNotes(visible, state.bookmarks),
    bookmarkSort, bookmarkReversed, (note) => note.name);
  if (!favorites.length) {
    list.appendChild(sidebarListMessage(state.filter.trim() ? 'sidebarNoMatches' : 'bookmarksEmpty'));
    return;
  }
  for (const note of favorites) {
    const details = [note.relativePath, bookmarkSort === 'date' && formatDateTime(note.modifiedAt)]
      .filter(Boolean).join(' · ');
    list.appendChild(renderNoteItem(note, details, 'bookmarks'));
  }
}

function renderTagList() {
  // Tag rows only carry name and path; use the same catalog dates as Favorites.
  const dates = tagSort === 'date' ? new Map(state.notes.map((note) => [note.relativePath, note.modifiedAt])) : null;
  tagTreeView.render($('noteList'), state.filter, (notes) => {
    const entries = dates ? notes.map((note) => ({
      ...note, modifiedAt: dates.get(note.relativePath) ?? note.modifiedAt,
    })) : notes;
    return sortSidebarEntries(entries, tagSort, tagReversed, (note) => note.name);
  });
}

function syncSidebarControls() {
  const filter = $('noteFilter');
  filter.placeholder = t(state.view === 'tags' ? 'sidebarTagsPlaceholder' : 'sidebarPathPlaceholder');
  filter.title = t(SIDEBAR_FILTER_LABELS[state.view]);
  filter.setAttribute('aria-label', filter.title);
  $('clearNoteFilter').hidden = !filter.value;
  $('bookmarkViewBar').hidden = !(state.rootPath && state.view === 'bookmarks');
  for (const button of $('bookmarkSort').querySelectorAll('[data-sort]')) {
    button.setAttribute('aria-pressed', String(button.dataset.sort === bookmarkSort));
  }
  syncSidebarDirection($('bookmarkSortDirection'), t, bookmarkSort, bookmarkReversed);
  $('tagViewBar').hidden = !(state.rootPath && state.view === 'tags');
  for (const button of $('tagSort').querySelectorAll('[data-sort]')) {
    button.setAttribute('aria-pressed', String(button.dataset.sort === tagSort));
  }
  syncSidebarDirection($('tagSortDirection'), t, tagSort, tagReversed);
  $('sidebarTreeActions').hidden = !(state.rootPath && (
    state.view === 'files' || state.view === 'tags' ||
    (state.view === 'diagrams' && diagramSidebar.isTree())));
  for (const id of ['sidebarExpandLevel1', 'sidebarExpandLevel2']) $(id).hidden = state.view !== 'files';
}

function applySidebarView(view, { revealedFile = '' } = {}) {
  state.revealedFile = revealedFile;
  state.view = SIDEBAR_VIEWS.includes(view) ? view : 'files';
  // Module Diagrammes désactivé : la vue est masquée, retour à l'explorateur.
  if (state.view === 'diagrams' && !diagramsEnabled()) state.view = 'files';
  localStorage.setItem('sidebarView', state.view);
  const content = $('sidebarContent');
  const tabs = [...$('sidebarTabs').querySelectorAll('[role="tab"]')];
  const active = document.activeElement;
  const activeTab = tabs.find((tab) => tab.dataset.view === state.view);
  const activePanel = $(activeTab.getAttribute('aria-controls'));
  const restoreFocus = (tabs.includes(active) && active !== activeTab) ||
    (content.contains(active) && content.parentElement !== activePanel);
  $('viewDiagramsBtn').hidden = !diagramsEnabled();
  for (const tab of tabs) {
    const selected = tab === activeTab;
    tab.tabIndex = selected ? 0 : -1;
    tab.setAttribute('aria-selected', String(selected));
    $(tab.getAttribute('aria-controls')).hidden = !selected;
  }
  if (content.parentElement !== activePanel) {
    activePanel.appendChild(content);
    $('noteList').scrollTop = 0;
  }
  if (restoreFocus) activeTab.focus();
  updateWorkspace();
  renderTabs();
  renderNoteList();
}

function syncDashboard() {
  if (serverTokenReloading) return;
  dashboard.setContext({
    rootPath: state.rootPath, vaultEpoch: state.vaultEpoch,
    visible: utilityTabs.active?.id === 'dashboard' && !state.vaultTransition && !document.hidden,
    bookmarks: state.bookmarks, recentOpened: state.recentOpened,
  });
}

function workspaceTabs() {
  return [...utilityTabs.entries(), ...state.tabs];
}

function showUtilityTab(tab, { focusTab = false, section } = {}) {
  if (isLocked() || (tab.needsVault && !state.rootPath) || hasModal() || inlineDiagram?.redirectToSession()) return;
  if (utilityTabs.active?.id === 'gallery' && tab.id !== 'gallery') vaultGallery.captureScroll();
  if (tab.id === 'settings') prepareSettings(section, !utilityTabs.has(tab));
  else if (tab.id === 'about') void settings?.renderAbout();
  utilityTabs.activate(tab);
  // Invalidate the pending selection without changing the watcher's file token or saving the note.
  pendingSelection = undefined;
  updateWorkspace();
  renderTabs();
  if (focusTab) focusWorkspaceTab(tab);
  else if (tab.id === 'dashboard') dashboard.focus();
  else $(tab.panelId).querySelector('[data-utility-title]').focus();
  if (tab.id === 'gallery') vaultGallery.restoreScroll();
}

function closeUtilityTab(tab) {
  if (!utilityTabs.has(tab) || isLocked() || hasModal()) return;
  const wasActive = utilityTabs.active === tab;
  if (wasActive && tab.id === 'gallery') vaultGallery.captureScroll();
  utilityTabs.close(tab);
  if (!wasActive) { renderTabs(); return; }
  const file = state.activeTab ?? state.tabs[0];
  // Don't implicitly open Dashboard (catalog scan) when closing a lightweight utility.
  const next = !file && utilityTabs.entries().find((entry) => !entry.needsVault);
  if (next) { showUtilityTab(next, { focusTab: true }); return; }
  updateWorkspace();
  renderTabs();
  if (file) void activateFile(file.path, file.kind, { targetTab: file, focusTab: true });
  else focusTabOrFilter();
}

function syncDeleteNoteButton() {
  $('deleteNoteBtn').disabled = isLocked() || !canDeleteFromSettings() || !state.current || state.noteMissing;
}

// La note ouverte reste chargée derrière l'onglet Paramètres ; aucun autre onglet utilitaire ne la vise.
const canDeleteFromSettings = () => !utilityTabs.active || utilityTabs.active.id === 'settings';

function updateWorkspace() {
  const active = utilityTabs.active;
  const locked = isLocked();
  $('welcome').hidden = Boolean(state.rootPath || active);
  $('editorView').hidden = !state.rootPath || Boolean(active || state.attachment);
  $('attachmentView').hidden = Boolean(active) || !state.attachment;
  for (const tab of UTILITY_TABS) {
    const button = $(tab.buttonId);
    button.disabled = locked || Boolean(tab.needsVault && !state.rootPath);
    button.setAttribute('aria-pressed', String(active === tab));
    $(tab.panelId).hidden = active !== tab;
    $(tab.panelId).inert = locked;
  }
  syncDashboard();
  syncVaultGallery();
  indexStatus.setContext({
    rootPath: state.rootPath, vaultEpoch: state.vaultEpoch, visible: active?.id === 'index', suspended: locked,
  });
  document.querySelectorAll('.mode-btn').forEach((button) => { button.disabled = locked || Boolean(active || state.attachment); });
  syncDeleteNoteButton();
  // Un module basculé depuis l'onglet Paramètres est recalculé au retour sur la note.
  updateTableTools();
}

function syncVaultGallery() {
  vaultGallery.setContext({
    rootPath: state.rootPath, vaultEpoch: state.vaultEpoch,
    visible: utilityTabs.active?.id === 'gallery' && !isLocked(),
    files: state.attachments, status: state.attachmentStatus,
  });
}

function updateHistoryButtons() {
  const tab = utilityTabs.active ? null : state.activeTab;
  for (const button of document.querySelectorAll('.nav-history-btn')) {
    button.disabled = isLocked() || !historyTarget(tab, button.dataset.nav === 'back' ? -1 : 1);
  }
}

function navigateTabHistory(step) {
  if (isLocked() || hasModal() || utilityTabs.active || inlineDiagram?.redirectToSession()) return;
  const tab = state.activeTab;
  const entry = historyTarget(tab, step);
  if (entry) void activateFile(entry.path, entry.kind, { historyStep: step });
}

function renderTabs() {
  updateHistoryButtons();
  const strip = $('fileTabs');
  const focused = strip.contains(document.activeElement) ? document.activeElement.id : '';
  const tabs = workspaceTabs();
  const current = utilityTabs.active ?? state.activeTab;
  strip.hidden = !tabs.length;
  strip.replaceChildren();
  const activate = (tab) => tab.panelId ? showUtilityTab(tab, { focusTab: true })
    : void activateFile(tab.path, tab.kind, { targetTab: tab, focusTab: true });
  const closeTab = (tab) => tab.panelId ? closeUtilityTab(tab) : void closeFileTab(tab);
  for (const [index, tab] of tabs.entries()) {
    const active = tab === current;
    const label = tab.panelId ? t(tab.labelKey) : tab.path;
    const panelId = tab.panelId ?? (tab.kind === 'note' ? 'editorView' : 'attachmentView');
    const row = document.createElement('span');
    row.className = `file-tab${active ? ' active' : ''}`;
    row.setAttribute('role', 'presentation');
    const button = document.createElement('button');
    button.id = `file-tab-${tab.id}`;
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(active));
    button.setAttribute('aria-controls', panelId);
    button.tabIndex = active || (!tabs.includes(current) && index === 0) ? 0 : -1;
    button.disabled = isLocked();
    button.title = label;
    button.setAttribute('aria-label', label);
    button.textContent = tab.panelId ? label : tab.path.split('/').at(-1);
    button.addEventListener('click', () => activate(tab));
    button.addEventListener('keydown', (event) => {
      const live = workspaceTabs();
      const position = live.indexOf(tab);
      if (position < 0) return;
      const last = live.length - 1;
      const target = { ArrowLeft: position ? position - 1 : last, ArrowRight: position < last ? position + 1 : 0,
        Home: 0, End: last }[event.key];
      if (typeof target === 'number') {
        event.preventDefault();
        activate(live[target]);
      } else if (event.key === 'Delete') {
        event.preventDefault();
        closeTab(tab);
      }
    });
    const close = document.createElement('button');
    close.id = `file-tab-close-${tab.id}`;
    close.type = 'button';
    close.className = 'file-tab-close';
    close.disabled = isLocked();
    close.textContent = '×';
    close.title = t('closeFileTab');
    close.setAttribute('aria-label', `${t('closeFileTab')}: ${label}`);
    close.addEventListener('click', () => closeTab(tab));
    row.append(button, close);
    strip.append(row);
    if (active || tab.panelId) $(panelId).setAttribute('aria-labelledby', button.id);
  }
  if (focused && !isLocked()) {
    const surviving = $(focused);
    if (surviving) surviving.focus({ preventScroll: true });
    else focusTabOrFilter();
  }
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
  editor.setReadOnly(locked || !state.current);
  document.querySelectorAll('.format-bar button').forEach((button) => { button.disabled = locked || !state.current; });
  updateDrawingButtons();
  updateTableTools();
  for (const id of ['openVaultBtn', 'welcomeOpenBtn', 'welcomeDefaultBtn']) {
    $(id).disabled = locked;
  }
  $('updateBellBtn').inert = locked;
  renderTabs();
  renderNoteList();
}

function setVault(info) {
  state.vaultEpoch += 1;
  selectToken += 1;
  state.rootPath = info.rootPath;
  webAccessRejected = false;
  diagramSidebar.reset();
  state.notes = info.notes;
  state.attachments = [];
  state.attachmentStatus = 'loading';
  state.folders = [];
  state.revealedFolder = '';
  state.revealedFile = '';
  treeFilterClosed.clear();
  state.bookmarks = [];
  state.fileStyles = emptyFileStyles();
  state.fileMeta = null;
  state.tabs = [];
  state.activeTab = null;
  state.recentOpened = [];
  utilityTabs.resetVault();
  tagTreeView.reset();
  localStorage.setItem('vaultPath', info.rootPath);
  $('vaultName').textContent = info.rootPath;
  clearAttachment();
  clearCurrent();
  if (!state.vaultTransition) watchVault();
  void loadBookmarksForVault();
  void loadFileStylesForVault();
  void refreshAttachments();
  void refreshFolders();
}

function clearAttachment() {
  state.attachment = null;
  attachmentViewer.close();
}

function clearCurrent(status = 'noNote') {
  drawingView?.detach();
  state.current = null;
  state.dirty = false;
  state.noteMissing = false;
  webSaveRejection = undefined;
  embedContext = undefined;
  previewRestore = undefined;
  editor.setValue('');
  vaultImages.release($('preview'));
  $('preview').replaceChildren();
  clearPreviewProperties();
  galleries.sweep();
  headerRename = null;
  renderNoteTitle();
  setStatus(status, status === 'noNote' ? '' : 'error');
  updateInputLock();
  refreshBacklinks();
  updateNoteInfo();
}

function markCurrentMissing() {
  state.noteMissing = true;
  webSaveRejection = undefined;
  showUnsaved();
  $('deleteNoteBtn').disabled = true;
  updateDrawingButtons();
}

function refreshBacklinks() {
  const { current, rootPath, vaultEpoch } = state;
  const isCurrent = () => !state.vaultTransition && current === state.current && vaultEpoch === state.vaultEpoch;
  void backlinks?.refresh(current?.relativePath, rootPath, isCurrent);
  void outgoingLinks?.refresh(current?.relativePath, rootPath, isCurrent);
  void unlinkedMentions?.refresh(current?.relativePath, rootPath, isCurrent);
}

// Liens sortants : mêmes ouvertures que l’explorateur (Ctrl/Cmd+clic → nouvel onglet).
function openOutgoingLink({ path, kind }, { newTab = false } = {}) {
  if (kind === 'diagram') {
    if (diagramsEnabled()) diagrams?.open(path);
    return;
  }
  if (kind === 'attachment') void activateFile(path, 'attachment', { newTab });
  else void selectNote(path, newTab);
}

/** « Lier » : écriture atomique avec révision attendue ; dans la note ouverte, via l’éditeur (Ctrl+Z). */
async function linkUnlinkedMention(mention, target) {
  if (isLocked()) return false;
  const { rootPath, vaultEpoch } = state;
  if (mention.source === state.current?.relativePath) {
    if (state.mode === 'view') applyMode('split');
    const done = editor.replaceInLine(mention.line - 1, mention.column, mention.text, mention.replacement);
    if (!done) showToast(t('mentionConflict'));
    refreshBacklinks();
    return done;
  }
  try {
    const saved = await linkMention({
      source: mention.source, target, line: mention.line, column: mention.column,
      text: mention.text, expectedRevision: mention.revision,
    }, rootPath);
    if (vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return false;
    const meta = state.notes.find((n) => n.relativePath === saved.relativePath);
    if (meta) meta.modifiedAt = saved.modifiedAt;
    showToast(t('mentionLinked'));
    refreshDerivedViews();
    return true;
  } catch (error) {
    if (vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) return false;
    const conflict = error?.code === 'mention_conflict' || String(error?.message || error).includes('mention_conflict');
    showToast(t(conflict ? 'mentionConflict' : 'mentionLinkError'));
    if (conflict) refreshBacklinks();
    return false;
  }
}

let diagramPreviewReads;

function createEmbedPreviewHydrator(rootPath, isCurrent) {
  let read = (path) => readDiagram(path, rootPath);
  if (!IS_TAURI) {
    // Identity changes reload the page; vault transitions advance the epoch.
    const { vaultEpoch } = state;
    if (diagramPreviewReads?.epoch !== vaultEpoch) {
      diagramPreviewReads = { epoch: vaultEpoch, read: cacheMissingDiagramReads(read) };
    }
    read = diagramPreviewReads.read;
  }
  const native = createDiagramPreviewLoader(read, isCurrent);
  const markdown = createExcalidrawMarkdownPreviewLoader((path) => readNote(path, rootPath), isCurrent,
    (embedded) => loadEmbeddedFiles(embedded, {
      resolveFile: (target) => resolveLinkTarget(target, state.attachments),
      readImage: (path) => readAttachment(path, rootPath),
    }));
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
  context.hydrateImages = (el, resize) => vaultImages.hydrate(el, context.isCurrent, resize);
  context.releaseImages = (el) => vaultImages.release(el);
  context.openImage = openVaultImage;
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

// ---- Propriétés (frontmatter) en Lecture (modifiables) et Split (lecture seule) ----
// Le Live Preview affiche le même formulaire dans CodeMirror (liveProperties.js).
let tagSuggestions = null;

function vaultTagNames() {
  const { rootPath, vaultEpoch } = state;
  if (!rootPath) return [];
  const fresh = tagSuggestions && tagSuggestions.root === rootPath && tagSuggestions.epoch === vaultEpoch &&
    Date.now() - tagSuggestions.at < 60_000;
  if (!fresh) {
    const promise = listTags(rootPath).then((tags) => tags.map((entry) => entry.tag)).catch(() => []);
    tagSuggestions = { root: rootPath, epoch: vaultEpoch, at: Date.now(), promise };
  }
  return tagSuggestions.promise;
}

function clearPreviewProperties() {
  const panel = $('previewProperties');
  panel.hidden = true;
  panel.replaceChildren();
}

function renderPreviewProperties(content) {
  const parsed = parseProperties(content);
  if (!parsed.frontmatter) { clearPreviewProperties(); return; }
  const panel = $('previewProperties');
  const { innerFrom, closeFrom } = parsed.frontmatter;
  panel.hidden = false;
  renderProperties(panel, {
    parsed,
    readOnly: state.mode !== 'view' || isLocked(),
    raw: parsed.ok ? '' : content.slice(innerFrom, closeFrom),
    apply: (op) => (state.mode === 'view' && !isLocked() ? editor.applyProperties(op) : { error: 'read-only' }),
    getTags: vaultTagNames,
    onUndo: (again) => editor.undo(again),
  });
}

/** Palette « Ajouter une propriété » : formulaire en Live/Lecture, YAML brut sinon. */
function addPropertyCommand() {
  if (!state.current || utilityTabs.active || state.attachment || isLocked()) return;
  if (state.mode === 'edit' || state.mode === 'split') {
    editor.addPropertySource();
    return;
  }
  const panel = state.mode === 'live'
    ? $('cmHost').querySelector('.lp-properties:not(.lp-properties-invalid)')
    : $('previewProperties');
  if (panel && !panel.hidden && openAddProperty(panel)) {
    panel.scrollIntoView({ block: 'nearest' });
    return;
  }
  const parsed = parseProperties(editor.getValue());
  if (parsed.frontmatter && !parsed.ok) {
    showToast(t('propertiesUnsupported'));
    return;
  }
  requestAddProperty();
  // Sans frontmatter : un bloc vide est créé (annulable) et le formulaire s'ouvre au rendu.
  if (!parsed.frontmatter && editor.applyProperties((text) => createFrontmatter(text)) !== true) {
    requestAddProperty(false);
    return;
  }
  if (state.mode === 'live') $('cmHost').querySelector('.cm-scroller').scrollTop = 0;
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
      renderPreviewProperties(content);
      hydrateExcalidrawNotePreview($('preview'), drawing, isCurrent, syncPreviewScroll);
      translateEmbedErrors($('preview'));
      tasksController?.hydrate($('preview'));
      galleries.hydrate($('preview'), isCurrent, relativePath);
      vaultImages.hydrate($('preview'), isCurrent);
      hydrateRich($('preview'), syncPreviewScroll);
      createEmbedPreviewHydrator(rootPath, isCurrent)($('preview'));
      pane.scrollTop = previewRestore?.top ?? scrollTop;
      pane.scrollLeft = previewRestore?.left ?? scrollLeft;
      previewRestore = undefined;
      if (outlineShown()) outlineView.highlight();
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
  if (serverTokenReloading || (isLocked() && !allowLocked)) return false;
  if (pendingSave) return pendingSave;
  drawingView?.flush();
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

function captureSaveTarget() {
  const { current, vaultEpoch, rootPath, activeTab } = state;
  return { ...current, current, vaultEpoch, rootPath, activeTab, editRevision };
}

async function writeCurrent(manual) {
  const target = captureSaveTarget();
  const { vaultEpoch: epoch, rootPath, current } = target;
  const identity = IS_TAURI ? null : getWebToken();
  webSaveRejection = undefined;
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
    if (state.view === 'recent' || (state.view === 'bookmarks' && bookmarkSort === 'date')) renderNoteList();
    return !state.dirty;
  } catch (e) {
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath || current !== state.current) return false;
    if (state.noteMissing) { showUnsaved(); return false; }
    if (isWebUnauthorized(e)) {
      webSaveRejection = { target, identity };
      showUnsaved();
      showToast(t('serverTokenSaveRejected'));
      if (!manual) clearTimeout(state.saveTimer);
      return false;
    }
    const msg = String(e?.message ?? e);
    if (msg.includes('VAULT_CHANGED')) {
      setStatus('unsaved', 'dirty');
      showToast(t('noteSaveRequired'));
      return false;
    }
    if (!IS_TAURI && e?.status !== 409) {
      setStatus('unsaved', 'error');
      showToast(t(e?.status === 403 ? 'webNoteSaveForbidden' : 'webNoteSaveFailed'));
    } else {
      setStatus('conflict', 'error');
      showToast(!IS_TAURI || msg.startsWith('CONFLICT:') ? t('conflict') : String(e));
    }
    if (!manual) clearTimeout(state.saveTimer);
    return false;
  }
}

async function refreshList(isRelevant = () => !state.vaultTransition) {
  if (!state.rootPath) return false;
  const token = ++listToken;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const notes = await listNotes(rootPath).catch((error) => {
    if (isRelevant()) rejectDashboardAccess(error, rootPath, epoch);
    throw error;
  });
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
    state.attachmentStatus = 'ready';
    syncVaultGallery();
    if (shouldClose && !isLocked()) {
      void closeFileTab(state.activeTab, { catalogChange: true });
    }
    renderTabs();
    if (state.view === 'diagrams') diagramSidebar.refreshThumbnails();
    else if (state.view === 'files') renderNoteList();
    return true;
  } catch (error) {
    rejectDashboardAccess(error, rootPath, vaultEpoch);
    if (current()) {
      state.attachmentStatus = 'error';
      syncVaultGallery();
      showToast(t('attachmentListError'));
    }
  }
  return false;
}

async function refreshFolders() {
  const token = ++folderListToken;
  const { rootPath, vaultEpoch } = state;
  if (!rootPath) return;
  const paths = await listFolders(rootPath).catch((error) => {
    rejectDashboardAccess(error, rootPath, vaultEpoch);
    return null;
  });
  if (paths && token === folderListToken && rootPath === state.rootPath && vaultEpoch === state.vaultEpoch) {
    const previous = new Set(state.folders);
    if (paths.length === previous.size && paths.every((path) => previous.has(path))) return;
    state.folders = paths;
    if (state.view === 'files') renderNoteList();
  }
}

function refreshDerivedViews({ invalidateDashboard = true } = {}) {
  if (state.vaultTransition) return;
  if (invalidateDashboard) dashboard.invalidate();
  // Vue Diagrammes : pas d'invalidation ici (appelé à chaque autosave) ; le watcher
  // remonte aussi les écritures de l'app (touchesDiagramView, debounce).
  if (state.fileMeta) scheduleFileMeta();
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
    onChange: dashboard.invalidate,
    reconcile: async ({ paths, resync }) => {
      // Vue Diagrammes : rafraîchissement différé (debounce) et miniatures invalidées.
      if (resync || touchesDiagramView(paths)) diagramSidebar.invalidate();
      // Diagrammes natifs seuls : ni notes ni pièces jointes à relire.
      if (!resync && onlyNativeDiagrams(paths)) {
        if (state.current?.content.includes('![[')) {
          diagramPreviewReads = undefined;
          refreshLiveEmbeds();
          if (['split', 'view'].includes(state.mode)) schedulePreview();
        }
        return;
      }
      if (resync || [...paths].some(attachmentMime)) {
        await refreshAttachments();
        if (!sameVault()) return;
        if (!resync && [...paths].every(attachmentMime)) {
          searchController?.refreshActive();
          return;
        }
      }
      // Wait for a preexisting selection rather than applying a reload to its predecessor.
      if (pendingSelection) await pendingSelection.promise;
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
        receive({ resync: true }, { notify: false });
        return;
      }
      if (resync || previousPaths.length !== state.notes.length ||
        previousPaths.some((note, i) => note.relativePath !== state.notes[i].relativePath)) {
        void loadBookmarksForVault();
        void loadFileStylesForVault();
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
          syncDeleteNoteButton();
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
            drawingView?.reload(disk.content);
            schedulePreview();
          },
        });
      }
      if (!sameVault()) return;
      if (token !== selectToken && (resync || paths.has(state.current?.relativePath) || pendingSelection)) {
        receive({ resync: true }, { notify: false });
      }
      refreshDerivedViews({ invalidateDashboard: false });
    },
  });
  void subscribeVaultEvents(receive, signal, {
    onError: (error) => { if (sameVault()) rejectDashboardAccess(error, rootPath, vaultEpoch); },
  })?.catch(() => {
    if (!signal.aborted) console.warn('Could not subscribe to desktop vault events.');
  });
}

async function selectFile(relativePath, { readFile, onSelected, onReadError }) {
  if (isLocked() || !state.rootPath || inlineDiagram?.redirectToSession()) return 'stale';
  drawingView?.flush();
  const token = ++selectToken;
  const utilityGeneration = utilityTabs.generation;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const selection = selectFileSafely({
    relativePath,
    isSelectionCurrent: () => !isLocked() && !inlineDiagram?.active &&
      token === selectToken && utilityGeneration === utilityTabs.generation &&
      epoch === state.vaultEpoch && rootPath === state.rootPath,
    isDirty: () => state.dirty,
    saveCurrent: () => saveCurrent(false),
    readFile: readFile && ((path) => readFile(path, rootPath)),
    onSaveError: showBlockedNoteNavigation,
    onReadError,
    onSelected: (file) => onSelected(file, rootPath),
  });
  pendingSelection = { relativePath, promise: selection };
  try { return await selection; }
  finally { if (pendingSelection?.promise === selection) pendingSelection = undefined; }
}

function focusWorkspaceTab(tab) {
  const target = $(`file-tab-${tab.id}`);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function focusTabOrFilter() {
  const tab = utilityTabs.active ?? state.activeTab ?? workspaceTabs()[0];
  if (tab) focusWorkspaceTab(tab);
  else $('noteFilter').focus();
}

function activateFile(path, kind, {
  newTab = false, targetTab, closing, focusTab = false, historyStep = 0, keepSidebarView = false,
} = {}) {
  if (!['note', 'attachment'].includes(kind) || hasModal() || isLocked() || !state.rootPath) return 'stale';
  if (kind === 'note' && sameDialogVault(pendingNoteDeletes.get(path))) return 'stale';
  const existing = targetTab ?? state.tabs.find((tab) => tab.path === path && tab.kind === kind);
  if (existing && existing === state.activeTab && !closing) {
    if (inlineDiagram?.redirectToSession()) return 'stale';
    selectToken += 1;
    if (utilityTabs.active?.id === 'gallery') vaultGallery.captureScroll();
    utilityTabs.leave();
    updateWorkspace();
    renderTabs();
    if (focusTab) focusWorkspaceTab(existing);
    else if (kind === 'attachment') $('attachmentTitle').focus();
    else if (state.mode === 'view') $('previewPane').focus();
    else editor.focus();
    if (!keepSidebarView) {
      if (state.revealedFile) {
        state.revealedFile = '';
        renderNoteList();
      }
      revealSelectedFile();
    }
    updateNoteInfo();
    return 'selected';
  }
  return selectFile(path, {
    readFile: kind === 'note' ? readNote : null,
    onReadError: (error) => {
      if (!reportServerAccessRejection(error)) showToast(String(error));
    },
    onSelected: (note, rootPath) => {
      if (targetTab && !state.tabs.includes(targetTab)) return;
      // Un clic simple depuis Favoris/Tags laisse la vue courante intacte, même si elle a changé pendant l'attente.
      if (!keepSidebarView) state.revealedFile = '';
      const previous = state.activeTab;
      const tab = existing ?? { id: ++tabId, kind, path, mode: state.defaultMode, history: [{ path, kind }], historyIndex: 0 };
      if (!existing) {
        if (previous && !newTab && !closing) {
          state.tabs[state.tabs.indexOf(previous)] = tab;
          tab.mode = previous.kind === 'note' ? previous.mode : state.defaultMode;
          Object.assign(tab, stepTabHistory(previous, { path, kind }, historyStep));
        } else state.tabs.push(tab);
      }
      if (!closing && state.tabs.includes(previous)) rememberActiveTab(previous);
      forgetTab(closing);
      state.activeTab = tab;
      if (utilityTabs.active?.id === 'gallery') vaultGallery.captureScroll();
      utilityTabs.leave();
      recordOpened(path);

      if (kind === 'attachment') {
        state.attachment = path;
        clearCurrent();
        if (!keepSidebarView) revealSelectedFile();
        void attachmentViewer.open(path, rootPath, { snapshot: tab.preview, focus: !focusTab });
      } else {
        clearAttachment();
        state.current = note;
        state.dirty = false;
        state.noteMissing = false;
        webSaveRejection = undefined;
        webAccessRejected = false;
        embedContext = newEmbedContext();
        const unchanged = Boolean(tab.revision && tab.revision === note.revision);
        editor.setValue(note.content, embedContext, unchanged ? tab.snapshot : undefined);
        vaultImages.release($('preview'));
        $('preview').replaceChildren();
        clearPreviewProperties();
        $('previewPane').scrollTop = 0;
        $('previewPane').scrollLeft = 0;
        previewRestore = unchanged ? tab.preview : undefined;
        headerRename = null;
        renderNoteTitle();
        setStatus('saved');
        updateInputLock();
        applyMode(tab.mode, { remember: false });
        if (diagramsEnabled()) drawingView?.attach(tab, note.content);
        else drawingView?.detach();
        refreshBacklinks();
        updateNoteInfo();
        if (!focusTab) {
          if (state.mode === 'view') $('previewPane').focus();
          else editor.focus();
        }
        if (!keepSidebarView) revealSelectedFile();
      }
      if (focusTab) focusWorkspaceTab(tab);
    },
  });
}

function selectNote(path, newTab = false) { return activateFile(path, 'note', { newTab }); }
function openAttachment(path) { return activateFile(path, 'attachment'); }

async function closeFileTab(tab, { catalogChange = false } = {}) {
  // A removed attachment retained behind Gallery is not the image displayed by its modal.
  const retainedBehindGallery = catalogChange && utilityTabs.active?.id === 'gallery' && $('vaultGalleryLightbox').open;
  if (!tab || isLocked() || (hasModal() && !retainedBehindGallery) || !state.tabs.includes(tab)) return;
  if (tab !== state.activeTab) {
    // A read already in flight must not reopen an explicitly closed tab.
    if (pendingSelection?.relativePath === tab.path) selectToken += 1;
    forgetTab(tab);
    renderTabs();
    return;
  }
  if (utilityTabs.active) {
    // Keep the utility in front while saving/closing the retained file.
    await selectFile(tab.path, { onSelected: () => {
      forgetTab(tab);
      state.activeTab = null;
      clearAttachment();
      clearCurrent();
    } });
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
function showVaultOpenError(error) {
  if (!reportServerAccessRejection(error)) showToast(String(error?.message || error));
}

function showBlockedNoteNavigation() {
  // Ne pas remplacer le diagnostic 401 de l'enregistrement par le rappel générique.
  if (webSaveRejection?.target.current !== state.current) showToast(t('noteSaveRequired'));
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
    onSaveError: showBlockedNoteNavigation,
    onOpenError: showVaultOpenError,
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
    showVaultOpenError(e);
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
const noteLineNavigation = {
  getSelection: () => ({
    token: selectToken, epoch: state.vaultEpoch, path: state.current?.relativePath,
    dirty: state.dirty || Boolean(utilityTabs.active) || isLocked(),
  }),
  moveToLine: (index) => {
    if (state.mode === 'view') applyMode('split');
    editor.moveToLine(index, true);
  },
  onError: (error) => showToast(String(error?.message || error)),
};
const openNoteAtLine = (path, line) => navigateToNoteLine({ ...noteLineNavigation, path, line, selectNote });

async function reindexCurrentVault() {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  if (!rootPath || isLocked()) throw new Error('VAULT_CHANGED');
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

/** Vault file for an Obsidian link target (`Note`, `dir/Note`, `image.png`), notes first. */
function resolveLinkTarget(target, files = [...state.notes, ...state.attachments]) {
  const clean = String(target || '').split('#')[0].split('|')[0].trim().replace(/^\/+/, '').toLowerCase();
  if (!clean) return null;
  const candidates = [clean, `${clean}.md`];
  const exact = files.find((file) => candidates.includes(file.relativePath.toLowerCase()));
  if (exact) return exact.relativePath;
  const bases = candidates.map((name) => name.split('/').at(-1));
  return files.find((file) => bases.includes(file.relativePath.toLowerCase().split('/').at(-1)))?.relativePath ?? null;
}

// `![[X.excalidraw]]` in Edit/Live: a native file wins, otherwise the plugin note
// `X.excalidraw.md` opens in a new tab (same rule as the Rust renderer).
async function openInlineDiagram(path, position) {
  if (utilityTabs.active) return;
  const note = excalidrawNoteFor(path, state.notes);
  if (note) {
    const { rootPath, vaultEpoch } = state;
    const navigation = utilityTabs.generation;
    const token = selectToken;
    let native = true;
    try { await readDiagram(path, rootPath); } catch (error) { native = errorKey(error, 'load') !== 'diagramMissing'; }
    if (rootPath !== state.rootPath || vaultEpoch !== state.vaultEpoch ||
        navigation !== utilityTabs.generation || token !== selectToken) return;
    if (!native) { void selectNote(note, true); return; }
  }
  inlineDiagram?.open(path, position);
}

function openDrawingLink(target, event) {
  const path = resolveLinkTarget(target);
  if (!path) { showToast(t('noteNotFound')); return; }
  if (/\.md$/i.test(path)) void selectNote(path, event ? opensInNewTab(event) : false);
  else void openAttachment(path);
}

const hasModal = () => Boolean(document.querySelector('dialog[open]'));

function updateDrawingButtons() {
  const enabled = diagramsEnabled();
  const disabled = !enabled || creatingDrawing || isLocked() || !state.current || state.noteMissing || state.mode === 'view';
  drawingButtons.forEach((button) => { button.hidden = !enabled; button.disabled = disabled; });
  $('diagramMenu').hidden = !enabled;
  const topDisabled = !enabled || isLocked() || !state.rootPath;
  for (const id of topDiagramButtons) {
    $(id).hidden = !enabled;
    $(id).disabled = topDisabled;
  }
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
  if (format === 'excalidraw') return createExcalidrawNoteInNote();
  const { current, rootPath, mode, vaultEpoch } = state;
  if (!diagramsEnabled() || !current || !rootPath || state.noteMissing || mode === 'view' || isLocked() ||
      hasModal() || creatingDrawing || inlineDiagram.redirectToSession()) return;

  const path = newDiagramPath(format);
  const target = editor.prepareDiagramEmbed(path);
  if (!target) { showToast(t('diagramInsertOutsideCode')); return; }
  const token = selectToken;
  const navigation = utilityTabs.generation;
  const webIdentity = IS_TAURI ? null : getWebToken();
  const isCurrent = () => state.current === current && state.rootPath === rootPath &&
    state.vaultEpoch === vaultEpoch && selectToken === token && navigation === utilityTabs.generation &&
    state.mode === mode && !state.noteMissing &&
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

// Obsidian Excalidraw plugin layout: `Drawing YYYY-MM-DD HH.mm.ss.excalidraw.md` next to the
// current note, embedded with its full name (`![[….excalidraw.md]]`: the short `.excalidraw`
// form would be taken for a native diagram by the editor widgets) and opened in a new tab.
async function createExcalidrawNoteInNote() {
  const { current, rootPath, mode, vaultEpoch } = state;
  if (!diagramsEnabled() || !current || !rootPath || state.noteMissing || mode === 'view' || isLocked() ||
      hasModal() || creatingDrawing || inlineDiagram.redirectToSession()) return;
  const slash = current.relativePath.lastIndexOf('/');
  const folder = slash < 0 ? '' : current.relativePath.slice(0, slash);
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  const taken = new Set(state.notes.map((note) => note.relativePath.toLowerCase()));
  let title = `Drawing ${stamp}.excalidraw`;
  for (let n = 2; taken.has(`${folder ? `${folder}/` : ''}${title}.md`.toLowerCase()); n += 1) {
    title = `Drawing ${stamp} (${n}).excalidraw`;
  }
  const notePath = `${folder ? `${folder}/` : ''}${title}.md`;
  const target = editor.prepareDiagramEmbed(notePath);
  if (!target) { showToast(t('diagramInsertOutsideCode')); return; }
  const token = selectToken;
  const navigation = utilityTabs.generation;
  const isCurrent = () => state.current === current && state.rootPath === rootPath &&
    state.vaultEpoch === vaultEpoch && selectToken === token && navigation === utilityTabs.generation &&
    !state.noteMissing && !isLocked() &&
    !hasModal() && target.isCurrent();

  creatingDrawing = true;
  updateDrawingButtons();
  pendingCrud += 1;
  try {
    const created = await createNote(folder, title, rootPath);
    await saveNote(created.relativePath, newExcalidrawNote(), created.modifiedAt, rootPath, created.revision);
    const inserted = isCurrent() && created.relativePath === notePath && target.insert() != null;
    if (!inserted) showToast(`${t('diagramCreatedWithoutEmbed')} ${created.relativePath}`);
    if (rootPath !== state.rootPath || vaultEpoch !== state.vaultEpoch) return;
    await refreshList();
    if (rootPath !== state.rootPath || vaultEpoch !== state.vaultEpoch || isLocked()) return;
    refreshDerivedViews();
    if (token === selectToken && navigation === utilityTabs.generation) await selectNote(created.relativePath, true);
  } catch (error) {
    if (isCurrent()) showToast(String(error));
  } finally {
    pendingCrud -= 1;
    creatingDrawing = false;
    updateDrawingButtons();
  }
}

function canMoveNote() {
  return !isLocked() && !utilityTabs.active && !pendingCrud && !state.noteMissing && /\.md$/i.test(state.current?.relativePath || '');
}

function beginNoteDestination(copyPath, imagePath) {
  const copy = typeof copyPath === 'string';
  const image = typeof imagePath === 'string';
  if (!(copy || image ? canRenameNote() : canMoveNote()) || (!image && inlineDiagram?.redirectToSession())) return null;
  const { current, vaultEpoch, rootPath } = state;
  const path = copy ? copyPath : image ? imagePath : current.relativePath;
  if (copy && state.noteMissing && current?.relativePath === path) return null;
  selectToken += 1; // Invalidate a read/navigation that started before the modal.
  stopWatchingVault();
  state.moving = true;
  updateInputLock();
  const slash = path.lastIndexOf('/');
  return { copy, image, path, current, vaultEpoch, rootPath, sourceFolder: slash < 0 ? '' : path.slice(0, slash) };
}

const sameDestinationVault = ({ vaultEpoch, rootPath }) =>
  !state.vaultTransition && vaultEpoch === state.vaultEpoch && rootPath === state.rootPath;
const isDestinationCurrent = (context) => state.moving && sameDestinationVault(context);

function addDestinationFolder(path) {
  ++folderListToken;
  state.folders = [...new Set([...state.folders, path])].sort((a, b) => a.localeCompare(b));
  renderNoteList();
  dashboard.invalidate();
}

function endMoveNote() {
  state.moving = false;
  updateInputLock();
  watchVault(); // Resync any events that arrived while the move owned the note.
  refreshDerivedViews();
  if (state.dirty && !state.noteMissing) scheduleSave();
}

async function commitMoveNote({ current, vaultEpoch, rootPath }, folder, name) {
  const isCurrent = () => state.moving && !state.noteMissing && current === state.current &&
    vaultEpoch === state.vaultEpoch && rootPath === state.rootPath && !inlineDiagram?.active;
  const { message, moved } = await moveNoteSafely({
    current, folder, name, isCurrent, isDirty: () => state.dirty,
    save: () => saveCurrent(true, true),
    move: (request) => moveNote(request, rootPath),
  });
  if (!moved) return { message };
  if (!isCurrent()) return { message: 'moveConflict' };

  const { note, bookmarks } = moved;
  const { relativePath } = note;
  const oldPath = current.relativePath;
  // Keep CodeMirror's selection, viewport and undo history. Any late editor
  // transaction stays dirty on the new path, using the moved file as its base.
  state.current = state.dirty ? { ...note, content: current.content } : note;
  state.noteMissing = false;
  ++selectToken;
  applyRenamedNote(oldPath, note, bookmarks);
  recordOpened(relativePath);
  renderNoteTitle();
  if (state.dirty) showUnsaved();
  else setStatus('saved');
  refreshLiveEmbeds();
  schedulePreview();
  rewriteLinksLater([{ from: oldPath, to: relativePath }], { movedPath: relativePath });
  if (!bookmarks) return { notice: 'moveBookmarkWarning' };
  return { notice: name === undefined ? 'moveDone' : 'renameDone' };
}

async function commitMoveImage(context, folder) {
  const { path, vaultEpoch, rootPath } = context;
  if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
  if (state.dirty && !await saveCurrent(true, true)) return { message: 'moveSaveRequired' };
  if (!isDestinationCurrent(context) || state.dirty) return { message: 'moveConflict' };
  try {
    const moved = await moveImage({ relativePath: path, folder }, rootPath);
    if (!isDestinationCurrent(context) || vaultEpoch !== state.vaultEpoch || rootPath !== state.rootPath) {
      return { message: 'moveConflict' };
    }
    const nextPath = moved.relativePath;
    const wasOpen = state.attachment === path;
    applyRenamedPaths((item) => item === path ? nextPath : item);
    if (wasOpen) {
      attachmentViewer.close();
      void attachmentViewer.open(nextPath, rootPath);
    }
    await Promise.all([refreshAttachments(), refreshFolders(), loadFileStylesForVault()]);
    if (!isDestinationCurrent(context)) return { message: 'moveConflict' };
    rewriteLinksLater([{ from: path, to: nextPath }], { attachment: true, movedPath: nextPath });
    return { notice: 'moveImageDone' };
  } catch (error) {
    return { message: moveErrorKey(error) };
  }
}

// Without an explicit folder, a new note goes next to the open note.
async function showNewNoteDialog(folder) {
  if (typeof folder !== 'string') {
    const path = utilityTabs.active ? '' : state.current?.relativePath ?? '';
    folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  }
  if (isLocked() || !state.rootPath || hasModal() || inlineDiagram?.redirectToSession()) return;
  const dialog = $('newNoteDialog');
  const context = { rootPath: state.rootPath, epoch: state.vaultEpoch };
  newNoteContext = context;
  dialog.returnValue = '';
  $('newNoteTitleInput').value = '';
  dialog.showModal();
  $('newNoteTitleInput').focus();
  await newNoteFolders.load(context, listFolders, folder);
}

function syncNewNoteButtons() {
  if (!newNoteFolders) return;
  $('newNoteCreate').disabled = newNoteFolders.selected() === null;
  $('newNoteCancel').disabled = newNoteFolders.busy;
}

let newNoteContext;
let newNoteFolders;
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

// ---- Coller / déposer une image (Édition, Live Preview, Split) ----
// L'image est enregistrée dans le vault (jamais d'écrasement), puis `![[nom]]` est inséré
// à l'endroit du collage/dépôt en une étape d'annulation : Ctrl+Z retire le lien, pas le fichier.
function pasteImageFiles(dataTransfer, kind, track) {
  if (!canUseEditor() || state.noteMissing || hasModal()) return false;
  const folder = attachmentFolder(attachmentSettings.get(), state.current.relativePath);
  const prefix = folder ? `${folder}/` : '';
  const taken = state.attachments.map((file) => file.relativePath)
    .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
    .map((path) => path.slice(prefix.length));
  const pasteStem = kind === 'paste' ? expandPasteName(pasteNameSettings.get(), {
    fileName: fileName(state.current.relativePath),
    imageNameKey: frontmatterImageNameKey(editor.getValue()),
  }) : undefined;
  const picked = pickImageFiles(dataTransfer, { kind, pasteStem, taken });
  if (!picked) return false;
  if (!picked.files.length) {
    showToast(t('imagePasteUnsupported'));
    return true;
  }
  const insertion = track();
  const { current, rootPath, vaultEpoch } = state;
  const sameVault = () => rootPath === state.rootPath && vaultEpoch === state.vaultEpoch && !state.vaultTransition;
  void (async () => {
    const saved = [];
    for (const { file, name } of picked.files) {
      if (!sameVault()) break;
      try {
        if (file.size > MAX_ATTACHMENT_UPLOAD_BYTES) throw new Error('attachment_too_large');
        const bytes = new Uint8Array(await file.arrayBuffer());
        saved.push((await saveAttachment(folder, name, bytes, rootPath)).relativePath);
      } catch (error) {
        showToast(`${t(attachmentSaveErrorKey(error))} ${name}`);
      }
    }
    if (picked.rejected) showToast(t('imagePasteUnsupported'));
    if (!saved.length || !sameVault()) {
      insertion.cancel();
      return;
    }
    await refreshAttachments();
    if (!sameVault()) return insertion.cancel();
    const known = [...state.attachments.map((file) => file.relativePath), ...saved];
    if (current !== state.current || !canUseEditor() || !insertion.insert(attachmentLinksText(saved, known))) {
      insertion.cancel();
      showToast(`${t('imagePasteNotInserted')} ${saved.join(', ')}`);
      return;
    }
    dashboard.invalidate();
    refreshLiveEmbeds();
  })();
  return true;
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

const isWebUnauthorized = (error) => !IS_TAURI && error?.status === 401;

function rejectDashboardAccess(error, rootPath, vaultEpoch) {
  if (!serverTokenReloading && rootPath === state.rootPath && vaultEpoch === state.vaultEpoch &&
      isDashboardAccessRefusal(error)) dashboard.rejectAccess();
}

function reportServerAccessRejection(error) {
  if (!isWebUnauthorized(error)) return false;
  webAccessRejected = true;
  refreshServerConnectionHelp();
  showToast(t('serverTokenRejected'));
  return true;
}

function refreshServerConnectionHelp() {
  if (IS_TAURI) return;
  $('welcomeServerAuth').hidden = !webAccessRejected;
  const status = $('serverConnectionAuthStatus');
  const key = webSaveRejection?.target.current === state.current ? 'serverTokenSaveRejected'
    : webAccessRejected ? 'serverTokenRejected' : '';
  const message = key ? t(key) : '';
  if (status.textContent !== message) status.textContent = message;
  status.hidden = !key;
}

function setServerTokenApplyStatus(key = '') {
  const status = $('serverTokenApplyStatus');
  if (key) status.dataset.i18n = key;
  else delete status.dataset.i18n;
  status.textContent = key ? t(key) : '';
  status.hidden = !key;
}

async function confirmServerTokenDraft(content) {
  const dialog = $('serverTokenDraftDialog');
  const draft = $('serverTokenDraft');
  const confirmed = $('serverTokenDraftConfirmed');
  const proceed = $('serverTokenDraftContinue');
  dialog.returnValue = 'cancel'; // Échap et une soumission implicite annulent.
  confirmed.checked = false;
  proceed.disabled = true;
  draft.value = content;
  try {
    dialog.showModal();
    await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
    return dialog.returnValue === 'continue' && confirmed.checked;
  } finally {
    draft.value = '';
  }
}

async function applyServerToken(event) {
  event.preventDefault();
  const input = $('tokenInput');
  const button = $('serverTokenApply');
  const previous = getWebToken();
  const next = input.value.trim();
  if (input.disabled || next === previous) return;
  const ready = () => !isLocked() && !hasModal() && !inlineDiagram.active && !state.noteMissing &&
    !pendingCrud && !pendingSelection && !creatingDrawing && utilityTabs.active?.id === 'settings';
  const blocked = () => setServerTokenApplyStatus('serverTokenApplyBlocked');
  if (!ready()) return blocked();

  input.disabled = button.disabled = true;
  setServerTokenApplyStatus('serverTokenApplying');
  try {
    drawingView?.flush();
    const snapshot = captureSaveTarget();
    const previousRejection = webSaveRejection;
    const selection = selectToken;
    const navigation = utilityTabs.generation;
    const sameDraft = (target) => target.current === state.current && target.activeTab === state.activeTab &&
      target.rootPath === state.rootPath && target.vaultEpoch === state.vaultEpoch && target.editRevision === editRevision &&
      target.relativePath === state.current?.relativePath && target.content === state.current?.content;
    const canApply = () => ready() && !pendingSave && getWebToken() === previous &&
      selection === selectToken && navigation === utilityTabs.generation && sameDraft(snapshot);

    // Toute écriture (nouvelle ou déjà en vol) se termine sous l'ancienne identité.
    const saved = await saveCurrent(true);
    drawingView?.flush();
    if (!canApply()) return blocked();
    if (!saved) {
      const rejection = webSaveRejection;
      const sameRevision = (target) => target.revision === state.current?.revision &&
        target.modifiedAt === state.current?.modifiedAt;
      const canCopy = () => state.dirty && rejection && rejection !== previousRejection && rejection === webSaveRejection &&
        rejection.identity === previous && sameDraft(rejection.target) &&
        sameRevision(rejection.target) && sameRevision(snapshot);
      if (!canCopy()) return blocked();
      setServerTokenApplyStatus();
      if (!await confirmServerTokenDraft(snapshot.content)) {
        input.value = previous;
        return;
      }
      drawingView?.flush();
      if (!canApply() || !canCopy()) return blocked();
    } else if (state.dirty) {
      return blocked();
    }

    try {
      localStorage.removeItem(SIDEBAR_STORAGE_KEY);
      setWebToken(next);
    } catch {
      setServerTokenApplyStatus('serverTokenStorageError');
      return;
    }
    // Aucun autosave de cet onglet ne doit pouvoir partir sous la nouvelle identité.
    serverTokenReloading = true;
    dashboard.setContext();
    stopWatchingVault();
    clearTimeout(state.saveTimer);
  } catch {
    return blocked();
  } finally {
    if (!serverTokenReloading) {
      input.disabled = button.disabled = false;
      if (utilityTabs.active?.id === 'settings' && document.activeElement === document.body) button.focus();
    }
  }
  window.location.reload();
}

// Prépare l'onglet Paramètres : valeurs relues à l'ouverture, brouillons conservés s'il est déjà ouvert.
function prepareSettings(section, fresh) {
  if (fresh) {
    $('settingsModulesStatus').textContent = '';
    $('spellcheckStatus').textContent = '';
    const enabled = spelling.getLanguages();
    document.querySelectorAll('[data-spellcheck-language]').forEach((input) => {
      input.checked = enabled.includes(input.dataset.spellcheckLanguage);
    });
    renderAttachmentSettings();
    fileStyleSettings?.reset();
    void ocrSettings?.refresh();
  }
  if (fresh || section) settings?.open(section);
}

function renderAttachmentSettings() {
  const { mode, folder } = attachmentSettings.get();
  document.querySelectorAll('input[name="attachmentFolderMode"]').forEach((input) => {
    input.checked = input.value === mode;
  });
  $('attachmentSubfolder').value = folder;
  $('attachmentSubfolder').disabled = mode !== 'folder';
  $('attachmentSubfolder').removeAttribute('aria-invalid');
  $('attachmentFolderStatus').textContent = '';
  $('pasteNamePattern').value = pasteNameSettings.get();
  $('pasteNamePattern').removeAttribute('aria-invalid');
  $('drawingExportFormat').value = drawingExportSettings.get();
  renderPasteNamePreview();
}

function renderPasteNamePreview(result = {}) {
  const status = $('pasteNameStatus');
  if (result.invalid) { status.textContent = t('pasteNameInvalid'); return; }
  const pattern = $('pasteNamePattern').value.trim() || pasteNameSettings.get();
  const name = `${expandPasteName(pattern, {
    fileName: state.current ? fileName(state.current.relativePath) : t('pasteNameSampleNote'),
  })}.png`;
  status.textContent = `${t('pasteNamePreview')} ${name}${result.persisted === false ? ` — ${t('settingsModulesNotSaved')}` : ''}`;
}

function changeAttachmentSettings(next) {
  const result = attachmentSettings.set(next);
  const input = $('attachmentSubfolder');
  const status = $('attachmentFolderStatus');
  if (result.invalid) {
    input.setAttribute('aria-invalid', 'true');
    status.textContent = t('attachmentFolderInvalid');
    return;
  }
  const { mode, folder } = attachmentSettings.get();
  input.removeAttribute('aria-invalid');
  input.disabled = mode !== 'folder';
  if (document.activeElement !== input) input.value = folder;
  status.textContent = result.persisted === false ? t('settingsModulesNotSaved') : '';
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
    dashboard.invalidate();
    // Vue masquée ; si elle était active, retour à Fichiers (applySidebarView).
    applySidebarView(state.view);
  }
}

function canUseEditor() {
  return Boolean(state.current && state.mode !== 'view' && !utilityTabs.active && !state.attachment && !isLocked());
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
    render: async (selected) => highlightHtmlForExport(await renderMarkdown(selected, relativePath, rootPath)),
  });
  const messages = {
    empty: 'copyHtmlEmpty', render: 'copyHtmlRenderFailed', stale: 'copyHtmlStale',
    denied: 'copyHtmlDenied', unavailable: 'copyHtmlUnavailable',
  };
  showToast(t(result.ok ? 'copyHtmlDone' : messages[result.reason] || 'copyHtmlUnavailable'));
}

let tableStrip = null;

function updateTableTools() {
  const enabled = modules.isEnabled('tables');
  $('tableToolsBtn').hidden = !enabled;
  $('tableToolsBtn').disabled = !enabled || !canUseEditor();
  $('simpleTableBtn').hidden = enabled;
  $('simpleTableBtn').disabled = enabled || !canUseEditor();
  if (tableStrip && ($('tableToolsBtn').hidden || $('tableToolsBtn').disabled)) tableStrip.setExpanded(false);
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
  ...MODES.map((mode) => ({ id: `mode-${mode}`, labelKey: modeLabelKey(mode), run: () => applyMode(mode),
    available: () => !state.attachment && !utilityTabs.active })),
  { id: 'next-mode', labelKey: 'switcherNextMode', run: () => applyMode(nextMode(state.mode)),
    available: () => !state.attachment && !utilityTabs.active },
  { id: 'new-note', labelKey: 'newNote', run: showNewNoteDialog, available: () => Boolean(state.rootPath) },
  { id: 'delete-note', labelKey: 'deleteNote', run: deleteCurrentNote,
    available: () => !isLocked() && !utilityTabs.active && Boolean(state.current) && !state.noteMissing },
  { id: 'diagrams', labelKey: 'diagrams', run: () => applySidebarView('diagrams'), available: () => diagramsEnabled() && Boolean(state.rootPath) },
  { id: 'table-tools', labelKey: 'tableTools', run: showTableTools, available: () => canUseEditor() && modules.isEnabled('tables') },
  { id: 'table-insert', labelKey: 'tableInsert', run: () => applyTableCommand('insert'), available: canUseEditor },
  { id: 'copy-html', labelKey: 'copyAsHtml', run: copyHtml, available: canCopyHtml },
  { id: 'copy-relative-path', labelKey: 'copyRelativePath', run: () => copyFilePath(activeFilePath()),
    available: () => Boolean(activeFilePath()) },
  { id: 'copy-absolute-path', labelKey: 'copyAbsolutePath', run: () => copyFilePath(activeFilePath(), true),
    available: () => IS_TAURI && Boolean(activeFilePath()) },
  { id: 'add-property', labelKey: 'propertiesAdd', run: addPropertyCommand,
    available: () => Boolean(state.current) && !utilityTabs.active && !state.attachment && !isLocked() },
  { id: 'open-vault', labelKey: IS_TAURI ? 'openVault' : 'connectServer', run: openVaultDialog },
  { id: 'search', labelKey: 'searchTitle', run: () => searchController?.open() },
  { id: 'view-files', labelKey: 'viewFilesTooltip', run: () => applySidebarView('files') },
  { id: 'view-recent', labelKey: 'viewRecentTooltip', run: () => applySidebarView('recent') },
  { id: 'view-bookmarks', labelKey: 'viewBookmarksTooltip', run: () => applySidebarView('bookmarks') },
  { id: 'view-tags', labelKey: 'viewTagsTooltip', run: () => applySidebarView('tags') },
  { id: 'view-outline', labelKey: 'viewOutlineTooltip', run: () => detailPanel.reveal('outline') },
  { id: 'detail-panel', labelKey: 'detailPanelToggle', run: () => detailPanel.setOpen(!detailPanel.open) },
  ...UTILITY_TABS.map((tab) => ({
    id: tab.id, labelKey: tab.labelKey, run: () => showUtilityTab(tab),
    available: () => !tab.needsVault || Boolean(state.rootPath),
  })),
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
  if (IS_TAURI) {
    document.querySelectorAll('[data-web-server-connection]').forEach((element) => element.remove());
  } else {
    $('settingsTabServerConnection').hidden = false;
    $('welcomeOpenBtn').dataset.i18n = 'connectServer';
  }
  setLanguage(localStorage.getItem('uiLanguage') || 'fr');
  $('languageSelect').value = getLanguage();
  refreshHelpShortcuts($('help-panel'), getLanguage());
  indexStatus.refreshLocale();
  vaultGallery.refreshLocale();
  void showAppVersion();
  applyMode(state.mode);
  applySidebarView(state.view);
  initSidebar({
    loadPreferences,
    savePreferences,
    isCurrent: () => !serverTokenReloading,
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
  const theme = createThemeController();
  settings = initSettings({
    tabs: [...document.querySelectorAll('#settings-panel [data-settings-tab]')],
    panels: [...document.querySelectorAll('#settings-panel [data-settings-panel]')],
    search: $('settingsSearch'), searchStatus: $('settingsSearchStatus'),
    sidecarToggle: $('showSidecarToggle'),
    themeSelect: $('themeSelect'), themeStatus: $('themeStatus'), getTheme: theme.get, onThemeChange: theme.set,
    moduleToggles: document.querySelectorAll('[data-builtin-module]'),
    whatsNew: $('whatsNewList'),
    about: {
      version: $('aboutVersion'), buildDate: $('aboutBuildDate'),
      runtimeLabel: $('aboutRuntimeLabel'),       runtimeVersion: $('aboutRuntimeVersion'),
            links: [...document.querySelectorAll('#about-panel [data-external-link]')],
    },
    isSidecarShown: () => state.showSidecar,
    onSidecarChange: (show) => {
      state.showSidecar = show;
      state.revealedFile = '';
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
  fileStylePicker = createFileStylePicker($('fileStyleDialog'), { t });
  fileStyleSettings = initFileStyleSettings($('fileStyleSettings'), {
    t,
    picker: fileStylePicker,
    getStyles: () => state.fileStyles,
    save: persistFileStyles,
  });
  fileStyleSettings.render();
  searchController = initSearch({
    searchNotes: searchCurrentVault,
    onOpenIndex: () => showUtilityTab(UTILITY_TABS.find(({ id }) => id === 'index')),
    onOpen: selectNote,
    // Résultat PDF : la page trouvée s'affiche à l'ouverture (ou tout de suite si déjà ouvert).
    onOpenAttachment: (path, options) => {
      if (options?.page) attachmentViewer?.requestPage?.(path, options.page);
      return openAttachment(path);
    },
  });
  tasksController = initTasks({
    queryTasks: queryTasksForVault,
    onOpenNote: openNoteAtLine,
    isEnabled: () => modules.isEnabled('tasks'),
  });
  const diagramsSaved = () => {
    diagramPreviewReads = undefined;
    dashboard.invalidate();
    diagramSidebar.invalidate();
    refreshLiveEmbeds();
    schedulePreview();
  };
  inlineDiagram = initInlineDiagram({
    pane: $('editorPane'), panel: $('drawioInlinePanel'), cmHost: $('cmHost'), editor,
    getRoot: () => state.rootPath, isLocked, canEdit: diagramsEnabled, onSaved: diagramsSaved, notify: showToast,
  });
  drawingView = initDrawingView({
    view: $('editorView'), host: $('drawingHost'), status: $('drawingStatus'), toggle: $('drawingToggleBtn'),
    getText: () => editor.getValue(),
    setText: (text) => editor.replaceValue(text),
    getPath: () => state.current?.relativePath ?? '',
    readImage: (path) => readAttachment(path, state.rootPath),
    resolveFile: (target) => resolveLinkTarget(target, state.attachments),
    openLink: openDrawingLink,
    exportImage: async (notePath, format, bytes) => {
      if (serverTokenReloading) return;
      const rootPath = state.rootPath;
      await exportDrawing(notePath, format, bytes, rootPath);
      if (rootPath === state.rootPath) diagramsSaved();
    },
    getExportFormats: () => drawingExportSettings.formats(),
    canEdit: () => !isLocked() && Boolean(state.current),
    notify: showToast,
  });
  diagrams = initDiagrams({
    getRoot: () => state.rootPath,
    isLocked,
    canOpen: () => diagramsEnabled() && !inlineDiagram.redirectToSession(),
    hasNote: () => Boolean(state.current && !utilityTabs.active && !state.noteMissing && !isLocked()),
    insertLink: (path, embed) => {
      if (state.mode === 'view') applyMode('edit');
      editor.insertDiagramLink(path, embed);
    },
    onSaved: diagramsSaved,
  });
  backlinks = initBacklinks({
    panel: $('backlinksPanel'), status: $('backlinksStatus'), list: $('backlinksList'),
    count: $('backlinksCount'), getBacklinks, onOpen: openNoteAtLine,
  });
  outgoingLinks = initOutgoingLinks({
    status: $('outgoingStatus'), list: $('outgoingList'), count: $('outgoingCount'),
    getOutgoing: getOutgoingLinks, onOpen: openOutgoingLink,
  });
  unlinkedMentions = initUnlinkedMentions({
    section: $('mentionsSection'), status: $('mentionsStatus'), list: $('mentionsList'), count: $('mentionsCount'),
    getMentions: getUnlinkedMentions, onOpen: openNoteAtLine, onLink: linkUnlinkedMention,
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
    title: $('moveTitle'), createButton: $('moveCreateFolderBtn'),
    begin: (copyPath, imagePath) => beginNoteDestination(copyPath, imagePath),
    end: endMoveNote, getFolders: listFolders,
    createFolder, onFolderCreated: addDestinationFolder, isCurrent: isDestinationCurrent,
    onMove: (context, folder) => context.image
      ? commitMoveImage(context, folder) : commitMoveNote(context, folder),
    onCopy: commitCopyNote,
    openCopy: (context, path) => { if (sameDestinationVault(context)) void selectNote(path); },
    focusNote: () => {
      if (utilityTabs.active || state.attachment || !state.current) $('noteFilter').focus();
      else if (state.mode === 'view') $('previewPane').focus();
      else editor.focus();
    },
    notify: showToast,
  });
  openMovePicker = movePicker.open;
  for (const button of document.querySelectorAll('.nav-history-btn')) {
    button.addEventListener('click', () => navigateTabHistory(button.dataset.nav === 'back' ? -1 : 1));
  }
  window.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || !event.altKey || event.shiftKey || event.metaKey || event.isComposing) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (!event.repeat) navigateTabHistory(event.key === 'ArrowLeft' ? -1 : 1);
  });
  // Mouse back/forward buttons, as in Obsidian.
  $('editorView').parentElement.addEventListener('mouseup', (event) => {
    if (event.button !== 3 && event.button !== 4) return;
    event.preventDefault();
    navigateTabHistory(event.button === 3 ? -1 : 1);
  });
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
  document.addEventListener('visibilitychange', syncDashboard);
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
      getCurrentVersion: async () => (await getAppInfo())?.version,
    });
    updaterController.init();
  }

  if (!IS_TAURI) {
    $('openVaultBtn').hidden = true;
    $('welcomeDefaultBtn').hidden = true;
    $('tokenInput').value = getWebToken();
    $('tokenField').addEventListener('submit', applyServerToken);
    $('serverTokenDraftConfirmed').addEventListener('change', (event) => {
      $('serverTokenDraftContinue').disabled = !event.target.checked;
    });
    $('welcomeServerSettings').addEventListener('click', () => {
      const tab = UTILITY_TABS.find((entry) => entry.id === 'settings');
      showUtilityTab(tab, { section: 'server-connection' });
    });
  }

  $('openVaultBtn').addEventListener('click', openVaultDialog);
  $('welcomeOpenBtn').addEventListener('click', openVaultDialog);
  $('welcomeDefaultBtn').addEventListener('click', openDefaultVault);
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.insertAdjacentHTML('afterbegin', iconMarkup(MODE_ICONS[btn.dataset.mode]));
    btn.addEventListener('click', () => applyMode(btn.dataset.mode));
  });
  setupFormatToolbar($('formatBar'));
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
  // Table icon: expands a second toolbar row with direct table actions; re-click or Escape folds it.
  tableStrip = setupTableToolbar({
    strip: $('tableToolbar'), toggle: $('tableToolsBtn'), icon: iconMarkup, label: t,
    run: (action) => applyTableCommand(action), more: showTableTools,
  });
  $('tableToolsBtn').addEventListener('click', () => {
    if (canUseEditor() && modules.isEnabled('tables')) tableStrip.toggle();
  });
  document.querySelector('.editor-view')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !tableStrip.expanded || event.defaultPrevented || hasModal()) return;
    tableStrip.setExpanded(false);
  });
  $('insertImageBtn').addEventListener('click', () => {
    if (canUseEditor() && !hasModal()) $('insertImageInput').click();
  });
  $('insertImageInput').addEventListener('change', () => {
    const input = $('insertImageInput');
    const files = [...input.files];
    input.value = '';
    if (!files.length) return;
    pasteImageFiles({ files, getData: () => '' }, 'drop', () => editor.trackSelection());
    editor.focus();
  });
  $('tableCloseBtn').addEventListener('click', () => $('tableDialog').close());
  $('tableForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('tableDialog').open) applyTableCommand($('tableCommand').value);
  });
  $('externalLinkBtn').addEventListener('mousedown', (event) => event.preventDefault());
  $('externalLinkBtn').addEventListener('click', showExternalLinkDialog);
  $('spellingBtn').hidden = !editor.hasSpellcheck();
  $('spellingBtn').addEventListener('mousedown', (event) => event.preventDefault());
  $('spellingBtn').addEventListener('click', () => {
    if (!canUseEditor() || hasModal()) return;
    if (!editor.openSpellingMenu()) showToast(t('spellingNoTarget'));
  });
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
    $('spellingBtn').hidden = !editor.hasSpellcheck();
    $('spellcheckStatus').textContent = persisted === false ? t('settingsModulesNotSaved') : '';
  });
  document.querySelectorAll('input[name="attachmentFolderMode"]').forEach((input) => {
    input.addEventListener('change', () => { if (input.checked) changeAttachmentSettings({ mode: input.value }); });
  });
  $('attachmentSubfolder').addEventListener('change', (event) => changeAttachmentSettings({ folder: event.target.value }));
  $('pasteNamePattern').addEventListener('change', (event) => {
    const result = pasteNameSettings.set(event.target.value);
    event.target.toggleAttribute('aria-invalid', Boolean(result.invalid));
    if (!result.invalid) event.target.value = pasteNameSettings.get();
    renderPasteNamePreview(result);
  });
  $('pasteNamePattern').addEventListener('input', () => renderPasteNamePreview());
  $('drawingExportFormat').addEventListener('change', (event) => drawingExportSettings.set(event.target.value));
  drawingButtons.forEach((button) => {
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => void createDrawingInNote(button.dataset.createDiagram));
  });
  $('languageSelect').addEventListener('change', (e) => {
    setLanguage(e.target.value);
    renderMarkdownNoteCount($('markdownNoteCount'), { ...state, notes: listedNotes() });
    settings?.refresh();
    fileStyleSettings?.render();
    searchController?.refreshStatus();
    tasksController?.refresh();
    updaterController?.refreshLanguage();
    setStatus(statusKey, statusClass);
    backlinks?.refreshLanguage();
    outgoingLinks?.refreshLanguage();
    unlinkedMentions?.refreshLanguage();
  detailPanel.refreshLanguage();
    switcher?.refresh();
    inlineDiagram.refreshLanguage();
    editor.redrawInlineDiagrams();
    renderNoteList();
    renderWordCount();
    renderTabs();
    renderNoteTitle();
    dashboard.refreshLocale();
    refreshHelpShortcuts($('help-panel'), getLanguage());
    indexStatus.refreshLocale();
    translateEmbedErrors($('preview'));
    translateEmbedErrors($('cmHost'));
    if (IS_TAURI) void syncMenu(getLanguage(), state.mode);
  });
  const filter = $('noteFilter');
  const updateSidebarFilter = () => {
    state.revealedFolder = '';
    state.revealedFile = '';
    state.filter = filter.value;
    renderNoteList();
  };
  filter.addEventListener('input', updateSidebarFilter);
  $('clearNoteFilter').addEventListener('click', () => {
    filter.value = '';
    filter.focus();
    updateSidebarFilter();
  });
  bindSidebarRail($('sidebarTabs'), applySidebarView);
  $('sidebarExpandAll').addEventListener('click', () => setSidebarTreeExpanded(true));
  $('sidebarCollapseAll').addEventListener('click', () => setSidebarTreeExpanded(false));
  $('sidebarExpandLevel1').addEventListener('click', () => setSidebarTreeExpanded(true, 1));
  $('sidebarExpandLevel2').addEventListener('click', () => setSidebarTreeExpanded(true, 2));
  $('bookmarkSort').addEventListener('click', (event) => {
    const button = event.target.closest('[data-sort]');
    if (!button) return;
    bookmarkSort = sidebarSortKey(button.dataset.sort);
    writeSidebarPref(localStorage, BOOKMARK_SORT_KEY, bookmarkSort);
    renderNoteList();
  });
  $('bookmarkSortDirection').addEventListener('click', () => {
    bookmarkReversed = !bookmarkReversed;
    writeSidebarPref(localStorage, BOOKMARK_REVERSE_KEY, String(bookmarkReversed));
    renderNoteList();
  });
  $('tagSort').addEventListener('click', (event) => {
    const button = event.target.closest('[data-sort]');
    if (!button) return;
    tagSort = sidebarSortKey(button.dataset.sort);
    writeSidebarPref(localStorage, TAG_SORT_KEY, tagSort);
    renderNoteList();
  });
  $('tagSortDirection').addEventListener('click', () => {
    tagReversed = !tagReversed;
    writeSidebarPref(localStorage, TAG_REVERSE_KEY, String(tagReversed));
    renderNoteList();
  });
  $('topNewExcalidrawBtn').addEventListener('click', () => showNewDiagramDialog('excalidraw'));
  $('topNewDrawioBtn').addEventListener('click', () => showNewDiagramDialog('drawio'));
  $('topImportDiagramBtn').addEventListener('click', importDiagramFile);
  $('topNewNoteBtn').addEventListener('click', showNewNoteDialog);
  $('diagramRefsClose').addEventListener('click', () => $('diagramRefsDialog').close());
  for (const tab of UTILITY_TABS) $(tab.buttonId).addEventListener('click', () => showUtilityTab(tab));
  for (const button of document.querySelectorAll('[data-open-utility]')) {
    const tab = UTILITY_TABS.find((item) => item.id === button.dataset.openUtility);
    if (tab) button.addEventListener('click', () => showUtilityTab(tab));
  }
  applySidebarView(state.view);
  $('newNoteCancel').addEventListener('click', () => $('newNoteDialog').close('cancel'));
  newNoteFolders = initFolderCombobox({
    input: $('newNoteFolderInput'), list: $('newNoteFolders'), status: $('newNoteFolderStatus'),
    createButton: $('newNoteCreateFolderBtn'), createFolder, onFolderCreated: addDestinationFolder,
    isCurrent: (context) => newNoteContext === context && $('newNoteDialog').open && sameDialogVault(context),
    onChange: syncNewNoteButtons, idPrefix: 'new-note-folder',
  });
  $('newNoteDialog').addEventListener('cancel', (event) => { if (newNoteFolders.busy) event.preventDefault(); });
  $('newNoteDialog').addEventListener('close', () => { newNoteFolders.reset(); });
  $('newFolderCancel').addEventListener('click', () => $('newFolderDialog').close('cancel'));
  $('newFolderDialog').addEventListener('cancel', (event) => { if (folderContext?.busy) event.preventDefault(); });
  $('newFolderForm').addEventListener('submit', submitNewFolder);
  $('newNoteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dialog = $('newNoteDialog');
    if (!dialog.open || $('newNoteCreate').disabled || !sameDialogVault(newNoteContext)) return;
    const title = $('newNoteTitleInput').value.trim();
    if (!title) return;
    const folder = newNoteFolders.selected();
    if (folder === null) return;
    dialog.close('create');
    const epoch = state.vaultEpoch;
    const rootPath = state.rootPath;
    const navigation = utilityTabs.generation;
    pendingCrud += 1;
    try {
      const created = await createNote(folder, title, rootPath);
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      await refreshList();
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      refreshDerivedViews();
      if (!isLocked() && navigation === utilityTabs.generation) await selectNote(created.relativePath);
    } catch (err) {
      showToast(String(err));
    } finally {
      pendingCrud -= 1;
    }
  });
  // Paramètres > Corbeille : ferme les paramètres puis demande la confirmation habituelle.
  $('deleteNoteBtn').addEventListener('click', deleteCurrentNote);
  const deleteDialog = $('deleteDialog');
  $('deleteForm').addEventListener('submit', async (e) => {
    const action = e.submitter?.value;
    if (action === 'cancel') return; // Let the native method="dialog" close the dialog.
    e.preventDefault();
    const target = deleteTarget;
    if (action !== 'delete' || !deleteDialog.open || !sameDialogVault(target)) return;
    deleteTarget = null;
    deleteDialog.close(action);
    if (target.diagram) return void deleteDiagramFile(target);
    const { path: rel, rootPath, epoch } = target;
    const current = state.current?.relativePath === rel ? state.current : null;
    const revision = editRevision;
    // Cancel only a selection of this note, and block new reads of it during deletion.
    if (pendingSelection?.relativePath === rel) selectToken += 1;
    pendingNoteDeletes.set(rel, target);
    pendingCrud += 1;
    try {
      await deleteNote(rel, rootPath);
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      // Le backend a déjà retiré la note du fichier de favoris.
      state.bookmarks = state.bookmarks.filter((p) => p.toLowerCase() !== rel.toLowerCase());
      // The list refresh may win the watcher race, so close the matching inactive tab here.
      const tabCount = state.tabs.length;
      state.tabs = state.tabs.filter((tab) => tab === state.activeTab || tab.kind !== 'note' || tab.path !== rel);
      if (state.tabs.length !== tabCount) renderTabs();
      if (current && current === state.current && !isLocked()) {
        if (editRevision !== revision && state.dirty) markCurrentMissing();
        else dropMissingCurrent();
      }
      state.recentOpened = state.recentOpened.filter((path) => path !== rel);
      await refreshList();
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      diagramSidebar.invalidate();
      refreshDerivedViews();
      showToast(t('deleted'));
    } catch (err) {
      showToast(String(err));
    } finally {
      if (pendingNoteDeletes.get(rel) === target) pendingNoteDeletes.delete(rel);
      pendingCrud -= 1;
    }
  });
  deleteDialog.addEventListener('close', () => { if (!deleteDialog.open) deleteTarget = null; });
  let outlineScrollFrame = 0;
  $('previewPane').addEventListener('scroll', () => {
    if (state.mode === 'view' && outlineShown() && !outlineScrollFrame) {
      outlineScrollFrame = requestAnimationFrame(() => { outlineScrollFrame = 0; outlineView.highlight(); });
    }
  }, { passive: true });
  $('previewPane').addEventListener('scroll', () => {
    if (state.mode !== 'split' || syncingScroll || utilityTabs.active) return;
    syncingScroll = true;
    const pane = $('previewPane');
    const max = pane.scrollHeight - pane.clientHeight;
    const ratio = max > 0 ? pane.scrollTop / max : 0;
    const scroller = $('cmHost').querySelector('.cm-scroller');
    if (scroller) scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight);
    requestAnimationFrame(() => { syncingScroll = false; });
  }, { passive: true });

  $('preview').addEventListener('click', (e) => {
    const image = e.target.closest('img[data-vault-asset]');
    if (image && !image.classList.contains('is-broken') && !e.target.closest('a')) {
      e.preventDefault();
      openVaultImage(image.dataset.vaultAsset);
      return;
    }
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
    if (!(e.ctrlKey || e.metaKey) || hasModal() || state.attachment || utilityTabs.active) return;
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
      else reportServerAccessRejection(e);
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
