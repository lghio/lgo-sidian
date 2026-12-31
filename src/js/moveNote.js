import { t } from './i18n.js';

const fold = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export function filterFolders(folders, query, rootLabel, sourceFolder) {
  const terms = fold(query).trim().split(/\s+/);
  return folders
    .filter((path) => path !== sourceFolder)
    .map((path) => ({ path, label: path || rootLabel }))
    .filter(({ label }) => terms.every((term) => fold(label).includes(term)));
}

export function isMoveShortcut(event) {
  return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
    && !event.isComposing && event.key?.toLowerCase() === 'm';
}

export function moveErrorKey(error) {
  const code = String(error?.message ?? error).split(':')[0];
  switch (code) {
    case 'MOVE_EXISTS': return 'moveExists';
    case 'MOVE_FOLDER': return 'moveFolderMissing';
    case 'MOVE_SAME_FOLDER': return 'moveSameFolder';
    case 'MOVE_SAME_NAME': return 'renameSameName';
    case 'MOVE_NAME': return 'renameInvalid';
    case 'MOVE_LIMIT': return 'moveLimit';
    case 'MOVE_PARTIAL': return 'movePartial';
    case 'CONFLICT':
    case 'VAULT_CHANGED': return 'moveConflict';
    default: return 'moveFailed';
  }
}

/** Validates a user-typed note name; returns `name.md` or an i18n error key. */
export function normalizeRenameInput(value, currentName) {
  let name = String(value ?? '').trim();
  if (!name) return { error: 'renameInvalid' };
  if (!/\.md$/i.test(name)) name += currentName.match(/\.md$/i)?.[0] ?? '.md';
  const stem = name.slice(0, -3);
  if (!stem.trim() || name.length > 255 || /^[. ]/.test(name)
    || /[\u0000-\u001f\u007f/\\:*?"<>|]/.test(name) || /\.tmp\.md$/i.test(name)
    || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(stem)) {
    return { error: 'renameInvalid' };
  }
  if (name === currentName) return { unchanged: true };
  return { name };
}

/** Distinct notes, other than `path` itself, that link to `path`. */
export function countLinkSources(backlinks, path) {
  return new Set((backlinks || []).map((link) => link.source).filter((source) => source !== path)).size;
}

/** Call under the UI input lock, keeping it until the returned commit is applied. */
export async function moveNoteSafely({ current, folder, name, updateLinks, isCurrent, isDirty, save, move }) {
  if (!isCurrent()) return { message: 'moveConflict' };
  try {
    if (!await save() || isDirty()) return { message: 'moveSaveRequired' };
  } catch {
    return { message: 'moveSaveRequired' };
  }
  if (!isCurrent() || !current.revision) return { message: 'moveConflict' };
  try {
    return { moved: await move({
      relativePath: current.relativePath, folder, expectedRevision: current.revision,
      ...(name === undefined ? {} : { name }),
      ...(updateLinks ? { updateLinks: true } : {}),
    }) };
  } catch (error) {
    return { message: moveErrorKey(error) };
  }
}

export function initMovePicker({ dialog, input, list, status, source, closeButton, submitButton,
  begin, end, getFolders, onMove, focusNote, notify }) {
  const doc = dialog.ownerDocument;
  let context;
  let previousFocus;
  let folders = [];
  let options = [];
  let active = -1;
  let loading = false;
  let busy = false;
  let message = '';

  function highlight(index, scroll = false) {
    active = options.length ? (index + options.length) % options.length : -1;
    for (const [i, option] of [...list.children].entries()) {
      option.setAttribute('aria-selected', String(i === active));
    }
    const option = list.children[active];
    if (option) {
      input.setAttribute('aria-activedescendant', option.id);
      if (scroll) option.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function render() {
    options = filterFolders(folders, input.value, t('moveRoot'), context.sourceFolder);
    list.replaceChildren();
    for (const [index, { label }] of options.entries()) {
      const option = doc.createElement('li');
      option.id = `move-option-${index}`;
      option.className = 'search-result';
      option.setAttribute('role', 'option');
      option.textContent = label;
      option.addEventListener('click', () => {
        highlight(index);
        input.focus();
      });
      list.append(option);
    }
    highlight(0);
    list.scrollTop = 0;
    updateStatus();
  }

  function updateStatus() {
    const key = busy ? 'moveWorking' : loading ? 'moveLoading' : message || (!options.length && 'moveEmpty');
    status.textContent = key ? t(key) : '';
    input.readOnly = busy;
    list.inert = busy;
    closeButton.disabled = busy;
    submitButton.disabled = busy || loading || active < 0;
  }

  function close() {
    if (!context || busy) return;
    context = undefined;
    end();
    dialog.close();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (!doc.querySelector('dialog[open]')) {
      previousFocus?.focus({ preventScroll: true });
      if (!previousFocus || doc.activeElement !== previousFocus || previousFocus === doc.body) focusNote();
    }
    previousFocus = undefined;
  }

  async function open() {
    if (context || doc.querySelector('dialog[open]')) return;
    previousFocus = doc.activeElement;
    const selection = begin();
    if (!selection) return;
    context = selection;
    source.textContent = selection.current.relativePath;
    folders = [];
    message = '';
    loading = true;
    input.value = '';
    render();
    dialog.showModal();
    input.setAttribute('aria-expanded', 'true');
    input.focus();
    try {
      const result = await getFolders(selection.rootPath);
      if (context === selection) folders = result;
    } catch (error) {
      if (context === selection) message = moveErrorKey(error) === 'moveConflict' ? 'moveConflict' : 'moveFoldersFailed';
    } finally {
      if (context === selection) {
        loading = false;
        render();
      }
    }
  }

  async function choose() {
    if (!context || busy || loading || active < 0) return;
    const { path } = options[active];
    input.focus();
    busy = true;
    updateStatus();
    let result;
    try { result = await onMove(context, path); }
    catch { result = { message: 'moveFailed' }; }
    finally { busy = false; }
    message = result.message;
    if (result.notice) {
      close();
      notify(t(result.notice));
    } else updateStatus();
  }

  input.addEventListener('input', () => render());
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!busy) highlight(active + (event.key === 'ArrowDown' ? 1 : -1), true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) void choose();
    }
  });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  closeButton.addEventListener('click', close);
  submitButton.addEventListener('click', () => void choose());
  doc.defaultView.addEventListener('keydown', (event) => {
    if (!isMoveShortcut(event) || event.defaultPrevented || doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void open();
  }, true);
  return { open };
}
