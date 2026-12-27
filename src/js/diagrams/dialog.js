import { getLanguage, t } from '../i18n.js';
import { createDiagram, listDiagrams, readDiagram, saveDiagram } from '../transport.js';
import { loadDiagramEngine } from './engines.js';
import { diagramFormat, isDiagramPath, MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';

const ERRORS = new Map([
  ['invalid_diagram_path', 'diagramPathInvalid'], ['path', 'diagramPathInvalid'],
  ['diagram_not_found', 'diagramMissing'], ['diagram_folder_not_found', 'diagramMissingFolder'],
  ['invalid_diagram_content', 'diagramInvalid'], ['invalid', 'diagramInvalid'],
  ['diagram_too_large', 'diagramLimit'], ['limit', 'diagramLimit'],
  ['unsupported', 'diagramUnsupported'], ['mismatch', 'diagramImportMismatch'],
]);

function errorKey(error, operation) {
  const message = typeof error === 'string' ? error : error?.message;
  if (error?.status === 409 || message?.startsWith('CONFLICT:')) {
    return operation === 'create' ? 'diagramExists' : 'diagramConflict';
  }
  return ERRORS.get(error?.code || message) ||
    (operation === 'export' ? 'diagramExportFailed' : 'diagramUnavailable');
}

export function initDiagrams({ getRoot, isLocked, hasNote, insertLink, onSaved }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('diagramDialog');
  const select = $('diagramList');
  const pathInput = $('diagramPath');
  const fileInput = $('diagramFile');
  const host = $('diagramHost');
  const discard = $('diagramDiscard');
  let session;

  const current = (s) => s && s === session && dialog.open && s.root === getRoot();
  const status = (key) => { $('diagramStatus').textContent = key ? t(key) : ''; };

  function controls() {
    const s = session;
    const busy = Boolean(s?.busy);
    const opened = Boolean(s?.diagram);
    $('diagramBrowser').hidden = opened;
    $('diagramBrowser').inert = busy;
    $('diagramEditor').hidden = !opened;
    $('diagramClose').disabled = busy;
    $('diagramSave').disabled = busy || !s?.dirty;
    $('diagramExportPng').disabled = busy;
    $('diagramExportSvg').disabled = busy;
    for (const id of ['diagramInsertLink', 'diagramInsertEmbed']) {
      $(id).disabled = busy || s?.dirty || !hasNote();
    }
    host.inert = busy;
    dialog.setAttribute('aria-busy', String(busy));
  }

  async function run(operation, action) {
    const s = session;
    if (!current(s) || s.busy) return;
    s.busy = true;
    discard.hidden = true;
    status(operation === 'load' || operation === 'create' ? 'diagramLoading' : null);
    controls();
    try {
      await action(s);
    } catch (error) {
      if (current(s)) status(errorKey(error, operation));
    } finally {
      if (current(s)) {
        s.busy = false;
        controls();
      }
    }
  }

  async function refreshList(s) {
    const items = await listDiagrams(s.root);
    if (!current(s)) return;
    const placeholder = new Option(t(items.length ? 'diagramChoose' : 'diagramEmpty'), '');
    select.replaceChildren(placeholder);
    for (const { relativePath } of items) {
      if (isDiagramPath(relativePath)) select.add(new Option(relativePath, relativePath));
    }
    select.disabled = select.options.length === 1;
  }

  async function edit(s, diagram, engine) {
    if (!current(s)) return;
    $('diagramCurrentPath').textContent = diagram.relativePath;
    $('diagramEditor').hidden = false;
    $('diagramBrowser').hidden = true;
    try {
      const editor = await engine.mount(host, {
        content: diagram.content, lang: getLanguage(), onChange() {
          if (!current(s) || !s.diagram) return;
          s.dirty = true;
          s.change += 1;
          discard.hidden = true;
          status(null);
          controls();
        },
      });
      if (!current(s)) {
        editor.destroy();
        return;
      }
      s.editor = editor;
      s.diagram = diagram;
    } catch (error) {
      host.replaceChildren();
      throw error;
    }
    status(diagramFormat(diagram.relativePath) === 'excalidraw' ? 'diagramExcalidrawNotice' : null);
  }

  async function load(s, path) {
    if (!isDiagramPath(path)) throw new Error('path');
    const engine = await loadDiagramEngine(diagramFormat(path));
    if (!current(s)) return;
    await edit(s, await readDiagram(path, s.root), engine);
  }

  async function create(s, path, file) {
    if (!isDiagramPath(path)) throw new Error('path');
    const format = diagramFormat(path);
    if (file && format !== diagramFormat(file.name)) throw new Error('mismatch');
    if (file?.size > MAX_DIAGRAM_BYTES) throw new Error('limit');
    const engine = await loadDiagramEngine(format);
    const content = file
      ? await file.arrayBuffer().then((bytes) => {
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
        catch { throw new Error('invalid'); }
      })
      : engine.empty();
    await engine.validate(content);
    if (!current(s)) return;
    const diagram = await createDiagram(path, content, s.root);
    if (!current(s)) return;
    onSaved();
    await edit(s, diagram, engine);
  }

  function open(path) {
    const root = getRoot();
    if (!root || isLocked() || document.querySelector('dialog[open]')) return;
    session = { root, busy: false, dirty: false, change: 0 };
    pathInput.value = '';
    select.replaceChildren();
    discard.hidden = true;
    status(null);
    controls();
    dialog.showModal();
    void run('load', async (s) => {
      if (path) {
        try { await load(s, path); }
        catch (error) {
          if (current(s)) await refreshList(s).catch(() => {});
          throw error;
        }
      }
      if (!s.diagram && current(s)) {
        await refreshList(s);
        if (current(s)) status(null);
      }
    });
  }

  function close(force = false) {
    const s = session;
    if (s?.busy) return;
    if (s?.dirty && !force) {
      status('diagramConfirmClose');
      discard.hidden = false;
      discard.focus();
      return;
    }
    session = null;
    s?.editor?.destroy();
    host.replaceChildren();
    dialog.close();
  }

  async function save(s) {
    if (!s.diagram || !s.dirty) return;
    const change = s.change;
    const content = await s.editor.serialize();
    if (utf8Length(content) > MAX_DIAGRAM_BYTES) throw new Error('limit');
    if (!current(s)) return;
    const updated = await saveDiagram(s.diagram.relativePath, content, s.diagram.revision, s.root);
    if (!current(s)) return;
    s.diagram = updated;
    s.dirty = change !== s.change;
    onSaved();
    status(s.dirty ? null : 'diagramSaved');
  }

  async function download(s, format) {
    const blob = await s.editor.export(format);
    if (!current(s)) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = s.diagram.relativePath.split('/').at(-1).replace(/\.[^.]+$/, `.${format}`);
    dialog.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  dialog.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopImmediatePropagation();
      void run('save', save);
    }
  }, true);
  window.addEventListener('beforeunload', (event) => {
    if (session?.dirty) { event.preventDefault(); event.returnValue = ''; }
  });
  $('diagramsBtn').addEventListener('click', () => open());
  $('diagramClose').addEventListener('click', () => close());
  discard.addEventListener('click', () => close(true));
  $('diagramOpenForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if (select.value) void run('load', (s) => load(s, select.value));
  });
  $('diagramCreateForm').addEventListener('submit', (event) => {
    event.preventDefault();
    void run('create', (s) => create(s, pathInput.value));
  });
  $('diagramImport').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (!file) return;
    if (!pathInput.value) pathInput.value = file.name;
    void run('create', (s) => create(s, pathInput.value, file));
  });
  $('diagramSave').addEventListener('click', () => void run('save', save));
  $('diagramExportPng').addEventListener('click', () => void run('export', (s) => download(s, 'png')));
  $('diagramExportSvg').addEventListener('click', () => void run('export', (s) => download(s, 'svg')));
  function insert(embed) {
    if (current(session) && session.diagram && !session.busy && !session.dirty && hasNote()) {
      const { relativePath } = session.diagram;
      close();
      insertLink(relativePath, embed);
    }
  }
  $('diagramInsertLink').addEventListener('click', () => insert(false));
  $('diagramInsertEmbed').addEventListener('click', () => insert(true));
  return { open };
}
