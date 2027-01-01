import { getLanguage, t } from '../i18n.js';
import { createDiagram, readDiagram, saveDiagram } from '../transport.js';
import { loadDiagramEngine } from './engines.js';
import { diagramFormat, isDiagramPath, MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';
import { askUnsavedChanges, guardedClose } from './closeGuard.js';

const ERRORS = new Map([
  ['invalid_diagram_path', 'diagramPathInvalid'], ['path', 'diagramPathInvalid'],
  ['diagram_not_found', 'diagramMissing'], ['diagram_folder_not_found', 'diagramMissingFolder'],
  ['invalid_diagram_content', 'diagramInvalid'], ['invalid', 'diagramInvalid'],
  ['diagram_too_large', 'diagramLimit'], ['limit', 'diagramLimit'],
  ['unsupported', 'diagramUnsupported'], ['mismatch', 'diagramImportMismatch'],
  ['drawio_runtime', 'drawioRuntimeUnavailable'],
]);

export function errorKey(error, operation) {
  const message = typeof error === 'string' ? error : error?.message;
  if (error?.status === 409 || message?.startsWith('CONFLICT:')) {
    return operation === 'create' ? 'diagramExists' : 'diagramConflict';
  }
  return ERRORS.get(error?.code || message) ||
    (operation === 'export' ? 'diagramExportFailed' : 'diagramUnavailable');
}

export function downloadDiagramBlob(container, blob, name) {
  const url = URL.createObjectURL(blob);
  const link = container.ownerDocument.createElement('a');
  link.href = url;
  link.download = name;
  container.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function initDiagrams({ getRoot, isLocked, canOpen = () => true, hasNote, insertLink, onSaved }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('diagramDialog');
  const pathInput = $('diagramPath');
  const fileInput = $('diagramFile');
  const host = $('diagramHost');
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
    $('diagramSave').disabled = busy || !opened || (!s.dirty && s.format !== 'drawio');
    $('diagramExportPng').disabled = busy;
    $('diagramExportSvg').disabled = busy;
    $('diagramExportNative').hidden = s?.format !== 'drawio';
    $('diagramExportNative').disabled = busy;
    for (const id of ['diagramInsertLink', 'diagramInsertEmbed']) {
      $(id).disabled = busy || s?.dirty || !hasNote();
    }
    host.inert = busy;
    dialog.setAttribute('aria-busy', String(busy));
  }

  async function run(operation, action, restoreFrame = false) {
    const s = session;
    if (!current(s) || s.busy) return false;
    s.busy = true;
    status(operation === 'load' || operation === 'create' ? 'diagramLoading' : null);
    controls();
    try {
      await action(s);
      return true;
    } catch (error) {
      if (current(s)) status(errorKey(error, operation));
      return false;
    } finally {
      if (current(s)) {
        s.busy = false;
        controls();
        if (restoreFrame) s.editor?.focus?.();
      }
    }
  }

  async function edit(s, diagram, engine) {
    if (!current(s)) return;
    $('diagramCurrentPath').textContent = diagram.relativePath;
    $('diagramEditor').hidden = false;
    $('diagramBrowser').hidden = true;
    try {
      const editor = await engine.mount(host, {
        content: diagram.content, lang: getLanguage(),
        onSave: () => void run('save', save, true),
        onChange() {
          if (!current(s) || !s.diagram) return;
          s.dirty = true;
          s.change += 1;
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
      s.format = diagramFormat(diagram.relativePath);
    } catch (error) {
      host.replaceChildren();
      throw error;
    }
    status(s.format === 'excalidraw' ? 'diagramExcalidrawNotice' : 'drawioStaticExportNotice');
  }

  async function load(s, path) {
    if (!isDiagramPath(path)) throw new Error('path');
    const engine = await loadDiagramEngine(diagramFormat(path));
    if (!current(s)) return;
    await edit(s, await readDiagram(path, s.root), engine);
  }

  async function createFile(s, path, file) {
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

  // Opens a diagram, or the creation form when `path` is empty. The sidebar
  // « Diagrammes » view is the entry point: it lists the vault, this dialog edits.
  function open(path, { suggestedPath = '', importFile = false } = {}) {
    const root = getRoot();
    if (!root || isLocked() || document.querySelector('dialog[open]') || !canOpen()) return false;
    session = { root, busy: false, dirty: false, change: 0 };
    pathInput.value = suggestedPath;
    status(null);
    controls();
    dialog.showModal();
    // Still inside the user gesture: the file picker may open.
    if (importFile) fileInput.click();
    else if (!path) {
      pathInput.focus();
      // Select the base name so typing replaces it but keeps the extension.
      const dot = suggestedPath.lastIndexOf('.');
      if (dot > 0) pathInput.setSelectionRange(suggestedPath.lastIndexOf('/') + 1, dot);
    }
    if (path) void run('load', (s) => load(s, path));
    return true;
  }

  /** « + » menu of the sidebar view: creation form prefilled with a free path. */
  const create = (suggestedPath) => open('', { suggestedPath });
  /** « + » menu of the sidebar view: native file picker, then the same create flow. */
  const importDiagram = () => open('', { importFile: true });

  async function close(force = false) {
    const s = session;
    if (!s) {
      host.replaceChildren();
      if (dialog.open) dialog.close();
      return true;
    }
    const finish = () => {
      if (session !== s) return;
      session = null;
      s.editor?.destroy();
      host.replaceChildren();
      dialog.close();
    };
    if (force) {
      if (s.busy) return false;
      finish();
      return true;
    }
    // Save / Don't save / Cancel popup when the draft differs from the file.
    const result = await guardedClose({
      isBusy: () => s.busy || s.closing,
      isDirty: async () => {
        if (s.dirty) return true;
        // draw.io: a text edit may still be in the frame's text editor.
        if (s.format === 'drawio' && s.editor && s.diagram) return await s.editor.serialize() !== s.diagram.content;
        return false;
      },
      ask: async () => {
        s.closing = true;
        try { return await askUnsavedChanges($('unsavedDialog'), { name: s.diagram?.relativePath ?? '' }); }
        finally { s.closing = false; }
      },
      save: async () => await run('save', save) && !s.dirty,
      close: finish,
      isCurrent: () => current(s),
    });
    if (result === 'cancelled' || result === 'kept') {
      if (current(s)) s.editor?.focus?.();
    }
    return result === 'closed' || result === 'saved' || result === 'discarded';
  }

  async function save(s) {
    if (!s.diagram || (!s.dirty && s.format !== 'drawio')) return;
    const before = s.change;
    const content = await s.editor.serialize();
    const change = s.format === 'drawio' ? s.change : before;
    if (utf8Length(content) > MAX_DIAGRAM_BYTES) throw new Error('limit');
    if (!current(s)) return;
    if (content === s.diagram.content) {
      s.dirty = change !== s.change;
      return;
    }
    const updated = await saveDiagram(s.diagram.relativePath, content, s.diagram.revision, s.root);
    if (!current(s)) return;
    s.diagram = updated;
    s.dirty = change !== s.change;
    onSaved();
    status(s.dirty ? null : 'diagramSaved');
  }

  async function download(s, format) {
    const blob = format === 'drawio'
      ? new Blob([await s.editor.serialize()], { type: 'application/xml' })
      : await s.editor.export(format);
    if (!current(s)) return;
    downloadDiagramBlob(dialog, blob, s.diagram.relativePath.split('/').at(-1).replace(/\.[^.]+$/, `.${format}`));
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
    if (session?.dirty || session?.format === 'drawio') { event.preventDefault(); event.returnValue = ''; }
  });
  $('diagramClose').addEventListener('click', () => close());
  $('diagramCreateForm').addEventListener('submit', (event) => {
    event.preventDefault();
    void run('create', (s) => createFile(s, pathInput.value));
  });
  $('diagramImport').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (!file) return;
    if (!pathInput.value) pathInput.value = file.name;
    void run('create', (s) => createFile(s, pathInput.value, file));
  });
  $('diagramSave').addEventListener('click', () => void run('save', save));
  $('diagramExportPng').addEventListener('click', () => void run('export', (s) => download(s, 'png')));
  $('diagramExportSvg').addEventListener('click', () => void run('export', (s) => download(s, 'svg')));
  $('diagramExportNative').addEventListener('click', () => void run('export', (s) => download(s, 'drawio')));
  async function insert(embed) {
    if (current(session) && session.diagram && !session.busy && !session.dirty && hasNote()) {
      const { relativePath } = session.diagram;
      if (await close()) insertLink(relativePath, embed);
    }
  }
  $('diagramInsertLink').addEventListener('click', () => insert(false));
  $('diagramInsertEmbed').addEventListener('click', () => insert(true));
  return { open, create, importDiagram };
}
