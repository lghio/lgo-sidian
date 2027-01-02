import { attachmentMime } from './attachments.js';
import { sortSidebarEntries } from './sidebarControls.js';
import { canThumbnail, createThumbnailLoader, THUMBNAIL_MAX_BYTES, thumbnailKey } from './thumbnails.js';

const DEFAULT_SORT = 'date-desc';
const DEFAULT_SIZE = 'medium';
const SORT_KEY = 'vaultGallery.sort';
const SIZE_KEY = 'vaultGallery.size';
const SIZES = ['small', 'medium', 'large'];
const isImage = (file) => attachmentMime(file.relativePath)?.startsWith('image/');
const fileName = (file) => file.name || file.relativePath.split('/').at(-1);
const searchKey = (value) => value.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
const extension = (path) => String(path).split('.').at(-1)?.toLowerCase() ?? '';
const formatMatches = (path, format) => !format || format === 'all' ||
  (format === 'jpg' ? ['jpg', 'jpeg'].includes(extension(path)) : extension(path) === format);

export function galleryResults(images, filter, order, folder = '', format = 'all') {
  const query = searchKey(filter.trim());
  const [sort, direction] = order.split('-');
  const reversed = sort === 'date' ? direction === 'asc' : direction === 'desc';
  return sortSidebarEntries(images.filter((file) =>
    (!folder || file.relativePath.startsWith(`${folder}/`)) &&
    formatMatches(file.relativePath, format) &&
    (!query || searchKey(file.relativePath).includes(query) || searchKey(fileName(file)).includes(query))),
  sort, reversed, fileName);
}

function sameCatalog(left, right) {
  return left.length === right.length && left.every((file, index) => {
    const other = right[index];
    return file.relativePath === other.relativePath && file.name === other.name &&
      file.modifiedAt === other.modifiedAt && file.sizeBytes === other.sizeBytes;
  });
}

function localPreference(key, allowed, fallback) {
  try {
    const value = localStorage.getItem(key);
    return allowed.includes(value) ? value : fallback;
  } catch { return fallback; }
}

function savePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* local preference is best-effort */ }
}

export function createVaultGallery({
  $, t, getLanguage, readAttachment, canOpen, onReveal, onCopyPath, onMove, onRefresh,
}) {
  const panel = $('gallery-panel');
  const grid = $('vaultGalleryGrid');
  const controls = $('vaultGalleryControls');
  const filter = $('vaultGalleryFilter');
  const sort = $('vaultGallerySort');
  const folder = $('vaultGalleryFolder');
  const format = $('vaultGalleryFormat');
  const size = $('vaultGallerySize');
  const count = $('vaultGalleryCount');
  const status = $('vaultGalleryStatus');
  const dialog = $('vaultGalleryLightbox');
  const title = $('vaultGalleryLightboxTitle');
  const imageStatus = $('vaultGalleryImageStatus');
  const original = $('vaultGalleryOriginal');
  const previous = $('vaultGalleryPrevious');
  const next = $('vaultGalleryNext');
  const position = $('vaultGalleryPosition');
  const zoom = $('vaultGalleryZoom');
  const revealButton = $('vaultGalleryReveal');
  const copyButton = $('vaultGalleryCopyPath');
  const moveButton = $('vaultGalleryMove');
  let context;
  let images = [];
  let results = [];
  let liveKeys = new Set();
  let cards = new Map();
  let scrollTop = 0;
  let thumbnailRequests;
  let originalRequest;
  let originalUrl;
  let selected;
  let opener;
  let imageMessage;
  let zoomed = false;
  let needsRender = false;
  sort.value = localPreference(SORT_KEY, ['date-desc', 'date-asc', 'name-asc', 'name-desc'], DEFAULT_SORT);
  size.value = localPreference(SIZE_KEY, SIZES, DEFAULT_SIZE);
  grid.dataset.size = size.value;

  const thumbnails = createThumbnailLoader({
    observerRoot: panel,
    getScope: () => context.vaultEpoch,
    load: async ({ path, rootPath, key }) => {
      const { signal } = thumbnailRequests;
      const { type, bytes } = await readAttachment(path, rootPath, signal);
      return !signal.aborted && liveKeys.has(key) && bytes.byteLength <= THUMBNAIL_MAX_BYTES &&
        type.startsWith('image/') ? new Blob([bytes], { type }) : null;
    },
  });

  function message(node, key) {
    node.hidden = !key;
    node.textContent = key ? t(key) : '';
  }

  function describeResults() {
    const ready = Boolean(context.rootPath) && context.status === 'ready';
    const number = new Intl.NumberFormat(getLanguage());
    controls.hidden = count.hidden = !ready;
    count.textContent = ready ? t('vaultGalleryCount')
      .replace('{shown}', number.format(results.length)).replace('{total}', number.format(images.length)) : '';
    message(status, !context.rootPath ? 'vaultGalleryNoVault'
      : context.status === 'error' ? 'attachmentListError'
      : !ready ? 'imageLoadingList'
      : !images.length ? 'imageEmptyView' : !results.length ? 'imageNoMatch' : '');
  }

  function render() {
    const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.path : null;
    const previousCards = cards;
    cards = new Map();
    results = galleryResults(images, filter.value, sort.value, folder.value, format.value);
    const fragment = document.createDocumentFragment();
    const retained = new Set();
    const removed = [];
    for (const file of results) {
      const path = file.relativePath;
      const key = thumbnailKey(file);
      let button = previousCards.get(path);
      let entry = button?.__galleryEntry;
      if (!entry) {
        const item = document.createElement('li');
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'vault-gallery-card';
        const thumb = document.createElement('span');
        thumb.className = 'vault-gallery-thumb';
        thumb.setAttribute('aria-hidden', 'true');
        thumb.textContent = '▧';
        const name = document.createElement('strong');
        const folderLabel = document.createElement('span');
        folderLabel.className = 'vault-gallery-folder';
        button.append(thumb, name, folderLabel);
        item.append(button);
        entry = { item, thumb, name, folderLabel, key: null };
        button.__galleryEntry = entry;
      }
      retained.add(button);
      button.title = button.dataset.path = path;
      button.setAttribute('aria-haspopup', 'dialog');
      entry.name.textContent = fileName(file);
      const slash = path.lastIndexOf('/');
      if (slash < 0) entry.folderLabel.dataset.galleryRoot = '';
      else delete entry.folderLabel.dataset.galleryRoot;
      entry.folderLabel.textContent = slash < 0 ? t('vaultGalleryRoot') : path.slice(0, slash);
      if (entry.key !== key) {
        thumbnails.attach(entry.thumb, canThumbnail({ ...file, kind: 'attachment' })
          ? { key, path, rootPath: context.rootPath } : null);
        entry.key = key;
      }
      cards.set(path, button);
      fragment.append(entry.item);
    }
    for (const button of previousCards.values()) {
      if (!retained.has(button)) removed.push(button.__galleryEntry.item);
    }
    grid.replaceChildren(fragment);
    for (const item of removed) thumbnails.detach(item);
    thumbnails.prune(liveKeys);
    describeResults();
    panel.scrollTop = scrollTop;
    if (focused) (cards.get(focused) ?? (controls.hidden ? panel.querySelector('h2') : filter)).focus({ preventScroll: true });

    if (dialog.open && selected) {
      const index = selectedIndex();
      if (index < 0) close(true);
      else if (thumbnailKey(selected) !== thumbnailKey(results[index])) void showOriginal(results[index]);
      else describeOriginal(index);
    }
  }

  function clearOriginal() {
    originalRequest?.abort();
    originalRequest = undefined;
    original.replaceChildren();
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    originalUrl = undefined;
    zoomed = false;
    zoom.textContent = t('vaultGalleryZoom100');
    original.classList.remove('is-zoomed');
  }

  const selectedIndex = () => results.findIndex((file) => file.relativePath === selected?.relativePath);

  function describeOriginal(index) {
    const number = new Intl.NumberFormat(getLanguage());
    position.textContent = `${number.format(index + 1)} / ${number.format(results.length)}`;
    previous.setAttribute('aria-disabled', String(index <= 0));
    next.setAttribute('aria-disabled', String(index >= results.length - 1));
  }

  function setImageMessage(key) {
    imageMessage = key;
    message(imageStatus, key);
  }

  async function showOriginal(file) {
    clearOriginal();
    selected = file;
    title.textContent = file.relativePath;
    describeOriginal(selectedIndex());
    setImageMessage('vaultGalleryImageLoading');
    const request = originalRequest = new AbortController();
    const current = () => dialog.open && originalRequest === request;
    try {
      const { bytes, type } = await readAttachment(file.relativePath, context.rootPath, request.signal);
      if (!current()) return;
      const image = document.createElement('img');
      image.alt = fileName(file);
      image.hidden = true;
      image.addEventListener('load', () => {
        if (!current()) return;
        image.hidden = false;
        setImageMessage();
      }, { once: true });
      image.addEventListener('error', () => {
        if (!current()) return;
        clearOriginal();
        setImageMessage('vaultGalleryImageError');
      }, { once: true });
      originalUrl = URL.createObjectURL(new Blob([bytes], { type }));
      image.src = originalUrl;
      original.append(image);
    } catch {
      if (current()) setImageMessage('vaultGalleryImageError');
    }
  }

  function close(restoreFocus) {
    if (dialog.open) dialog.close();
    clearOriginal();
    if (restoreFocus && opener) {
      (cards.get(opener) ?? (controls.hidden ? panel.querySelector('h2') : filter)).focus({ preventScroll: true });
    }
    selected = opener = undefined;
  }

  function populateFolders() {
    const current = folder.value;
    const paths = new Set();
    for (const file of images) {
      const parts = file.relativePath.split('/');
      parts.pop();
      for (let i = 1; i <= parts.length; i += 1) paths.add(parts.slice(0, i).join('/'));
    }
    const options = [new Option(t('vaultGalleryFolderAll'), ''), ...[...paths].sort((a, b) => a.localeCompare(b))
      .map((path) => new Option(path, path))];
    folder.replaceChildren(...options);
    folder.value = paths.has(current) ? current : '';
  }

  function setContext(value) {
    const old = context;
    const changedVault = old?.vaultEpoch !== value.vaultEpoch || old?.rootPath !== value.rootPath;
    const leaving = old?.visible && !value.visible;
    if (changedVault) {
      close(false);
      const oldItems = [...grid.children];
      grid.replaceChildren();
      for (const item of oldItems) thumbnails.detach(item);
      thumbnails.reset();
      cards.clear();
      results = images = [];
      liveKeys.clear();
      thumbnailRequests?.abort();
      thumbnailRequests = new AbortController();
      needsRender = false;
    } else if (leaving) {
      close(false);
      thumbnails.detach(grid, { preserve: true });
    }
    context = value;
    if (changedVault) {
      filter.value = '';
      folder.value = '';
      format.value = 'all';
      scrollTop = 0;
    }
    if (changedVault || !old?.visible || !value.visible || old.status !== value.status || old.files !== value.files) {
      const next = value.rootPath && value.status === 'ready' ? value.files.filter(isImage) : [];
      const catalogChanged = !sameCatalog(images, next);
      images = next;
      liveKeys = new Set(images.map(thumbnailKey));
      if (catalogChanged) {
        populateFolders();
        if (value.visible) render();
        else needsRender = true;
      } else describeResults();
    }
    if (!value.visible) return;
    if (changedVault || !old?.visible) {
      if (!thumbnailRequests) thumbnailRequests = new AbortController();
      if (needsRender) {
        needsRender = false;
        render();
      } else if (!changedVault) {
        thumbnails.resume(grid);
      }
      if (!old?.visible && !changedVault) {
        requestAnimationFrame(() => {
          if (context?.visible) panel.scrollTop = scrollTop;
        });
      }
      if (value.rootPath && !old?.visible) onRefresh?.();
    }
  }

  function step(delta) {
    const file = results[selectedIndex() + delta];
    if (file) void showOriginal(file);
  }

  grid.addEventListener('click', (event) => {
    const path = event.target.closest('button[data-path]')?.dataset.path;
    if (!path || !context.visible || !canOpen()) return;
    const file = results.find((item) => item.relativePath === path);
    if (!file) return;
    opener = path;
    void showInDialog(file);
  });
  function showInDialog(file) {
    // Set the accessible name before the browser focuses the modal.
    title.textContent = file.relativePath;
    dialog.showModal();
    return showOriginal(file);
  }
  filter.addEventListener('input', () => { scrollTop = 0; render(); });
  sort.addEventListener('change', () => { savePreference(SORT_KEY, sort.value); scrollTop = 0; render(); });
  folder.addEventListener('change', () => { scrollTop = 0; render(); });
  format.addEventListener('change', () => { scrollTop = 0; render(); });
  size.addEventListener('change', () => {
    if (!SIZES.includes(size.value)) size.value = DEFAULT_SIZE;
    grid.dataset.size = size.value;
    savePreference(SIZE_KEY, size.value);
  });
  panel.addEventListener('scroll', () => {
    if (context?.visible && !panel.hidden) scrollTop = panel.scrollTop;
  }, { passive: true });
  $('vaultGalleryClose').addEventListener('click', () => close(true));
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close(true);
  });
  previous.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  zoom.addEventListener('click', () => {
    zoomed = !zoomed;
    original.classList.toggle('is-zoomed', zoomed);
    zoom.textContent = t(zoomed ? 'vaultGalleryZoomFit' : 'vaultGalleryZoom100');
  });
  revealButton.addEventListener('click', () => {
    const path = selected?.relativePath;
    close(true);
    if (path) onReveal?.(path);
  });
  copyButton.addEventListener('click', () => {
    const path = selected?.relativePath;
    close(true);
    if (path) onCopyPath?.(path);
  });
  moveButton.addEventListener('click', () => {
    const path = selected?.relativePath;
    close(true);
    if (path) onMove?.(path);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  });

  return {
    setContext,
    captureScroll() {
      if (context?.visible && !panel.hidden) scrollTop = panel.scrollTop;
    },
    restoreScroll() { if (context?.visible) panel.scrollTop = scrollTop; },
    refreshLocale() {
      if (!context?.visible) return;
      describeResults();
      if (folder.options.length) folder.options[0].textContent = t('vaultGalleryFolderAll');
      for (const rootLabel of grid.querySelectorAll('[data-gallery-root]')) rootLabel.textContent = t('vaultGalleryRoot');
      if (dialog.open && selected) {
        describeOriginal(selectedIndex());
        setImageMessage(imageMessage);
        zoom.textContent = t(zoomed ? 'vaultGalleryZoomFit' : 'vaultGalleryZoom100');
      }
    },
  };
}
