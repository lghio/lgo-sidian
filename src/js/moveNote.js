import { t } from './i18n.js';

const fold = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export function filterFolders(folders, query, rootLabel, sourceFolder) {
  const terms = fold(query).trim().split(/\s+/);
  return folders
    .filter((path) => path !== sourceFolder)
    .map((path) => ({ path, label: path || rootLabel }))
    .filter(({ label }) => terms.every((term) => fold(label).includes(term)));
}

// Accept vault-relative paths only. Validate every new segment before sending
// the first request; createFolder remains authoritative for each filesystem entry.
export function planFolderCreation(folders, path) {
  if (!path || path.startsWith('/') || path.endsWith('/') || path.includes('//')) return null;
  let parent = '';
  for (const folder of folders) {
    if (folder === path) return null;
    if (folder.length > parent.length && path.startsWith(`${folder}/`)) parent = folder;
  }
  const names = path.slice(parent ? parent.length + 1 : 0).split('/');
  const encoder = new TextEncoder();
  if (names.some((name) => /^[. ]|[. ]$|[\p{Cc}\\:*?"<>|]/u.test(name)
    || /^(node_modules|target|thumbs\.db)$/i.test(name) || /\.tmp\.md$/i.test(name)
    || /^(con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9¹²³]) *(\.|$)/i.test(name)
    || encoder.encode(name).length > 255)) return null;
  return { parent, names };
}

function folderCreateErrorKey(error) {
  const code = error?.code ?? String(error?.message ?? error).split(':')[0];
  return {
    folder_exists: 'newFolderExists', invalid_folder_name: 'newFolderInvalid',
    folder_parent_not_found: 'moveFolderMissing', invalid_folder_parent: 'moveFolderMissing',
    VAULT_CHANGED: 'moveConflict',
  }[code] ?? 'newFolderFailed';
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

/** Call under the UI input lock, keeping it until the returned commit is applied. */
export async function moveNoteSafely({ current, folder, name, isCurrent, isDirty, save, move }) {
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
    }) };
  } catch (error) {
    return { message: moveErrorKey(error) };
  }
}

/** Filterable physical-folder chooser embedded in another form (new note). */
export function initFolderCombobox({ input, list, status, createButton, createFolder, onFolderCreated,
  isCurrent, onChange, idPrefix = 'folder-option' }) {
  const doc = input.ownerDocument;
  let context;
  let folders = [];
  let options = [];
  let active = -1;
  let listed = false;
  let busy = false;
  let message = '';

  const query = () => input.value.replaceAll('\\', '/');
  const canUse = () => Boolean(context) && (!isCurrent || isCurrent(context));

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
    onChange?.();
  }

  function render(preferred) {
    options = listed ? filterFolders(folders, query(), t('moveRootPath')) : [];
    list.replaceChildren();
    for (const [index, { label }] of options.entries()) {
      const option = doc.createElement('li');
      option.id = `${idPrefix}-${index}`;
      option.className = 'search-result';
      option.setAttribute('role', 'option');
      option.textContent = label;
      option.addEventListener('click', () => {
        if (busy) return;
        highlight(index);
        input.focus();
      });
      list.append(option);
    }
    list.scrollTop = 0;
    const index = options.findIndex(({ path }) => path === preferred);
    updateStatus();
    highlight(Math.max(0, index), index > 0);
  }

  function updateStatus() {
    const key = busy ? 'moveCreatingFolder' : !context ? '' : message ||
      (!listed ? 'moveLoading' : !options.length && 'newNoteFolderEmpty');
    status.textContent = key ? t(key) : '';
    input.readOnly = busy;
    list.inert = busy;
    createButton.disabled = busy || !listed || !canUse() || !planFolderCreation(folders, query());
  }

  async function load(selection, getFolders, preferred) {
    context = selection;
    folders = [];
    listed = false;
    message = '';
    input.value = '';
    render();
    try {
      const result = await getFolders(selection.rootPath);
      if (context !== selection) return;
      if (canUse()) {
        folders = result;
        listed = true;
      } else message = 'moveConflict';
    } catch (error) {
      if (context === selection) message = moveErrorKey(error) === 'moveConflict' ? 'moveConflict' : 'moveFoldersFailed';
    }
    if (context === selection) render(preferred);
  }

  async function create() {
    if (busy || !listed || !createFolder || !canUse()) return;
    const plan = planFolderCreation(folders, query());
    if (!plan) return;
    const selection = context;
    let preferred = options[active]?.path;
    busy = true;
    message = '';
    render(preferred);
    let { parent } = plan;
    try {
      for (const name of plan.names) {
        if (!canUse() || context !== selection) throw new Error('VAULT_CHANGED');
        parent = await createFolder(parent, name, selection.rootPath);
        if (!canUse() || context !== selection) throw new Error('VAULT_CHANGED');
        folders = [...folders, parent];
        onFolderCreated?.(parent);
      }
      preferred = parent;
      input.value = parent;
      message = 'newNoteFolderCreated';
    } catch (error) {
      message = canUse() && context === selection ? folderCreateErrorKey(error) : 'moveConflict';
    } finally {
      busy = false;
      if (context === selection) render(preferred);
      else onChange?.();
    }
  }

  input.addEventListener('input', () => {
    if (!context || busy) return;
    if (listed) message = '';
    render();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!busy) highlight(active + (event.key === 'ArrowDown' ? 1 : -1), true);
    } else if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) void create();
    }
  });
  createButton.addEventListener('click', () => void create());

  return {
    load,
    create,
    reset() { context = undefined; updateStatus(); },
    get busy() { return busy; },
    /** Selected folder path ('' = vault root), or null while nothing valid is selected. */
    selected: () => (!busy && listed && active >= 0 && canUse() ? options[active].path : null),
  };
}

export function initMovePicker({ dialog, input, list, status, source, closeButton, submitButton,
  title, createButton, begin, end, getFolders, createFolder, onFolderCreated, isCurrent,
  onMove, onCopy, openCopy, focusNote, notify }) {
  const doc = dialog.ownerDocument;
  let context;
  let previousFocus;
  let folders = [];
  let options = [];
  let active = -1;
  let loading = false;
  let busy = '';
  let listed = false;
  let message = '';

  const query = () => input.value.replaceAll('\\', '/');
  const canUseContext = () => !isCurrent || isCurrent(context);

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

  function render(preferred) {
    options = filterFolders(folders, query(), t('moveRootPath'),
      context.copy ? undefined : context.sourceFolder);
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
    list.scrollTop = 0;
    const index = options.findIndex(({ path }) => path === preferred);
    highlight(Math.max(0, index), index > 0);
    updateStatus();
  }

  function updateStatus() {
    const key = busy || (loading ? 'moveLoading' : message ||
      (!options.length && (context.copy ? 'copyFolderEmpty' : 'moveEmpty')));
    status.textContent = key ? t(key) : '';
    const locked = Boolean(busy);
    input.readOnly = locked;
    list.inert = locked;
    closeButton.disabled = locked;
    submitButton.disabled = locked || !listed || active < 0 || !canUseContext();
    createButton.disabled = locked || !listed || !canUseContext() || !planFolderCreation(folders, query());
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

  async function open(copyPath, imagePath) {
    if (context || doc.querySelector('dialog[open]')) return;
    previousFocus = doc.activeElement;
    const selection = begin(copyPath, imagePath);
    if (!selection) return;
    context = selection;
    source.textContent = selection.path;
    title.textContent = t(selection.copy ? 'copyFile' : selection.image ? 'moveImageTitle' : 'moveTitle');
    submitButton.textContent = t(selection.copy ? 'copyConfirm' : 'moveConfirm');
    folders = [];
    listed = false;
    message = '';
    loading = true;
    input.value = '';
    render();
    dialog.showModal();
    input.setAttribute('aria-expanded', 'true');
    input.focus();
    try {
      const result = await getFolders(selection.rootPath);
      if (context === selection) {
        if (canUseContext()) {
          folders = result;
          listed = true;
        } else message = 'moveConflict';
      }
    } catch (error) {
      if (context === selection) message = moveErrorKey(error) === 'moveConflict' ? 'moveConflict' : 'moveFoldersFailed';
    } finally {
      if (context === selection) {
        loading = false;
        render(selection.copy ? selection.sourceFolder : undefined);
      }
    }
  }

  async function choose() {
    if (!context || busy || !listed || active < 0 || !canUseContext()) return;
    const { path } = options[active];
    input.focus();
    busy = context.copy ? 'copyWorking' : context.image ? 'moveImageWorking' : 'moveWorking';
    updateStatus();
    let result;
    try { result = await (context.copy ? onCopy : onMove)(context, path); }
    catch { result = { message: context.copy ? 'copyFailed' : 'moveFailed' }; }
    finally { busy = ''; }
    message = result.message;
    if (result.notice || result.copiedPath) {
      const selection = context;
      close();
      if (result.notice) notify(t(result.notice));
      if (result.copiedPath) openCopy(selection, result.copiedPath);
    } else updateStatus();
  }

  async function create() {
    if (!context || busy || !listed || !createFolder || !canUseContext()) return;
    const plan = planFolderCreation(folders, query());
    if (!plan) return;
    input.focus();
    const selection = context;
    const selected = options[active]?.path;
    busy = 'moveCreatingFolder';
    message = '';
    updateStatus();
    let { parent } = plan;
    let preferred = selected;
    try {
      for (const name of plan.names) {
        if (!canUseContext()) throw new Error('VAULT_CHANGED');
        parent = await createFolder(parent, name, selection.rootPath);
        if (!canUseContext()) throw new Error('VAULT_CHANGED');
        folders = [...folders, parent];
        onFolderCreated?.(parent);
      }
      preferred = parent;
      input.value = parent;
      message = 'moveFolderCreated';
    } catch (error) {
      message = canUseContext() ? folderCreateErrorKey(error) : 'moveConflict';
    } finally {
      busy = '';
      render(preferred);
    }
  }

  input.addEventListener('input', () => {
    if (!context || busy) return;
    if (listed) message = '';
    render();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!busy) highlight(active + (event.key === 'ArrowDown' ? 1 : -1), true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) void (event.shiftKey ? create() : choose());
    }
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || event.key !== 'Enter' || !event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) void create();
  });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  closeButton.addEventListener('click', close);
  submitButton.addEventListener('click', () => void choose());
  createButton.addEventListener('click', () => void create());
  doc.defaultView.addEventListener('keydown', (event) => {
    if (!isMoveShortcut(event) || event.defaultPrevented || doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void open();
  }, true);
  return { open };
}
