import { open } from '@tauri-apps/plugin-dialog';
import {
  IS_TAURI, getWebToken, setWebToken,
  createDefaultVault, createNote, deleteNote, getAppInfo,
  listNotes, openServerVault, openVault, readNote,
  renderMarkdown, saveNote,
} from './transport.js';
import { applyTranslations, getLanguage, setLanguage, t } from './i18n.js';
import { normalizeMode, nextMode } from './modes.js';
import { createEditor } from './editor.js';
import { decodeWikiTarget, formatDate, showToast } from './utils.js';

const $ = (id) => document.getElementById(id);

const state = {
  notes: [],
  current: null, // { relativePath, content, modifiedAt }
  dirty: false,
  mode: normalizeMode(localStorage.getItem('editorMode')),
  saveTimer: null,
  previewTimer: null,
  filter: '',
};

let syncingScroll = false;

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

function renderNoteList() {
  const list = $('noteList');
  list.innerHTML = '';
  const q = state.filter.trim().toLowerCase();
  const visible = state.notes.filter((n) => !q || n.relativePath.toLowerCase().includes(q));
  for (const note of visible) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'note-item';
    btn.setAttribute('aria-current', String(state.current?.relativePath === note.relativePath));
    btn.textContent = note.name;
    const sub = document.createElement('span');
    sub.className = 'note-sub';
    sub.textContent = note.relativePath.includes('/')
      ? `${note.relativePath.split('/').slice(0, -1).join('/')} · ${formatDate(note.modifiedAt)}`
      : formatDate(note.modifiedAt);
    btn.appendChild(sub);
    btn.addEventListener('click', () => selectNote(note.relativePath));
    li.appendChild(btn);
    list.appendChild(li);
  }
  $('deleteNoteBtn').disabled = !state.current;
  $('newNoteBtn').disabled = !state.notes.length && !$('vaultName').textContent;
}

function showWelcome(show) {
  $('welcome').hidden = !show;
  $('editorView').hidden = show;
}

function setVault(info) {
  state.notes = info.notes;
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
}

function schedulePreview() {
  clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(async () => {
    if (!state.current || state.mode === 'edit' || state.mode === 'live') return;
    try {
      $('preview').innerHTML = await renderMarkdown(state.current.content);
    } catch (e) {
      showToast(String(e));
    }
  }, 120);
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => saveCurrent(false), 800);
}

async function saveCurrent(manual) {
  clearTimeout(state.saveTimer);
  if (!state.current || !state.dirty) return;
  const target = { ...state.current };
  setStatus('saving');
  try {
    const saved = await saveNote(target.relativePath, target.content, target.modifiedAt);
    if (state.current?.relativePath === saved.relativePath) {
      state.current.modifiedAt = saved.modifiedAt;
      if (state.current.content === saved.content) state.dirty = false;
    }
    setStatus(state.dirty ? 'unsaved' : 'saved', state.dirty ? 'dirty' : '');
    await refreshList();
  } catch (e) {
    const msg = String(e);
    setStatus('conflict', 'error');
    showToast(msg.startsWith('CONFLICT:') ? t('conflict') : msg);
    if (!manual) clearTimeout(state.saveTimer);
  }
}

async function refreshList() {
  if (!$('vaultName').textContent) return;
  state.notes = await listNotes();
  renderNoteList();
}

async function selectNote(relativePath) {
  await saveCurrent(false);
  try {
    const note = await readNote(relativePath);
    state.current = note;
    state.dirty = false;
    editor.setValue(note.content);
    $('noteTitle').textContent = note.relativePath;
    setStatus('saved');
    showWelcome(false);
    renderNoteList();
    schedulePreview();
    editor.focus();
  } catch (e) {
    showToast(String(e));
  }
}

async function openVaultDialog() {
  try {
    if (IS_TAURI) {
      const path = await open({ directory: true, multiple: false, title: t('openVault') });
      if (!path) return;
      setVault(await openVault(path));
    } else {
      setVault(await openServerVault());
    }
  } catch (e) {
    showToast(String(e.message || e));
  }
}

async function init() {
  setLanguage(localStorage.getItem('uiLanguage') || 'fr');
  $('languageSelect').value = getLanguage();
  applyMode(state.mode);
  renderNoteList();

  if (!IS_TAURI) {
    $('openVaultBtn').hidden = true;
    $('welcomeDefaultBtn').hidden = true;
    $('welcomeOpenBtn').textContent = t('connectServer');
    $('tokenField').hidden = false;
    $('tokenInput').value = getWebToken();
    $('tokenInput').addEventListener('change', (e) => setWebToken(e.target.value));
  }

  $('openVaultBtn').addEventListener('click', openVaultDialog);
  $('welcomeOpenBtn').addEventListener('click', openVaultDialog);
  $('welcomeDefaultBtn').addEventListener('click', async () => {
    try { setVault(await createDefaultVault()); } catch (e) { showToast(String(e.message || e)); }
  });
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyMode(btn.dataset.mode));
  });
  document.querySelectorAll('.format-bar button[data-format]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (!state.current) return;
      editor.applyFormat(btn.dataset.format);
      editor.focus();
    });
  });
  $('languageSelect').addEventListener('change', (e) => {
    setLanguage(e.target.value);
    setStatus(state.dirty ? 'unsaved' : 'saved', state.dirty ? 'dirty' : '');
  });
  $('noteFilter').addEventListener('input', (e) => {
    state.filter = e.target.value;
    renderNoteList();
  });
  $('newNoteBtn').addEventListener('click', () => {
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
    if (!title) return;
    try {
      const created = await createNote(null, title);
      await refreshList();
      await selectNote(created.relativePath);
    } catch (err) {
      showToast(String(err));
    }
  });
  $('deleteNoteBtn').addEventListener('click', () => {
    if (!state.current) return;
    const dialog = $('deleteDialog');
    dialog.returnValue = '';
    $('deleteNoteName').textContent = state.current.relativePath;
    dialog.showModal();
  });
  $('deleteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dialog = $('deleteDialog');
    const action = e.submitter?.value || dialog.returnValue;
    if (action !== 'delete' || !state.current) return;
    dialog.close(action);
    const rel = state.current.relativePath;
    try {
      await deleteNote(rel);
      state.current = null;
      state.dirty = false;
      editor.setValue('');
      $('preview').innerHTML = '';
      $('noteTitle').textContent = '';
      setStatus('noNote');
      await refreshList();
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
}

init();
