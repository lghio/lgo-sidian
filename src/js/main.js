import { open } from '@tauri-apps/plugin-dialog';
import {
  IS_TAURI, getWebToken, setWebToken,
  createDefaultVault, createNote, deleteNote, getAppInfo,
  listNotes, loadPreferences, openServerVault, openVault, readNote,
  renderMarkdown, saveNote, savePreferences, searchNotes, reindexVault,
  listBookmarks, toggleBookmark, queryTasks,
} from './transport.js';
import {
  normalizeBookmarkList, isBookmarked, bookmarkedNotes,
} from './bookmarks.js';
import { applyTranslations, getLanguage, setLanguage, t } from './i18n.js';
import { normalizeMode, nextMode } from './modes.js';
import { createEditor } from './editor.js';
import { applyAppVersion, decodeWikiTarget, formatDate, formatDateTime, parseStoredStringArray, showToast } from './utils.js';
import { initSidebar, SIDEBAR_STORAGE_KEY } from './sidebar.js';
import { initSearch } from './search.js';
import { initTasks } from './tasks.js';
import { selectNoteSafely } from './noteSelection.js';
import { changeVaultSafely } from './vaultTransition.js';
import { createUpdaterController } from './updater.js';

const $ = (id) => document.getElementById(id);

const state = {
  notes: [],
  current: null, // { relativePath, content, modifiedAt }
  dirty: false,
  vaultTransition: false,
  vaultEpoch: 0,
  rootPath: '',
  mode: normalizeMode(localStorage.getItem('editorMode')),
  saveTimer: null,
  previewTimer: null,
  filter: '',
  view: ['files', 'recent', 'bookmarks'].includes(localStorage.getItem('sidebarView'))
    ? localStorage.getItem('sidebarView')
    : 'files',
  bookmarks: [],
};

const RECENT_LIMIT = 20;

let syncingScroll = false;
let searchController = null;
let tasksController = null;
let updaterController = null;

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
  getNotes: () => state.notes,
  onScroll: syncPreviewScroll,
  onChange: (content) => {
    if (!state.current) return;
    state.current.content = content;
    state.dirty = true;
    setStatus('unsaved', 'dirty');
    if (state.vaultTransition) return; // Jamais de timer d'écriture pendant un changement de racine.
    scheduleSave();
    schedulePreview();
  },
  onSave: () => saveCurrent(true),
});

function setStatus(key, cls = '') {
  const el = $('saveStatus');
  el.textContent = t(key);
  el.className = `save-status ${cls}`.trim();
}

function applyMode(mode) {
  state.mode = normalizeMode(mode);
  document.body.dataset.mode = state.mode;
  localStorage.setItem('editorMode', state.mode);
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === state.mode));
  });
  editor.setLivePreview(state.mode === 'live');
  editor.refresh();
  if (state.mode === 'split' || state.mode === 'view') schedulePreview();
}

// ---- Arborescence du vault (dossiers pliables + notes) ----

const TREE_OPEN_KEY = 'vaultTreeOpen';
const treeOpenFolders = new Set(parseStoredStringArray(localStorage.getItem(TREE_OPEN_KEY)));

function persistTreeState() {
  localStorage.setItem(TREE_OPEN_KEY, JSON.stringify([...treeOpenFolders]));
}

// Construit un arbre { name, path, folders[], notes[] } à partir des chemins relatifs.
function buildVaultTree(notes) {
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

function renderTreeFolder(folder, forceExpand) {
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
  for (const sub of folder.folders) group.appendChild(renderTreeFolder(sub, forceExpand));
  for (const note of folder.notes) group.appendChild(renderTreeItem(note));
  li.append(btn, group);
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
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'note-item';
  btn.title = note.relativePath;
  btn.setAttribute('aria-current', String(state.current?.relativePath === note.relativePath));
  btn.textContent = note.name;
  const sub = document.createElement('span');
  sub.className = 'note-sub';
  sub.textContent = subText;
  btn.appendChild(sub);
  btn.addEventListener('click', () => selectNote(note.relativePath));
  li.append(btn, renderBookmarkButton(note));
  return li;
}

function renderTreeItem(note) {
  return renderNoteItem(note, formatDate(note.modifiedAt));
}

async function toggleBookmarkNote(relativePath) {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  try {
    const next = await toggleBookmark(relativePath, rootPath);
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.bookmarks = normalizeBookmarkList(next);
    renderNoteList();
  } catch (error) {
    showToast(String(error));
  }
}

async function loadBookmarksForVault() {
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  try {
    const list = await listBookmarks(rootPath);
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
    state.bookmarks = normalizeBookmarkList(list);
    renderNoteList();
  } catch {
    // Favoris indisponibles : liste vide, non bloquant pour l'édition.
  }
}

function renderNoteList() {
  const q = state.filter.trim().toLowerCase();
  const filterActive = Boolean(q);
  const visible = state.notes.filter((n) => !filterActive || n.relativePath.toLowerCase().includes(q));
  if (state.view === 'recent') renderRecentList(visible);
  else if (state.view === 'bookmarks') renderBookmarkList(visible);
  else renderTreeList(visible, filterActive);
  $('deleteNoteBtn').disabled = state.vaultTransition || !state.current;
  $('newNoteBtn').disabled = state.vaultTransition || (!state.notes.length && !$('vaultName').textContent);
}

// Vue arborescente : dossiers pliables + notes.
function renderTreeList(visible, filterActive) {
  const list = $('noteList');
  list.innerHTML = '';

  // Déplier les dossiers contenant la note courante pour qu'elle reste visible.
  if (state.current) {
    const revealed = ancestorsOf(state.current.relativePath);
    if (revealed.some((f) => !treeOpenFolders.has(f))) {
      revealed.forEach((f) => treeOpenFolders.add(f));
      persistTreeState();
    }
  }

  const tree = buildVaultTree(visible);
  for (const folder of tree.folders) list.appendChild(renderTreeFolder(folder, filterActive));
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
  state.view = ['files', 'recent', 'bookmarks'].includes(view) ? view : 'files';
  localStorage.setItem('sidebarView', state.view);
  $('viewFilesBtn').setAttribute('aria-pressed', String(state.view === 'files'));
  $('viewRecentBtn').setAttribute('aria-pressed', String(state.view === 'recent'));
  $('viewBookmarksBtn').setAttribute('aria-pressed', String(state.view === 'bookmarks'));
  renderNoteList();
}

function showWelcome(show) {
  $('welcome').hidden = !show;
  $('editorView').hidden = show;
}

function setVaultTransition(active) {
  state.vaultTransition = active;
  if (active) {
    state.vaultEpoch += 1;
    selectToken += 1; // Invalide toute lecture/save de l'ancien vault.
  }
  editor.setReadOnly(active);
  document.querySelectorAll('.format-bar button').forEach((button) => { button.disabled = active; });
  for (const id of ['openVaultBtn', 'welcomeOpenBtn', 'welcomeDefaultBtn', 'newNoteBtn', 'deleteNoteBtn', 'tokenInput', 'checkUpdatesBtn']) {
    $(id).disabled = active;
  }
  if (!active) {
    renderNoteList();
    if (state.dirty) scheduleSave();
  }
}

function setVault(info) {
  state.vaultEpoch += 1;
  selectToken += 1;
  state.rootPath = info.rootPath;
  state.notes = info.notes;
  state.bookmarks = [];
  state.current = null;
  state.dirty = false;
  localStorage.setItem('vaultPath', info.rootPath);
  $('vaultName').textContent = info.rootPath;
  editor.setValue('');
  $('preview').innerHTML = '';
  $('noteTitle').textContent = '';
  setStatus('noNote');
  showWelcome(false);
  renderNoteList();
  void loadBookmarksForVault();
}

function schedulePreview() {
  clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(async () => {
    if (!state.current || state.mode === 'edit' || state.mode === 'live') return;
    try {
      $('preview').innerHTML = await renderMarkdown(state.current.content);
    } catch (e) {
      showToast(String(e));
      return;
    }
    // Hydrate les blocs `tasks` après le rendu comrak (pre > code.language-tasks).
    tasksController?.hydrate($('preview'));
  }, 120);
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => saveCurrent(false), 800);
}

async function saveCurrent(manual, allowTransition = false) {
  clearTimeout(state.saveTimer);
  if (state.vaultTransition && !allowTransition) return false;
  if (!state.current || !state.dirty) return !state.dirty;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const target = { ...state.current };
  setStatus('saving');
  try {
    const saved = await saveNote(target.relativePath, target.content, target.modifiedAt, rootPath);
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return false;
    if (state.current?.relativePath === saved.relativePath) {
      state.current.modifiedAt = saved.modifiedAt;
      if (state.current.content === saved.content) state.dirty = false;
    }
    // Mise à jour locale des métadonnées : le re-listing complet du vault
    // (GET /api/notes, ~1,7 s pour 1184 fichiers) est trop coûteux à chaque sauvegarde.
    const meta = state.notes.find((n) => n.relativePath === saved.relativePath);
    if (meta) meta.modifiedAt = saved.modifiedAt;
    // Le cache des tâches a changé côté backend : rafraîchit les blocs tasks.
    tasksController?.refresh();
    setStatus(state.dirty ? 'unsaved' : 'saved', state.dirty ? 'dirty' : '');
    // La vue arborescente ne dépend pas de la date : seul « Récents » réordonne.
    if (state.view === 'recent') renderNoteList();
    return !state.dirty;
  } catch (e) {
    if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return false;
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

async function refreshList() {
  if (!$('vaultName').textContent) return;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  const notes = await listNotes(rootPath);
  if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
  state.notes = notes;
  renderNoteList();
}

// Jeton de sélection : si l'utilisateur clique sur plusieurs notes pendant un
// chargement, seul le dernier clic s'applique — jamais deux setValue concurrents
// (cause du « TypeError: l.pop » dans le parseur CodeMirror).
let selectToken = 0;

async function selectNote(relativePath) {
  if (state.vaultTransition) return;
  const token = ++selectToken;
  const epoch = state.vaultEpoch;
  const rootPath = state.rootPath;
  await selectNoteSafely({
    relativePath,
    isSelectionCurrent: () => token === selectToken && epoch === state.vaultEpoch && rootPath === state.rootPath,
    isDirty: () => state.dirty,
    saveCurrent: () => saveCurrent(false),
    readNote: (path) => readNote(path, rootPath),
    onSaveError: () => showToast(t('noteSaveRequired')),
    onReadError: (error) => showToast(String(error)),
    onSelected: (note) => {
      state.current = note;
      state.dirty = false;
      editor.setValue(note.content);
      $('noteTitle').textContent = note.relativePath;
      setStatus('saved');
      showWelcome(false);
      renderNoteList();
      schedulePreview();
      editor.focus();
    },
  });
}

function vaultTransitionOptions(openSelectedVault, previousRoot) {
  return {
    isTransitioning: () => state.vaultTransition,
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
  try {
    const previousRoot = state.rootPath;
    let openSelectedVault;
    if (IS_TAURI) {
      const path = await open({ directory: true, multiple: false, title: t('openVault') });
      if (!path) return;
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

// Clic sur un résultat d'un bloc tasks : ouvre la note à la ligne source.
async function openNoteAtLine(relativePath, line) {
  try {
    await selectNote(relativePath);
    editor.moveToLine(Math.max(0, (Number(line) || 1) - 1));
  } catch (error) {
    showToast(String(error?.message || error));
  }
}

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
  searchController = initSearch({
    searchNotes: searchCurrentVault,
    reindexVault: reindexCurrentVault,
    onOpen: selectNote,
  });
  tasksController = initTasks({
    queryTasks: queryTasksForVault,
    onOpenNote: openNoteAtLine,
  });
  if (IS_TAURI) {
    updaterController = createUpdaterController({
      isTauri: IS_TAURI,
      isDirty: () => state.dirty,
      saveCurrent: () => saveCurrent(true),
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

      // L'ancienne identité doit rester active jusqu'à la fin de la sauvegarde.
      input.disabled = true;
      let saved = false;
      try {
        saved = await saveCurrent(true);
      } catch {
        // Une sauvegarde interrompue interdit tout changement d'identité.
      }
      if (!saved || state.dirty) {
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
      if (state.vaultTransition || !state.current) return;
      editor.applyFormat(btn.dataset.format);
      editor.focus();
    });
  });
  $('languageSelect').addEventListener('change', (e) => {
    setLanguage(e.target.value);
    searchController?.refreshStatus();
    tasksController?.refresh();
    updaterController?.refreshLanguage();
    setStatus(state.dirty ? 'unsaved' : 'saved', state.dirty ? 'dirty' : '');
  });
  $('noteFilter').addEventListener('input', (e) => {
    state.filter = e.target.value;
    renderNoteList();
  });
  $('viewFilesBtn').addEventListener('click', () => applySidebarView('files'));
  $('viewRecentBtn').addEventListener('click', () => applySidebarView('recent'));
  $('viewBookmarksBtn').addEventListener('click', () => applySidebarView('bookmarks'));
  applySidebarView(state.view);
  $('newNoteBtn').addEventListener('click', () => {
    if (state.vaultTransition) return;
    const dialog = $('newNoteDialog');
    dialog.returnValue = '';
    $('newNoteTitleInput').value = '';
    dialog.showModal();
    $('newNoteTitleInput').focus();
  });
  $('newNoteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dialog = $('newNoteDialog');
    const action = e.submitter?.value || dialog.returnValue;
    if (action !== 'create') return;
    dialog.close(action);
    const title = $('newNoteTitleInput').value.trim();
    if (!title || state.vaultTransition) return;
    const epoch = state.vaultEpoch;
    const rootPath = state.rootPath;
    try {
      const created = await createNote(null, title, rootPath);
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      await refreshList();
      await selectNote(created.relativePath);
    } catch (err) {
      showToast(String(err));
    }
  });
  $('deleteNoteBtn').addEventListener('click', () => {
    if (state.vaultTransition || !state.current) return;
    const dialog = $('deleteDialog');
    dialog.returnValue = '';
    $('deleteNoteName').textContent = state.current.relativePath;
    dialog.showModal();
  });
  $('deleteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dialog = $('deleteDialog');
    const action = e.submitter?.value || dialog.returnValue;
    if (action !== 'delete' || !state.current || state.vaultTransition) return;
    dialog.close(action);
    const rel = state.current.relativePath;
    const epoch = state.vaultEpoch;
    const rootPath = state.rootPath;
    try {
      await deleteNote(rel, rootPath);
      if (epoch !== state.vaultEpoch || rootPath !== state.rootPath) return;
      // Le backend a déjà retiré la note du fichier de favoris.
      state.bookmarks = state.bookmarks.filter((p) => p.toLowerCase() !== rel.toLowerCase());
      state.current = null;
      state.dirty = false;
      editor.setValue('');
      $('preview').innerHTML = '';
      $('noteTitle').textContent = '';
      setStatus('noNote');
      await refreshList();
      tasksController?.refresh();
      showToast(t('deleted'));
    } catch (err) {
      showToast(String(err));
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
    const link = e.target.closest('a[href^="vault-note:"]');
    if (!link) {
      if (state.mode === 'split' && !window.getSelection()?.toString()) {
        const el = e.target.closest('h1,h2,h3,h4,h5,h6,li,p,td,th,pre,blockquote');
        if (el) jumpPreviewToSource(el);
      }
      return;
    }
    e.preventDefault();
    const target = decodeWikiTarget(link.getAttribute('href'));
    if (!target) return;
    const base = target.split('/').pop().toLowerCase();
    const found = state.notes.find((n) =>
      n.relativePath.toLowerCase() === target.toLowerCase() ||
      n.relativePath.toLowerCase().endsWith(`/${base}`) ||
      n.name.toLowerCase() === base
    );
    if (found) selectNote(found.relativePath);
    else showToast(t('noteNotFound'));
  });

  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === '1') applyMode('edit');
    else if (e.key === '2') applyMode('live');
    else if (e.key === '3') applyMode('split');
    else if (e.key === '4') applyMode('view');
    else if (e.key.toLowerCase() === 'e') applyMode(nextMode(state.mode));
  });

  const savedPath = localStorage.getItem('vaultPath');
  if (IS_TAURI && savedPath) {
    try { setVault(await openVault(savedPath)); }
    catch { localStorage.removeItem('vaultPath'); showWelcome(true); }
  } else if (!IS_TAURI) {
    try { setVault(await openServerVault()); }
    catch (e) { showWelcome(true); if (e.status === 401) showToast(t('tokenRequired')); }
  } else {
    showWelcome(true);
  }

  // Échec réseau non bloquant : le contrôleur capture et journalise l'erreur.
  if (updaterController) void updaterController.checkForUpdates({ startup: true });
}

init();
