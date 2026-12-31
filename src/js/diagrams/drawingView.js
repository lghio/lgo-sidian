// Full-tab drawing view for Obsidian Excalidraw notes (`excalidraw-plugin` marker).
// The Markdown note stays the single source of truth: each drawing change is
// written back into the CodeMirror document, so the normal autosave, conflict
// detection and atomic write of notes apply unchanged.
import { getLanguage, t } from '../i18n.js';
import { loadDiagramEngine } from './engines.js';
import { localRaster } from './excalidrawModel.js';
import { buildExcalidrawNote, isExcalidrawNotePath, loadEmbeddedFiles, parseExcalidrawNote, VAULT_PATH_MIME, wikiTarget } from './excalidrawNote.js';

const RASTER = new Set(['image/png', 'image/jpeg']);
const MAX_DROP_SIZE = 480;
const EXPORT_KEY = 'drawingAutoExport.v1';
export const DRAWING_EXPORT_CHOICES = ['none', 'png', 'svg', 'both'];

/** Per-device choice of sibling image exports written next to `X.excalidraw.md` (PNG by default). */
export function createDrawingExportSettings(storage) {
  let choice = 'png';
  try {
    if (storage === undefined) storage = globalThis.localStorage;
    const saved = storage?.getItem(EXPORT_KEY);
    if (DRAWING_EXPORT_CHOICES.includes(saved)) choice = saved;
  } catch { /* Default choice. */ }
  return {
    get: () => choice,
    formats: () => (choice === 'both' ? ['png', 'svg'] : choice === 'none' ? [] : [choice]),
    set(value) {
      if (!DRAWING_EXPORT_CHOICES.includes(value)) return false;
      choice = value;
      try { storage?.setItem(EXPORT_KEY, value); return true; } catch { return false; }
    },
  };
}

function dataUrl(bytes, type) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type }));
  });
}

function fileId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function initDrawingView({ view, host, status, toggle, getText, setText, getPath, readImage, resolveFile,
  openLink, exportImage, getExportFormats, canEdit, notify }) {
  let session;
  let attached;
  const isCurrent = (s) => Boolean(s && s === session);

  function setStatus(key) { status.textContent = key ? t(key) : ''; }

  function showDrawing(on) {
    view.classList.toggle('drawing-active', on);
    toggle.dataset.i18n = on ? 'drawingShowMarkdown' : 'drawingShowDrawing';
    toggle.textContent = t(toggle.dataset.i18n);
    toggle.setAttribute('aria-pressed', String(!on));
  }

  function loadFiles(s, embedded) {
    return loadEmbeddedFiles(embedded, { resolveFile, readImage });
  }

  async function dropItem(s, path, point) {
    if (!isCurrent(s) || typeof path !== 'string' || !canEdit()) return null;
    const name = path.split('/').at(-1);
    try {
      const { type, bytes } = RASTER.has(imageType(path)) ? await readImage(path) : {};
      if (type && isCurrent(s)) {
        const url = await dataUrl(bytes, type);
        const size = localRaster(url, type);
        if (size) {
          const id = fileId();
          const scale = Math.min(1, MAX_DROP_SIZE / Math.max(size[0], size[1]));
          s.embedded.set(id, path);
          return {
            files: [{ id, mimeType: type, dataURL: url, created: Date.now() }],
            elements: [{ type: 'image', fileId: id, x: point.x, y: point.y,
              width: Math.round(size[0] * scale), height: Math.round(size[1] * scale) }],
          };
        }
      }
    } catch { /* Fall back to a link. */ }
    if (!isCurrent(s)) return null;
    const target = /\.md$/i.test(path) ? path.slice(0, -3) : path;
    return { elements: [{ type: 'text', x: point.x, y: point.y, text: name.replace(/\.md$/i, ''),
      fontSize: 20, strokeColor: '#1971c2', link: `[[${target}]]` }] };
  }

  const imageType = (path) => (/\.png$/i.test(path) ? 'image/png' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : null);

  function flush(s = session) {
    if (!isCurrent(s) || !s.editor || !s.changed) return;
    clearTimeout(s.timer);
    s.changed = false;
    const before = getText();
    const next = buildExcalidrawNote(before, s.editor.serialize(), s.embedded);
    s.pushed = next;
    if (next !== before) setText(next);
    scheduleExport(s);
  }

  function scheduleExport(s) {
    if (!isExcalidrawNotePath(getPath()) || !getExportFormats().length) return;
    clearTimeout(s.exportTimer);
    s.exportPending = true;
    s.exportPath = getPath();
    s.exportTimer = setTimeout(() => void runExport(s), 1500);
  }

  // `force`: the drawing is being closed; its pending export still runs on the last state.
  async function runExport(s, force = false) {
    const live = () => force || isCurrent(s);
    if (!live() || !s.editor) return;
    s.exportPending = false;
    try {
      for (const format of getExportFormats()) {
        const blob = await s.editor.export(format);
        if (!live()) return;
        await exportImage(s.exportPath, format, new Uint8Array(await blob.arrayBuffer()));
      }
    } catch {
      if (isCurrent(s)) setStatus('drawingExportFailed');
    }
  }

  async function mount(tab, parsed) {
    const s = { tab, controller: new AbortController(), embedded: new Map(parsed.embedded), changed: false };
    session = s;
    showDrawing(true);
    host.replaceChildren();
    setStatus('diagramLoading');
    try {
      const [engine, files] = await Promise.all([loadDiagramEngine('excalidraw'), loadFiles(s, s.embedded)]);
      if (!isCurrent(s)) return;
      s.editor = await engine.mount(host, {
        content: parsed.json, lang: getLanguage(), signal: s.controller.signal,
        readOptions: { files, wikiLinks: true },
        onChange() {
          if (!isCurrent(s) || !canEdit()) return;
          s.changed = true;
          clearTimeout(s.timer);
          s.timer = setTimeout(() => flush(s), 400);
        },
        onLinkOpen: (link, event) => openLink(wikiTarget(link), event),
        acceptDrop: (data) => data?.types?.includes(VAULT_PATH_MIME) && (data.getData(VAULT_PATH_MIME) || true),
        onDrop: (payload, point) => dropItem(s, payload, point),
      });
      if (!isCurrent(s)) { s.editor.destroy(); return; }
      setStatus(null);
    } catch (error) {
      if (!isCurrent(s)) return;
      session = undefined;
      host.replaceChildren();
      showDrawing(false);
      notify(t(error?.message === 'limit' ? 'diagramLimit' : 'drawingUnreadable'));
    }
  }

  function end() {
    const s = session;
    if (!s) return;
    flush(s);
    session = undefined;
    clearTimeout(s.timer);
    clearTimeout(s.exportTimer);
    if (s.editor && s.exportPending) void runExport(s, true);
    s.controller.abort();
    s.editor?.destroy();
    host.replaceChildren();
    setStatus(null);
  }

  /** Called when a note becomes the active tab (or its content was reloaded). */
  function attach(tab, content) {
    end();
    const parsed = parseExcalidrawNote(content);
    attached = parsed ? { tab } : undefined;
    toggle.hidden = !parsed;
    if (!parsed) { showDrawing(false); return; }
    if (parsed.message || tab.drawingMarkdown) {
      showDrawing(false);
      if (parsed.message && !tab.drawingMarkdown) notify(t('drawingUnreadable'));
      return;
    }
    void mount(tab, parsed);
  }

  function detach() {
    end();
    attached = undefined;
    toggle.hidden = true;
    showDrawing(false);
  }

  toggle.addEventListener('click', () => {
    if (!attached) return;
    const { tab } = attached;
    if (session) {
      end();
      tab.drawingMarkdown = true;
      showDrawing(false);
      return;
    }
    const parsed = parseExcalidrawNote(getText());
    if (!parsed || parsed.message) { notify(t('drawingUnreadable')); return; }
    tab.drawingMarkdown = false;
    void mount(tab, parsed);
  });

  return {
    attach, detach, flush: () => flush(),
    get active() { return Boolean(session); },
    /** The note changed outside the drawing (watcher reload). */
    reload(content) {
      if (!attached || content === session?.pushed || session?.changed) return;
      attach(attached.tab, content);
    },
  };
}
