import { t } from '../i18n.js';
import { decodeWikiTarget } from '../utils.js';
import { decodeDiagramLink, diagramFormat, MAX_DIAGRAM_BYTES } from './paths.js';
import { loadDiagramEngine } from './engines.js';
import { decodeExcalidrawDrawing, extractExcalidrawDrawing, findExcalidrawDrawing } from './excalidrawMarkdown.js';
import { parseExcalidrawNote } from './excalidrawNote.js';

// Serialize the heavier rasterization work and share in-flight requests within
// a single Markdown render / Live Preview context.
function queuePreviews(load, isCurrent) {
  const cache = new Map();
  let queue = Promise.resolve();
  return (path) => {
    if (cache.has(path)) return cache.get(path);
    if (cache.size >= 12) return Promise.reject(new Error('limit'));
    const result = queue.then(() => isCurrent() ? load(path) : null);
    cache.set(path, result);
    queue = result.catch(() => {});
    return result;
  };
}

async function previewData(engine, content, options) {
  const png = await engine.preview(content, options);
  if (png.type !== 'image/png' || png.size > 8 * 1024 * 1024) throw new Error('invalid');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', reject, { once: true });
    reader.readAsDataURL(png);
  });
}

// Shared by preview renders in one web vault session. A watcher refresh can
// rebuild every widget even when the missing diagram itself hasn't changed.
export function cacheMissingDiagramReads(read, now = () => performance.now()) {
  const cooldown = 30_000;
  const entries = new Map();
  return (path) => {
    const previous = entries.get(path);
    if (previous && now() < previous.until) return previous.result;
    entries.delete(path);
    if (entries.size >= 64) entries.delete(entries.keys().next().value);
    const entry = { until: now() + cooldown };
    entry.result = Promise.resolve().then(() => read(path)).then((diagram) => {
      if (entries.get(path) === entry) entries.delete(path);
      return diagram;
    }, (error) => {
      if (entries.get(path) === entry) {
        if (error?.status === 404 && error.code === 'diagram_not_found') {
          // Native files are not tracked by the Markdown/attachment watcher.
          // Retry on a subsequent render after a short cooldown.
          entry.until = now() + cooldown;
        } else {
          entries.delete(path);
        }
      }
      throw error;
    });
    entries.set(path, entry);
    return entry.result;
  };
}

export function createDiagramPreviewLoader(read, isCurrent) {
  return queuePreviews(async (path) => {
    const engine = await loadDiagramEngine(diagramFormat(path));
    if (!isCurrent()) return null;
    const { content } = await read(path);
    return isCurrent() ? previewData(engine, content) : null;
  }, isCurrent);
}

/** `loadFiles(embedded)`: scene files of the note's `Embedded Files` (vault images). */
export function createExcalidrawMarkdownPreviewLoader(readNote, isCurrent, loadFiles = async () => ({})) {
  return queuePreviews(async (path) => {
    const { content } = await readNote(path);
    if (!isCurrent()) return null;
    const drawing = extractExcalidrawDrawing(content);
    if (!drawing || drawing.message) return drawing;
    const embedded = parseExcalidrawNote(content)?.embedded;
    const files = embedded?.size ? await loadFiles(embedded).catch(() => ({})) : {};
    return isCurrent() ? loadExcalidrawPreview(drawing, isCurrent, files) : null;
  }, isCurrent);
}

async function loadExcalidrawPreview(drawing, isCurrent = () => true, files) {
  if (drawing.message) return drawing;
  try {
    const engine = await loadDiagramEngine('excalidraw');
    return isCurrent() ? { data: await previewData(engine, drawing.json, files ? { files } : undefined) } : null;
  } catch {
    return { message: 'diagramPreviewUnavailable' };
  }
}

function previewImage(doc, alt, data, onResize) {
  const image = doc.createElement('img');
  image.alt = alt;
  image.addEventListener('load', onResize, { once: true });
  image.src = data;
  return image;
}

// Only the visual preview receives the projected Markdown. Keep other Markdown
// (including other fences and embeds) in the normal Rust rendering pipeline.
export function prepareExcalidrawNotePreview(content) {
  if (typeof content !== 'string' || content.length > MAX_DIAGRAM_BYTES) return null;
  const source = content.replace(/\r\n?/g, '\n');
  const block = findExcalidrawDrawing(source);
  if (!block || block.message) return null;
  const reserved = new Set(source.match(/lgo-excalidraw-preview-\d+/g));
  let suffix = 0;
  while (reserved.has(`lgo-excalidraw-preview-${suffix}`)) suffix++;
  const marker = `lgo-excalidraw-preview-${suffix}`;
  const markdown = `${source.slice(0, block.from)}\n\n\`\`\`${marker}\n\`\`\`\n\n${source.slice(block.to)}`;
  return { markdown, block, marker };
}

// A detached Live widget can reappear when the cursor moves back out of the
// drawing block. Share rasterization across those instances, not across documents.
const drawingPreviews = new WeakMap();

export function renderExcalidrawDrawingPreview(container, block, isCurrent, onResize = () => {}) {
  const doc = container.ownerDocument;
  const status = doc.createElement('span');
  status.className = 'hint';
  status.textContent = t('diagramPreviewLoading');
  container.append(status);
  const active = () => container.isConnected && isCurrent();
  void Promise.resolve().then(() => {
    if (!active()) return null;
    if (!drawingPreviews.has(block)) drawingPreviews.set(block, loadExcalidrawPreview(decodeExcalidrawDrawing(block)));
    return drawingPreviews.get(block);
  }).then((result) => {
    if (!result || !active()) return;
    if (result.data) {
      status.replaceWith(previewImage(doc, t('diagramPreview'), result.data, () => { if (active()) onResize(); }));
    } else {
      status.textContent = t(result.message);
    }
    onResize();
  });
}

export function hydrateExcalidrawNotePreview(root, prepared, isCurrent, onResize) {
  if (!prepared || !isCurrent()) return;
  const slots = root.querySelectorAll(`:scope > pre > code.language-${prepared.marker}`);
  // Only hydrate our single slot, never a lookalike elsewhere in the Markdown.
  if (slots.length !== 1 || slots[0].textContent.trim()) return;
  const figure = root.ownerDocument.createElement('figure');
  figure.className = 'diagram-embed';
  figure.dataset.diagramHydrated = '';
  slots[0].parentElement.replaceWith(figure);
  renderExcalidrawDrawingPreview(figure, prepared.block, isCurrent, onResize);
}

export function hydrateDiagramPreviews(root, load, isCurrent, onResize = () => {}) {
  for (const figure of root.querySelectorAll('figure.diagram-embed:not([data-diagram-hydrated])')) {
    const link = figure.firstElementChild;
    const path = decodeDiagramLink(link?.getAttribute('href'));
    const doc = figure.ownerDocument;
    const status = doc.createElement('span');
    status.className = 'hint';
    status.textContent = t(path ? 'diagramPreviewLoading' : 'diagramPathInvalid');
    figure.dataset.diagramHydrated = '';
    figure.append(status);
    if (!path) continue;
    void load(path).then((data) => {
      if (!data || !figure.isConnected || !isCurrent()) return;
      status.replaceWith(previewImage(doc, `${t('diagramPreview')}: ${link.textContent}`, data, onResize));
    }).catch((error) => {
      if (!figure.isConnected || !isCurrent()) return;
      status.textContent = t(error?.code === 'diagram_not_found' || error?.message === 'diagram_not_found'
        ? 'diagramMissing' : 'diagramPreviewUnavailable');
      onResize();
    });
  }
}

export function hydrateExcalidrawMarkdownPreviews(root, load, isCurrent, onResize = () => {}) {
  // Reuse the renderer's resolved note link, including sibling/explicit paths.
  // Do not turn a Markdown file into a native diagram path.
  for (const embed of root.querySelectorAll('.note-embed:not([data-diagram-hydrated])')) {
    const link = embed.firstElementChild;
    const path = decodeWikiTarget(link?.getAttribute('href') ?? '');
    if (!/\.excalidraw\.md$/i.test(path ?? '')) continue;
    embed.dataset.diagramHydrated = '';
    void load(path).then((result) => {
      if (!result || !embed.isConnected || !isCurrent()) return;
      const doc = embed.ownerDocument;
      const preview = result.data
        ? previewImage(doc, `${t('diagramPreview')}: ${link.textContent}`, result.data, onResize) : doc.createElement('span');
      if (!result.data) {
        preview.className = 'hint';
        preview.textContent = t(result.message);
      }
      embed.classList.add('diagram-embed');
      embed.replaceChildren(link, preview);
      onResize();
    }).catch(() => { /* Keep the normal note embed if reading failed or the queue is full. */ });
  }
}
