import { t } from './i18n.js';

const types = new Map([
  ['pdf', 'application/pdf'], ['png', 'image/png'], ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'], ['webp', 'image/webp'], ['gif', 'image/gif'], ['bmp', 'image/bmp'],
  ['svg', 'image/svg+xml'],
]);

export function attachmentMime(path) {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1].toLowerCase();
  return types.get(extension);
}

export function matchesAttachment(path, filter) {
  const normalized = (value) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const name = normalized(path);
  return normalized(filter).trim().split(/\s+/).every((term) => {
    if (term === '.md' || (term.startsWith('.') && types.has(term.slice(1)))) {
      return name.endsWith(term);
    }
    return name.includes(term);
  });
}

export function initAttachmentViewer({ title, body, status, controls, previous, next, pageNumber, read }) {
  let active;
  const current = (view) => active === view;
  const setStatus = (key) => { status.textContent = key ? t(key) : ''; };

  function dispose() {
    const view = active;
    active = undefined;
    if (!view) return;
    view.abort.abort();
    view.render?.cancel();
    void view.pdf?.destroy().catch(() => console.warn('Could not shut down the PDF viewer.'));
    body.replaceChildren();
    if (view.url) URL.revokeObjectURL(view.url);
  }

  async function renderPage(view, number) {
    if (!current(view) || number < 1 || number > view.document.numPages) return;
    previous.disabled = next.disabled = true;
    try {
      const page = await view.document.getPage(number);
      if (!current(view)) return;
      const base = page.getViewport({ scale: 1 });
      const fit = Math.min(1.75, Math.max(100, body.clientWidth - 24) / base.width);
      const scale = Math.min(fit * (window.devicePixelRatio || 1),
        Math.sqrt(8_000_000 / (base.width * base.height)), 4096 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = `${Math.ceil(base.width * fit)}px`;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${t('attachmentPage')} ${number}`);
      view.render = page.render({ canvas, viewport, annotationMode: 0 });
      await view.render.promise;
      if (!current(view)) return;
      view.render = undefined;
      view.page = number;
      body.replaceChildren(canvas);
      body.scrollTop = 0;
      pageNumber.textContent = `${number} / ${view.document.numPages}`;
      previous.disabled = number <= 1;
      next.disabled = number >= view.document.numPages;
      controls.hidden = false;
      setStatus();
    } catch {
      if (current(view)) {
        previous.disabled = view.page <= 1;
        next.disabled = view.page >= view.document.numPages;
        setStatus('attachmentPreviewError');
      }
    }
  }

  previous.addEventListener('click', () => { if (active?.document) void renderPage(active, active.page - 1); });
  next.addEventListener('click', () => { if (active?.document) void renderPage(active, active.page + 1); });

  // Page demandée par un résultat de recherche PDF, consommée au prochain chargement du fichier.
  let pendingPage;

  return {
    close: dispose,
    snapshot: () => ({ page: active?.page ?? 1, top: body.scrollTop, left: body.scrollLeft }),
    /** Affiche la page `page` du PDF `path`, tout de suite s'il est déjà ouvert, sinon à son ouverture. */
    requestPage(path, page) {
      if (!Number.isInteger(page) || page < 1) return;
      if (active?.path === path && active.document) {
        pendingPage = undefined;
        void renderPage(active, Math.min(active.document.numPages, page));
        return;
      }
      pendingPage = { path, page };
    },
    async open(path, root, { snapshot, focus = true } = {}) {
      dispose();
      const view = { abort: new AbortController(), page: 1, path };
      active = view;
      title.textContent = path;
      controls.hidden = true;
      setStatus('attachmentLoading');
      if (focus) title.focus();
      try {
        const { type, bytes } = await read(path, root, view.abort.signal);
        if (!current(view)) return;
        if (type !== 'application/pdf') {
          view.url = URL.createObjectURL(new Blob([bytes], { type }));
          const img = document.createElement('img');
          img.alt = path.split('/').pop();
          img.src = view.url;
          await img.decode();
          if (!current(view)) return;
          body.replaceChildren(img);
          body.scrollTop = snapshot?.top ?? 0;
          body.scrollLeft = snapshot?.left ?? 0;
          setStatus();
          return;
        }
        const { loadPdf } = await import('./pdfPreview.js');
        if (!current(view)) return;
        view.pdf = loadPdf(bytes);
        view.document = await view.pdf.promise;
        if (current(view)) {
          const requested = pendingPage?.path === path ? pendingPage.page : undefined;
          pendingPage = undefined;
          await renderPage(view, Math.min(view.document.numPages, requested ?? snapshot?.page ?? 1));
          if (current(view) && !requested) {
            body.scrollTop = snapshot?.top ?? 0;
            body.scrollLeft = snapshot?.left ?? 0;
          }
        }
      } catch (error) {
        if (current(view)) {
          const code = error?.message || error;
          setStatus(code === 'attachment_too_large' ? 'attachmentTooLarge'
            : error?.name === 'PasswordException' ? 'attachmentPassword'
              : 'attachmentPreviewError');
        }
      }
    },
  };
}
