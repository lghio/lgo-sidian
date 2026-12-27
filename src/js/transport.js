import { invoke } from '@tauri-apps/api/core';

export const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let webToken = localStorage.getItem('serverToken') || '';

export function getWebToken() {
  return webToken;
}

export function setWebToken(value) {
  webToken = (value || '').trim();
  if (webToken) localStorage.setItem('serverToken', webToken);
  else localStorage.removeItem('serverToken');
}

function encodeRelativePath(relativePath) {
  return relativePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
}

export async function request(method, path, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (webToken) headers.Authorization = `Bearer ${webToken}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    // Champs optionnels renvoyés par les API de requête (invalid_task_query…).
    if (data.code) err.code = data.code;
    if (typeof data.line === 'number') err.line = data.line;
    throw err;
  }
  return data;
}

export async function getAppInfo() {
  return IS_TAURI ? invoke('get_app_info') : request('GET', '/api/info');
}

export async function createDefaultVault() {
  if (!IS_TAURI) return openServerVault();
  return invoke('create_default_vault');
}

export async function openServerVault() {
  const info = await request('GET', '/api/notes');
  return info;
}

export async function openVault(path) {
  if (!IS_TAURI) return openServerVault();
  return invoke('open_vault', { path });
}

export async function listNotes(expectedRoot) {
  if (!IS_TAURI) return (await request('GET', '/api/notes')).notes;
  return invoke('list_notes_cmd', { expectedRoot });
}

export async function readNote(relativePath, expectedRoot) {
  if (!IS_TAURI) return request('GET', `/api/notes/${encodeRelativePath(relativePath)}`);
  return invoke('read_note_cmd', { relativePath, expectedRoot });
}

export async function createNote(folder, title, expectedRoot) {
  if (!IS_TAURI) return request('POST', '/api/notes', { folder, title });
  return invoke('create_note_cmd', { folder, title, expectedRoot });
}

export async function saveNote(relativePath, content, expectedModifiedAt, expectedRoot) {
  if (!IS_TAURI) {
    return request('PUT', `/api/notes/${encodeRelativePath(relativePath)}`, {
      content,
      expectedModifiedAt,
    });
  }
  return invoke('save_note_cmd', { relativePath, content, expectedModifiedAt, expectedRoot });
}

export async function deleteNote(relativePath, expectedRoot) {
  if (!IS_TAURI) return request('DELETE', `/api/notes/${encodeRelativePath(relativePath)}`);
  return invoke('delete_note_cmd', { relativePath, expectedRoot });
}

export async function renderMarkdown(content) {
  if (!IS_TAURI) return (await request('POST', '/api/render', { content })).html;
  return invoke('render_markdown_cmd', { content });
}

export async function loadPreferences() {
  return IS_TAURI ? invoke('load_preferences_cmd') : request('GET', '/api/preferences');
}

export async function savePreferences(sidebarWidth) {
  if (!IS_TAURI) return request('PUT', '/api/preferences', { sidebarWidth });
  return invoke('save_preferences_cmd', { preferences: { sidebarWidth } });
}

export async function searchNotes(query, limit = 50, expectedRoot) {
  return IS_TAURI
    ? invoke('search_notes_cmd', { query, limit, expectedRoot })
    : request('POST', '/api/search', { query, limit });
}

// Requête de tâches compatible Obsidian Tasks (voir PLAN/tasks.md).
export async function queryTasks(query, expectedRoot) {
  return IS_TAURI
    ? invoke('query_tasks_cmd', { query, expectedRoot })
    : request('POST', '/api/tasks/query', { query });
}

export async function listBookmarks(expectedRoot) {
  const data = IS_TAURI
    ? await invoke('list_bookmarks_cmd', { expectedRoot })
    : await request('GET', '/api/bookmarks');
  return data?.bookmarks ?? [];
}

export async function toggleBookmark(relativePath, expectedRoot) {
  const data = IS_TAURI
    ? await invoke('toggle_bookmark_cmd', { relativePath, expectedRoot })
    : await request('POST', '/api/bookmarks/toggle', { relativePath });
  return data?.bookmarks ?? [];
}

export async function reindexVault(expectedRoot) {
  return IS_TAURI
    ? invoke('reindex_vault_cmd', { expectedRoot })
    : request('POST', '/api/reindex', {});
}
