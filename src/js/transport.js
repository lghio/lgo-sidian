import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { attachmentMime } from './attachments.js';

export const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let webToken = IS_TAURI ? '' : localStorage.getItem('serverToken') || '';

export function getWebToken() {
  return webToken;
}

export function setWebToken(value) {
  const next = (value || '').trim();
  if (next) localStorage.setItem('serverToken', next);
  else localStorage.removeItem('serverToken');
  webToken = next;
}

function encodeRelativePath(relativePath) {
  return relativePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
}

function authHeaders(accept) {
  const headers = { Accept: accept };
  if (webToken) headers.Authorization = `Bearer ${webToken}`;
  return headers;
}

function responseError(res, data) {
  const err = new Error(data.error || `HTTP ${res.status}`);
  err.status = res.status;
  if (data.code) err.code = data.code;
  if (typeof data.line === 'number') err.line = data.line;
  return err;
}

export async function request(method, path, body, { signal, cache } = {}) {
  const headers = authHeaders('application/json');
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
    cache,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw responseError(res, data);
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
  if (!IS_TAURI) {
    const info = await request('GET', '/api/notes', undefined, { cache: 'no-store' });
    if (expectedRoot && info.rootPath !== expectedRoot) throw new Error('VAULT_CHANGED');
    return info.notes;
  }
  return invoke('list_notes_cmd', { expectedRoot });
}

export async function readNote(relativePath, expectedRoot) {
  if (!IS_TAURI) return request('GET', `/api/notes/${encodeRelativePath(relativePath)}`, undefined, { cache: 'no-store' });
  return invoke('read_note_cmd', { relativePath, expectedRoot });
}

export function listAttachments(expectedRoot) {
  return IS_TAURI ? invoke('list_attachments_cmd', { expectedRoot })
    : request('GET', '/api/attachments', undefined, { cache: 'no-store' });
}

/** Images directement contenues dans `folder` (`""` = racine) pour les blocs `img-gallery`. */
export function listGalleryImages(folder, expectedRoot) {
  if (IS_TAURI) return invoke('list_gallery_images_cmd', { folder, expectedRoot });
  const query = new URLSearchParams({ folder });
  if (expectedRoot) query.set('expectedRoot', expectedRoot);
  return request('GET', `/api/gallery?${query}`, undefined, { cache: 'no-store' });
}

export async function readAttachment(relativePath, expectedRoot, signal) {
  const type = attachmentMime(relativePath);
  if (!type) throw new Error('invalid_attachment');
  if (IS_TAURI) {
    const data = await invoke('read_attachment_cmd', { relativePath, expectedRoot });
    if (data instanceof ArrayBuffer) return { type, bytes: data };
    // Tauri serializes its raw response as a byte array on the postMessage fallback.
    if (Array.isArray(data)) return { type, bytes: Uint8Array.from(data).buffer };
    throw new Error('invalid_attachment_response');
  }
  const res = await fetch(`/api/attachments/${encodeRelativePath(relativePath)}`, {
    headers: authHeaders(type), cache: 'no-store', signal,
  });
  if (!res.ok) throw responseError(res, await res.json().catch(() => ({})));
  if (res.headers.get('Content-Type') !== type) throw new Error('invalid_attachment_response');
  return { type, bytes: await res.arrayBuffer() };
}

/**
 * Enregistre une image collée/déposée (`bytes` : Uint8Array) dans `folder` sans jamais
 * écraser un fichier ; renvoie `{ relativePath, name }` (nom final unique).
 */
export async function saveAttachment(folder, name, bytes, expectedRoot) {
  if (IS_TAURI) {
    return invoke('save_attachment_cmd', bytes, {
      headers: {
        'x-lgo-folder': encodeURIComponent(folder),
        'x-lgo-name': encodeURIComponent(name),
        'x-lgo-expected-root': encodeURIComponent(expectedRoot ?? ''),
      },
    });
  }
  const query = new URLSearchParams({ expectedRoot: expectedRoot ?? '', folder, name });
  const headers = authHeaders('application/json');
  headers['Content-Type'] = 'application/octet-stream';
  const res = await fetch(`/api/attachments?${query}`, { method: 'POST', headers, body: bytes, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw responseError(res, data);
  return data;
}

/** Écrit l'export automatique `Nom.excalidraw.png|svg` à côté de `Nom.excalidraw.md` (remplace l'ancien). */
export async function exportDrawing(notePath, format, bytes, expectedRoot) {
  if (IS_TAURI) {
    return invoke('export_drawing_cmd', bytes, {
      headers: {
        'x-lgo-note': encodeURIComponent(notePath),
        'x-lgo-format': encodeURIComponent(format),
        'x-lgo-expected-root': encodeURIComponent(expectedRoot ?? ''),
      },
    });
  }
  const query = new URLSearchParams({ expectedRoot: expectedRoot ?? '', notePath, format });
  const headers = authHeaders('application/json');
  headers['Content-Type'] = 'application/octet-stream';
  const res = await fetch(`/api/drawings/export?${query}`, { method: 'PUT', headers, body: bytes, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw responseError(res, data);
  return data.relativePath;
}

export async function createNote(folder, title, expectedRoot) {
  if (!IS_TAURI) return request('POST', '/api/notes', { folder, title });
  return invoke('create_note_cmd', { folder, title, expectedRoot });
}

export async function saveNote(relativePath, content, expectedModifiedAt, expectedRoot, expectedRevision) {
  if (!IS_TAURI) {
    return request('PUT', `/api/notes/${encodeRelativePath(relativePath)}`, {
      content,
      expectedModifiedAt,
      expectedRevision,
      expectedRoot,
    });
  }
  return invoke('save_note_cmd', { relativePath, content, expectedModifiedAt, expectedRoot, expectedRevision });
}

export function listFolders(expectedRoot) {
  return IS_TAURI ? invoke('list_folders_cmd', { expectedRoot })
    : request('GET', `/api/vault/folders?${new URLSearchParams({ expectedRoot })}`, undefined, { cache: 'no-store' });
}

export function createFolder(parent, name, expectedRoot) {
  if (IS_TAURI) return invoke('create_folder_cmd', { parent, name, expectedRoot });
  const query = new URLSearchParams({ expectedRoot: expectedRoot ?? '' });
  return request('POST', `/api/vault/folders?${query}`, { parent, name }, { cache: 'no-store' });
}

export function listDashboard(expectedRoot) {
  return IS_TAURI ? invoke('list_dashboard_cmd', { expectedRoot })
    : request('GET', `/api/dashboard?${new URLSearchParams({ expectedRoot })}`, undefined, { cache: 'no-store' });
}

export function moveNote(move, expectedRoot) {
  return IS_TAURI ? invoke('move_note_cmd', { request: move, expectedRoot })
    : request('POST', `/api/vault/move-note?${new URLSearchParams({ expectedRoot })}`, move);
}

export function moveImage(move, expectedRoot) {
  return IS_TAURI ? invoke('move_image_cmd', { request: move, expectedRoot })
    : request('POST', `/api/vault/move-image?${new URLSearchParams({ expectedRoot })}`, move);
}

export function renameFolder(rename, expectedRoot) {
  return IS_TAURI ? invoke('rename_folder_cmd', { request: rename, expectedRoot })
    : request('POST', `/api/vault/rename-folder?${new URLSearchParams({ expectedRoot })}`, rename);
}

export function renameAttachment(rename, expectedRoot) {
  return IS_TAURI ? invoke('rename_attachment_cmd', { request: rename, expectedRoot })
    : request('POST', `/api/vault/rename-attachment?${new URLSearchParams({ expectedRoot })}`, rename);
}

// Rewrites links after a move/rename; called in the background once the move succeeded.
export function updateLinks(update, expectedRoot) {
  return IS_TAURI ? invoke('update_links_cmd', { request: update, expectedRoot })
    : request('POST', `/api/links/update?${new URLSearchParams({ expectedRoot })}`, update);
}

// Desktop only: the web/Docker build has no access to the host file manager.
export function revealNote(relativePath, expectedRoot) {
  return invoke('reveal_note_cmd', { relativePath, expectedRoot });
}

export async function deleteNote(relativePath, expectedRoot) {
  if (!IS_TAURI) return request('DELETE', `/api/notes/${encodeRelativePath(relativePath)}`);
  return invoke('delete_note_cmd', { relativePath, expectedRoot });
}

export function listDiagrams(expectedRoot) {
  return IS_TAURI ? invoke('list_diagrams_cmd', { expectedRoot })
    : request('GET', '/api/diagrams', undefined, { cache: 'no-store' });
}

/** Recycle Bin only; `.excalidraw`, `.drawio`, `.drawio.svg`, `.drawio.png`. */
export function deleteDiagram(relativePath, expectedRoot) {
  if (IS_TAURI) return invoke('delete_diagram_cmd', { relativePath, expectedRoot });
  const query = `?expectedRoot=${encodeURIComponent(expectedRoot || '')}`;
  return request('DELETE', `/api/diagrams/${encodeRelativePath(relativePath)}${query}`);
}

/** Desktop only: the web build has no access to the server's file manager. */
export function revealDiagram(relativePath, expectedRoot) {
  return invoke('reveal_diagram_cmd', { relativePath, expectedRoot });
}

export function readDiagram(relativePath, expectedRoot) {
  return IS_TAURI ? invoke('read_diagram_cmd', { relativePath, expectedRoot })
    : request('GET', `/api/diagrams/${encodeRelativePath(relativePath)}`, undefined, { cache: 'no-store' });
}

export function createDiagram(relativePath, content, expectedRoot) {
  return IS_TAURI ? invoke('create_diagram_cmd', { relativePath, content, expectedRoot })
    : request('POST', '/api/diagrams', { relativePath, content });
}

export function saveDiagram(relativePath, content, expectedRevision, expectedRoot) {
  return IS_TAURI ? invoke('save_diagram_cmd', { relativePath, content, expectedRevision, expectedRoot })
    : request('PUT', `/api/diagrams/${encodeRelativePath(relativePath)}`, { content, expectedRevision });
}

export async function renderMarkdown(content, sourcePath, expectedRoot) {
  if (!IS_TAURI) return (await request('POST', '/api/render', { content, sourcePath })).html;
  return invoke('render_markdown_cmd', { content, sourcePath, expectedRoot });
}

export async function getBacklinks(target, expectedRoot) {
  return IS_TAURI
    ? invoke('get_backlinks_cmd', { target, expectedRoot })
    : request('GET', `/api/links/backlinks?${new URLSearchParams({ target })}`, undefined, { cache: 'no-store' });
}

export async function getOutgoingLinks(source, expectedRoot) {
  return IS_TAURI
    ? invoke('get_outgoing_links_cmd', { source, expectedRoot })
    : request('GET', `/api/links/outgoing?${new URLSearchParams({ source })}`, undefined, { cache: 'no-store' });
}

export async function getUnlinkedMentions(target, expectedRoot) {
  return IS_TAURI
    ? invoke('get_unlinked_mentions_cmd', { target, expectedRoot })
    : request('GET', `/api/links/mentions?${new URLSearchParams({ target })}`, undefined, { cache: 'no-store' });
}

/** `request` = {source, target, line, column, text, expectedRevision} ; renvoie la note écrite. */
export async function linkMention(request_, expectedRoot) {
  return IS_TAURI
    ? invoke('link_mention_cmd', { request: request_, expectedRoot })
    : request('POST', '/api/links/mentions/link', { ...request_, expectedRoot });
}

async function listenScoped(name, receive, signal) {
  if (signal.aborted) return;
  const unlisten = await listen(name, ({ payload }) => {
    if (!signal.aborted) receive(payload);
  });
  const stop = () => {
    void unlisten().catch(() => console.warn('Could not remove desktop event listener.'));
  };
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
}

export function subscribeMenuActions(receive, signal) {
  if (IS_TAURI) return listenScoped('menu://action', receive, signal);
}

export function setMenuState(language, mode) {
  if (IS_TAURI) return invoke('set_menu_state_cmd', { language, mode });
}

export function quitApp() {
  if (IS_TAURI) return invoke('quit_app_cmd');
}

// One request at a time. Back off on errors (including auth) without blocking editing.
export function subscribeVaultEvents(receive, signal, { interval = 1000, onError } = {}) {
  if (IS_TAURI) {
    return listenScoped('vault://event', (event) => receive({ events: [event] }), signal)
      .then(() => { if (!signal.aborted) receive({ resync: true }); });
  }
  let cursor;
  let disconnected = false;
  let delay = interval;
  let timer;
  let requestController;
  const identity = getWebToken();
  const isCurrent = () => !signal.aborted && identity === getWebToken();
  if (!isCurrent()) return;
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    requestController?.abort();
  }, { once: true });

  async function poll() {
    if (!isCurrent()) return;
    const query = cursor === undefined ? '' : `?since=${cursor}`;
    requestController = new AbortController();
    const timeout = setTimeout(() => requestController.abort(), Math.max(5000, interval * 5));
    try {
      const data = await request('GET', `/api/vault/events${query}`, undefined, {
        signal: requestController.signal,
        cache: 'no-store',
      });
      if (!isCurrent()) return;
      // request() can consume a JSON-body abort as a parse failure. Treat
      // the request deadline as a retryable failure, not a subscription stop.
      requestController.signal.throwIfAborted();
      if (!Number.isSafeInteger(data?.cursor) || data.cursor < 0 || !Array.isArray(data.events)) {
        throw new Error('Invalid vault event batch');
      }
      // Bridge the initial listing gap and verify disk state after a connection loss.
      receive({ events: data.events, resync: disconnected || cursor === undefined || Boolean(data.resync) || data.cursor < cursor });
      cursor = data.cursor;
      disconnected = false;
      delay = interval;
    } catch (error) {
      if (!isCurrent()) return;
      if (!disconnected) console.warn('Vault event polling failed; retrying.');
      disconnected = true;
      delay = Math.min(delay * 2, 30_000);
      onError?.(error);
    } finally {
      clearTimeout(timeout);
      requestController = null;
      if (isCurrent()) timer = setTimeout(poll, delay);
    }
  }
  void poll();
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

/** Tags du vault avec leur nombre de notes : `[{ tag, count }]`. */
export async function listTags(expectedRoot) {
  const data = IS_TAURI
    ? await invoke('list_tags_cmd', { expectedRoot })
    : await request('GET', '/api/tags');
  return Array.isArray(data) ? data : [];
}

/** Arbre de tags résolu : `{ version, nodes: [{ id, label, tag, count, notes, children }] }`. */
export async function getTagTree(expectedRoot) {
  return IS_TAURI
    ? invoke('get_tag_tree_cmd', { expectedRoot })
    : request('GET', '/api/tag-tree');
}

/** Enregistre la configuration `{ version, nodes }` et renvoie l'arbre résolu. */
export async function saveTagTree(tree, expectedRoot) {
  return IS_TAURI
    ? invoke('save_tag_tree_cmd', { tree, expectedRoot })
    : request('PUT', '/api/tag-tree', tree);
}

/** Apparence des fichiers/dossiers : `{ version, items, rules, folderLevelColors, inheritColors }`. */
export async function getFileStyles(expectedRoot) {
  return IS_TAURI
    ? invoke('get_file_styles_cmd', { expectedRoot })
    : request('GET', '/api/file-styles');
}

export async function saveFileStyles(styles, expectedRoot) {
  return IS_TAURI
    ? invoke('save_file_styles_cmd', { styles, expectedRoot })
    : request('PUT', '/api/file-styles', styles);
}

function vaultQuery(expectedRoot) {
  return expectedRoot ? `?${new URLSearchParams({ expectedRoot })}` : '';
}

/** Agrégats de l'index déjà en mémoire ; ne lance ni recherche ni reconstruction. */
export function getIndexStatus(expectedRoot) {
  return IS_TAURI ? invoke('get_index_status_cmd', { expectedRoot })
    : request('GET', `/api/index/status${vaultQuery(expectedRoot)}`, undefined, { cache: 'no-store' });
}

export async function reindexVault(expectedRoot) {
  return IS_TAURI
    ? invoke('reindex_vault_cmd', { expectedRoot })
    : request('POST', '/api/reindex', { expectedRoot });
}

/**
 * Statut OCR en lecture seule (desktop et web) : `{ engine: 'onnx'|'windows'|'none',
 * languages, maxFileMb, reason? }`; les causes d'indisponibilité sont additives.
 */
export async function getOcrStatus() {
  return IS_TAURI ? invoke('get_ocr_status_cmd') : request('GET', '/api/ocr/status');
}
