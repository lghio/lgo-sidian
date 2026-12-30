// Blocs ```img-gallery``` compatibles avec le plugin Obsidian
// lucaorio/obsidian-image-gallery. Les fonctions pures (paramètres, tri) sont
// testées ; l'hydratation construit le DOM via createElement/textContent et
// charge les images via readAttachment → URL blob (révoquées au remplacement).

import { t } from './i18n.js';

export const GALLERY_DEFAULTS = Object.freeze({
  path: undefined,
  type: 'horizontal',
  gutter: 8,
  radius: 0,
  sortby: 'ctime',
  sort: 'desc',
  height: 260,
  columns: 3,
  mobile: 1,
});

const NUMERIC_RANGES = {
  gutter: [0, 100],
  radius: [0, 200],
  height: [40, 1200],
  columns: [1, 12],
  mobile: [1, 12],
};
const ENUMS = {
  type: ['horizontal', 'vertical'],
  sortby: ['ctime', 'mtime', 'name'],
  sort: ['desc', 'asc'],
};
const MAX_CONCURRENT_LOADS = 4;

/** Normalise un dossier : trim, `\` → `/`, sans `/` initial ni final. */
export function normalizeGalleryPath(value) {
  return String(value ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function unquote(value) {
  const match = /^(["'])(.*)\1$/.exec(value);
  return match ? match[2] : value;
}

// Modèles Templater laissés tels quels dans une note : seul `tp.file.folder(...)`
// est résolu, relativement à la note qui contient le bloc.
const TEMPLATER_FOLDER = /<%[-_]?\s*tp\.file\.folder\(\s*(true|false)?\s*\)\s*[-_]?%>/g;

/** Remplace `<% tp.file.folder(true) %>` (chemin) et `<% tp.file.folder() %>` (nom). */
export function resolveTemplaterPath(value, notePath) {
  if (notePath === undefined || notePath === null) return value;
  const parts = normalizeGalleryPath(notePath).split('/');
  parts.pop();
  const folder = parts.join('/');
  return String(value).replace(TEMPLATER_FOLDER, (_, absolute) =>
    (absolute === 'true' ? folder : parts[parts.length - 1] ?? ''));
}

/** Lit les lignes `clé: valeur` d'un bloc ; valeurs invalides → défaut. */
export function parseGallerySettings(src, { notePath } = {}) {
  const settings = { ...GALLERY_DEFAULTS };
  for (const line of String(src ?? '').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z]+)\s*:(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = unquote(match[2].trim());
    if (key === 'path') {
      const resolved = resolveTemplaterPath(value, notePath);
      settings.path = resolved ? normalizeGalleryPath(resolved) : undefined;
    } else if (key in ENUMS) {
      const choice = value.toLowerCase();
      if (ENUMS[key].includes(choice)) settings[key] = choice;
    } else if (key in NUMERIC_RANGES) {
      const number = /^\d+(?:px)?$/i.test(value) ? Number.parseInt(value, 10) : Number.NaN;
      const [min, max] = NUMERIC_RANGES[key];
      if (Number.isFinite(number)) settings[key] = Math.min(max, Math.max(min, number));
    }
  }
  return settings;
}

function timestamp(value) {
  const time = Date.parse(value ?? '');
  return Number.isNaN(time) ? 0 : time;
}

/** Copie triée selon `sortby` (ctime | mtime | name) et `sort` (desc | asc). */
export function sortGalleryImages(images, settings = GALLERY_DEFAULTS) {
  const sortby = settings.sortby ?? GALLERY_DEFAULTS.sortby;
  const direction = (settings.sort ?? GALLERY_DEFAULTS.sort) === 'asc' ? 1 : -1;
  const key = (image) => {
    if (sortby === 'name') return String(image.name ?? '').toUpperCase();
    return timestamp(sortby === 'mtime' ? image.modifiedAt : image.createdAt ?? image.modifiedAt);
  };
  const fallback = (a, b) => String(a.relativePath ?? '').localeCompare(String(b.relativePath ?? ''));
  return [...(Array.isArray(images) ? images : [])].sort((a, b) => {
    const left = key(a);
    const right = key(b);
    if (left < right) return -direction;
    if (left > right) return direction;
    return fallback(a, b);
  });
}

/** Clé i18n d'erreur pour un échec de listage. */
export function galleryErrorKey(error) {
  const code = String(error?.code || error?.message || error || '');
  if (code.includes('gallery_folder_not_found')) return 'galleryFolderNotFound';
  if (code.includes('invalid_gallery_folder')) return 'galleryInvalidFolder';
  return 'galleryUnavailable';
}

function renderMessage(container, key, doc) {
  const box = doc.createElement('div');
  box.className = key === 'galleryLoading' ? 'img-gallery-status' : 'img-gallery-error';
  box.textContent = t(key);
  container.replaceChildren(box);
}

/**
 * Construit la grille (sans charger les images). Retourne les entrées à charger
 * `{ image, figure, img }`. Le nombre de colonnes mobile est appliqué par le CSS
 * (`--img-gallery-mobile` sous 700 px), comme le paramètre `mobile` du plugin.
 */
export function renderGalleryLayout(container, settings, images, { onOpen, doc = document } = {}) {
  const grid = doc.createElement('div');
  grid.className = `img-gallery img-gallery-${settings.type}`;
  const gutter = `${settings.gutter}px`;
  const radius = `${settings.radius}px`;
  if (settings.type === 'vertical') {
    grid.style.setProperty('--img-gallery-columns', String(settings.columns));
    grid.style.setProperty('--img-gallery-mobile', String(settings.mobile));
    grid.style.columnGap = gutter;
  } else {
    grid.style.marginRight = `-${gutter}`;
  }
  const entries = [];
  for (const image of images) {
    const figure = doc.createElement('figure');
    figure.className = 'img-gallery-item is-loading';
    if (settings.type === 'vertical') {
      figure.style.marginBottom = gutter;
    } else {
      figure.style.margin = `0 ${gutter} ${gutter} 0`;
      figure.style.height = `${settings.height}px`;
      figure.style.borderRadius = radius;
    }
    const img = doc.createElement('img');
    img.alt = image.name ?? '';
    img.title = image.relativePath ?? '';
    img.decoding = 'async';
    if (settings.type === 'vertical') img.style.borderRadius = radius;
    figure.tabIndex = 0;
    figure.setAttribute('role', 'button');
    figure.setAttribute('aria-label', image.name ?? '');
    const open = () => onOpen?.(image, figure.__galleryBlob);
    figure.addEventListener('click', open);
    figure.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    figure.appendChild(img);
    grid.appendChild(figure);
    entries.push({ image, figure, img });
  }
  container.replaceChildren(grid);
  return entries;
}

/** Révoque les URL blob d'une galerie (remplacée, détruite ou rafraîchie). */
export function releaseGallery(container) {
  for (const url of container?.__galleryUrls ?? []) URL.revokeObjectURL(url);
  if (container) {
    container.__galleryUrls = [];
    container.__galleryToken = (container.__galleryToken || 0) + 1;
    container.__galleryObserver?.disconnect();
    container.__galleryObserver = undefined;
  }
}

/**
 * Hydrateur partagé par l'aperçu et le Live Preview.
 * `listImages(folder)` et `readImage(path)` sont injectés ; `isCurrent()` (par appel ou
 * par défaut) écarte les résultats d'une note ou d'un vault qui n'est plus affiché.
 */
export function createGalleryHydrator({
  listImages, readImage, isCurrent: defaultIsCurrent = () => true, isEnabled = () => true, onOpen,
}) {
  const live = new Set();
  const sources = new WeakMap();
  const queue = [];
  let running = 0;

  // Ne libère que les galeries déjà insérées puis retirées du DOM : un widget
  // CodeMirror est hydraté avant son insertion (toDOM), il ne doit pas être balayé.
  function sweep() {
    for (const container of live) {
      if (container.isConnected) container.__galleryAttached = true;
      else if (container.__galleryAttached) {
        releaseGallery(container);
        live.delete(container);
      }
    }
  }

  function pump() {
    while (running < MAX_CONCURRENT_LOADS && queue.length) {
      const job = queue.shift();
      if (!job.valid() || !job.isCurrent()) continue;
      running += 1;
      void load(job).finally(() => {
        running -= 1;
        pump();
      });
    }
  }

  async function load({ container, token, entry, valid, isCurrent }) {
    try {
      const { type, bytes } = await readImage(entry.image.relativePath);
      if (!valid() || !isCurrent()) return;
      const blob = new Blob([bytes], { type });
      const url = URL.createObjectURL(blob);
      container.__galleryUrls.push(url);
      entry.figure.__galleryBlob = blob;
      entry.img.src = url;
      entry.figure.classList.remove('is-loading');
    } catch {
      if (valid() && isCurrent()) {
        entry.figure.classList.remove('is-loading');
        entry.figure.classList.add('is-broken');
      }
    }
  }

  async function hydrateBlock(container, source, isCurrent = defaultIsCurrent, notePath) {
    if (!isEnabled() || !isCurrent()) return;
    sweep();
    releaseGallery(container);
    live.add(container);
    if (container.isConnected) container.__galleryAttached = true;
    const token = container.__galleryToken;
    const valid = () => isEnabled() && container.__galleryToken === token && container.isConnected;
    const settings = parseGallerySettings(source, { notePath });
    const doc = container.ownerDocument || document;
    if (settings.path === undefined) {
      renderMessage(container, 'galleryMissingPath', doc);
      return;
    }
    renderMessage(container, 'galleryLoading', doc);
    let images;
    try {
      images = await listImages(settings.path);
    } catch (error) {
      if (valid() && isCurrent()) renderMessage(container, galleryErrorKey(error), doc);
      return;
    }
    if (!valid() || !isCurrent()) return;
    container.__galleryAttached = true;
    if (!Array.isArray(images) || !images.length) {
      renderMessage(container, 'galleryNoImages', doc);
      return;
    }
    const entries = renderGalleryLayout(container, settings, sortGalleryImages(images, settings), {
      onOpen: (...args) => { if (valid()) onOpen?.(...args); }, doc,
    });
    const enqueue = (entry) => {
      if (entry.queued) return;
      entry.queued = true;
      queue.push({ container, token, entry, valid, isCurrent });
      pump();
    };
    const Observer = doc.defaultView?.IntersectionObserver;
    if (typeof Observer === 'function') {
      const byFigure = new Map(entries.map((entry) => [entry.figure, entry]));
      const observer = new Observer((records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          observer.unobserve(record.target);
          enqueue(byFigure.get(record.target));
        }
      }, { rootMargin: '400px 0px' });
      container.__galleryObserver = observer;
      for (const entry of entries) observer.observe(entry.figure);
    } else {
      entries.forEach(enqueue);
    }
  }

  function hydrate(rootEl, isCurrent = defaultIsCurrent, notePath) {
    sweep();
    if (!rootEl || !isEnabled()) return;
    for (const code of rootEl.querySelectorAll('pre > code.language-img-gallery')) {
      const pre = code.parentElement;
      const container = (rootEl.ownerDocument || document).createElement('div');
      container.className = 'img-gallery-block';
      sources.set(container, pre);
      pre.replaceWith(container);
      void hydrateBlock(container, code.textContent || '', isCurrent, notePath);
    }
  }

  function release(container) {
    releaseGallery(container);
    live.delete(container);
  }

  function restore(rootEl) {
    for (const container of rootEl.querySelectorAll('.img-gallery-block')) {
      const pre = sources.get(container);
      if (!pre) continue;
      release(container);
      container.replaceWith(pre);
      sources.delete(container);
    }
  }

  return { hydrate, hydrateBlock, release, restore, sweep };
}

/**
 * Visionneuse légère : `<dialog>` fermé par Échap ou clic, nom de l'image et
 * bouton « Ouvrir le fichier ». L'URL blob propre au dialogue est révoquée à la fermeture.
 */
export function initGalleryLightbox({ dialog, title, image, openButton, closeButton, onOpenFile }) {
  let current;
  let url;
  const cleanup = () => {
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    image.removeAttribute('src');
    current = undefined;
  };
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target === image) dialog.close();
  });
  closeButton?.addEventListener('click', () => dialog.close());
  openButton.addEventListener('click', () => {
    const path = current?.relativePath;
    dialog.close();
    if (path) onOpenFile(path);
  });
  return {
    open(entry, blob) {
      if (dialog.open) dialog.close();
      cleanup();
      current = entry;
      title.textContent = entry.relativePath ?? entry.name ?? '';
      image.alt = entry.name ?? '';
      if (blob) {
        url = URL.createObjectURL(blob);
        image.src = url;
      }
      dialog.showModal();
      openButton.focus();
    },
  };
}
