import { getLanguage, t } from '../i18n.js';
import { readDiagram, saveDiagram } from '../transport.js';
import { downloadDiagramBlob, errorKey } from './dialog.js';
import { loadDiagramEngine } from './engines.js';
import { diagramFormat, MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';
import { askUnsavedChanges, guardedClose } from './closeGuard.js';

export function initInlineDiagram({ pane, panel, cmHost, editor, getRoot, isLocked, canEdit = () => true, onSaved, notify }) {
  // Keep the existing draw.io automation hooks on the shared panel.
  const $ = (name) => panel.querySelector(`[data-drawio-${name}]`);
  const host = $('host'), status = $('status'), title = $('title');
  const save = $('save'), close = $('close'), reveal = $('reveal'), copy = $('copy');
  const fullscreen = $('fullscreen');
  let session, raf;
  const isCurrent = (s) => Boolean(s && s === session && s.root === getRoot());

  function setStatus(s, key) {
    s.status = key;
    status.textContent = key ? t(key) : '';
  }

  function controls() {
    const s = session;
    if (!s) return;
    save.disabled = copy.disabled = s.busy || !s.editor;
    close.disabled = s.busy && Boolean(s.editor);
    host.inert = s.busy || !s.editor;
    panel.setAttribute('aria-busy', String(s.busy));
  }

  // A CM block widget is only a placeholder. The browsing context is a
  // sibling of CM, so virtualization, scrolling and decoration replacements
  // never detach the iframe or reset its draft/undo stack. Like Obsidian, the
  // canvas takes the whole note area (or the whole window in full screen).
  const area = pane.closest('.editor-view') ?? pane;
  function position() {
    raf = undefined;
    if (!session) return;
    const full = panel.classList.contains('diagram-fullscreen');
    const box = full ? { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight }
      : area.getBoundingClientRect();
    panel.style.top = `${box.top}px`;
    panel.style.left = `${box.left}px`;
    panel.style.width = `${Math.max(0, box.width)}px`;
    panel.style.height = `${Math.max(0, box.height)}px`;
  }

  function update() {
    if (session && raf === undefined) raf = requestAnimationFrame(position);
  }
  const resize = new ResizeObserver(update);
  resize.observe(area);
  window.addEventListener('resize', update);

  function setFullscreen(on) {
    panel.classList.toggle('diagram-fullscreen', on);
    fullscreen.setAttribute('aria-pressed', String(on));
    fullscreen.dataset.i18n = on ? 'diagramExitFullscreen' : 'diagramFullscreen';
    fullscreen.textContent = t(fullscreen.dataset.i18n);
    position();
  }

  function end(s) {
    if (!isCurrent(s)) return;
    session = undefined;
    s.controller.abort();
    s.editor?.destroy();
    setFullscreen(false);
    panel.hidden = true;
    editor.setDiagramAnchor(null);
    editor.focus();
  }

  async function run(operation, action, restoreFocus = false) {
    const s = session;
    if (!isCurrent(s) || s.busy || !s.editor) return;
    s.busy = true;
    setStatus(s, null);
    controls();
    try { await action(s); }
    catch (error) {
      if (isCurrent(s)) setStatus(s, errorKey(error, operation));
    } finally {
      if (isCurrent(s)) {
        s.busy = false;
        controls();
        if (restoreFocus && !panel.classList.contains('drawio-docked')) s.editor.focus?.();
      }
    }
  }

  async function saveNow(s) {
    const before = s.change;
    const content = await s.editor.serialize();
    const change = s.format === 'drawio' ? s.change : before;
    if (!isCurrent(s)) return;
    if (utf8Length(content) > MAX_DIAGRAM_BYTES) throw new Error('limit');
    if (content !== s.diagram.content) {
      const result = await saveDiagram(s.path, content, s.diagram.revision, s.root);
      if (!isCurrent(s)) return;
      s.diagram = result;
      onSaved();
    }
    setStatus(s, s.change === change ? 'diagramSaved' : 'diagramConfirmClose');
  }

  async function open(path, position, created) {
    if (!canEdit() || isLocked() || !getRoot() || document.querySelector('dialog[open]')) return;
    if (session) { redirectToSession(); return; }
    const format = diagramFormat(path);
    const s = { root: getRoot(), path, format, controller: new AbortController(), busy: true, change: 0 };
    session = s;
    title.textContent = path;
    copy.dataset.i18n = format === 'drawio' ? 'drawioSaveCopy' : 'excalidrawSaveCopy';
    copy.textContent = t(copy.dataset.i18n);
    panel.hidden = false;
    editor.setDiagramAnchor({ path, position });
    editor.revealInlineDiagram();
    setStatus(s, 'diagramLoading');
    controls();
    close.focus({ preventScroll: true });
    update();
    try {
      const [diagram, engine] = await Promise.all([created ?? readDiagram(path, s.root), loadDiagramEngine(format)]);
      if (!isCurrent(s)) return;
      s.diagram = diagram;
      const handle = await engine.mount(host, {
        content: diagram.content, lang: getLanguage(), signal: s.controller.signal,
        onSave: () => void run('save', saveNow, true),
        onChange() {
          if (!isCurrent(s)) return;
          s.change += 1;
          if (!s.busy) setStatus(s, 'drawioUnsaved');
          controls();
        },
      });
      if (!isCurrent(s)) { handle.destroy(); return; }
      s.editor = handle;
      setStatus(s, null);
    } catch (error) {
      if (isCurrent(s)) setStatus(s, errorKey(error, 'load'));
    } finally {
      if (isCurrent(s)) { s.busy = false; controls(); }
    }
  }

  function redirectToSession() {
    if (!session) return false;
    notify(t('drawioFinishFirst'));
    editor.revealInlineDiagram();
    close.focus({ preventScroll: true });
    return true;
  }

  save.addEventListener('click', () => void run('save', saveNow));
  close.addEventListener('click', () => void closeInline());

  // Save / Don't save / Cancel popup when the canvas differs from the file.
  async function closeInline() {
    const s = session;
    if (!s?.editor) { end(s); return; }
    await guardedClose({
      isBusy: () => s.busy || s.closing,
      isDirty: async () => await s.editor.serialize() !== s.diagram.content,
      ask: async () => {
        s.closing = true;
        try { return await askUnsavedChanges(document.getElementById('unsavedDialog'), { name: s.path }); }
        finally { s.closing = false; }
      },
      save: async () => {
        let saved = false;
        await run('save', async (current) => { await saveNow(current); saved = true; });
        return saved;
      },
      close: () => end(s),
      isCurrent: () => isCurrent(s),
    });
    if (isCurrent(s)) close.focus({ preventScroll: true });
  }
  copy.addEventListener('click', () => void run('export', async (s) => {
    const content = await s.editor.serialize();
    if (isCurrent(s)) downloadDiagramBlob(panel,
      new Blob([content], { type: s.format === 'drawio' ? 'application/xml' : 'application/json' }),
      s.path.split('/').at(-1));
  }));
  reveal.addEventListener('click', () => editor.revealInlineDiagram());
  fullscreen.addEventListener('click', () => setFullscreen(!panel.classList.contains('diagram-fullscreen')));
  panel.addEventListener('keydown', (event) => {
    // Escape inside the canvas belongs to the drawing engine (deselect, close menus).
    if (event.key === 'Escape' && panel.classList.contains('diagram-fullscreen') && !host.contains(event.target)) {
      event.preventDefault();
      setFullscreen(false);
      fullscreen.focus();
    }
  });
  panel.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      void run('save', saveNow);
    }
  }, true);
  window.addEventListener('beforeunload', (event) => {
    if (session?.editor) { event.preventDefault(); event.returnValue = ''; }
  });
  return {
    open, update, redirectToSession,
    get active() { return Boolean(session); },
    refreshLanguage() { if (session) setStatus(session, session.status); },
  };
}
