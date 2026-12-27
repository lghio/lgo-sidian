import { t } from '../i18n.js';
import { decodeDiagramLink, diagramFormat } from './paths.js';
import { loadDiagramEngine } from './engines.js';

// Serialize the heavier rasterization work and share in-flight requests within
// a single Markdown render / Live Preview context.
export function createDiagramPreviewLoader(read, isCurrent) {
  const cache = new Map();
  let queue = Promise.resolve();
  return (path) => {
    if (cache.has(path)) return cache.get(path);
    if (cache.size >= 12) return Promise.reject(new Error('limit'));
    const result = queue.then(async () => {
      if (!isCurrent()) return null;
      const engine = await loadDiagramEngine(diagramFormat(path));
      if (!isCurrent()) return null;
      const { content } = await read(path);
      if (!isCurrent()) return null;
      const png = await engine.preview(content);
      if (png.type !== 'image/png' || png.size > 8 * 1024 * 1024) throw new Error('invalid');
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => resolve(reader.result), { once: true });
        reader.addEventListener('error', reject, { once: true });
        reader.readAsDataURL(png);
      });
    });
    cache.set(path, result);
    queue = result.catch(() => {});
    return result;
  };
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
      const image = doc.createElement('img');
      image.alt = `${t('diagramPreview')}: ${link.textContent}`;
      image.addEventListener('load', onResize, { once: true });
      image.src = data;
      status.replaceWith(image);
    }).catch((error) => {
      if (!figure.isConnected || !isCurrent()) return;
      status.textContent = t(error?.code === 'diagram_not_found' || error?.message === 'diagram_not_found'
        ? 'diagramMissing' : 'diagramPreviewUnavailable');
      onResize();
    });
  }
}
