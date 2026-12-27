import { t } from '../i18n.js';
import { decodeWikiTarget } from '../utils.js';
import { decodeDiagramLink, diagramFormat } from './paths.js';
import { loadDiagramEngine } from './engines.js';
import { extractExcalidrawDrawing } from './excalidrawMarkdown.js';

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

async function previewData(engine, content) {
  const png = await engine.preview(content);
  if (png.type !== 'image/png' || png.size > 8 * 1024 * 1024) throw new Error('invalid');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', reject, { once: true });
    reader.readAsDataURL(png);
  });
}

export function createDiagramPreviewLoader(read, isCurrent) {
  return queuePreviews(async (path) => {
    const engine = await loadDiagramEngine(diagramFormat(path));
    if (!isCurrent()) return null;
    const { content } = await read(path);
    return isCurrent() ? previewData(engine, content) : null;
  }, isCurrent);
}

export function createExcalidrawMarkdownPreviewLoader(readNote, isCurrent) {
  return queuePreviews(async (path) => {
    const { content } = await readNote(path);
    if (!isCurrent()) return null;
    const drawing = extractExcalidrawDrawing(content);
    if (!drawing || drawing.message) return drawing;
    try {
      const engine = await loadDiagramEngine('excalidraw');
      return isCurrent() ? { data: await previewData(engine, drawing.json) } : null;
    } catch {
      return { message: 'diagramPreviewUnavailable' };
    }
  }, isCurrent);
}

function previewImage(link, data, onResize) {
  const image = link.ownerDocument.createElement('img');
  image.alt = `${t('diagramPreview')}: ${link.textContent}`;
  image.addEventListener('load', onResize, { once: true });
  image.src = data;
  return image;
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
      status.replaceWith(previewImage(link, data, onResize));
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
      const preview = result.data
        ? previewImage(link, result.data, onResize) : embed.ownerDocument.createElement('span');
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
