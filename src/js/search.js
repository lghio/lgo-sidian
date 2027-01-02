import { t } from './i18n.js';
import { matchesCommand } from './shortcuts.js';

export const SEARCH_DEBOUNCE_MS = 250;
export const SEARCH_RESULT_LIMIT = 50;

/** Ctrl/Cmd+Maj+F, avec Ctrl/Cmd+K en alias (capturé avant CodeMirror). */
export function isSearchShortcut(event) {
  return matchesCommand(event, 'search');
}

/** Ajoute des segments sans interpréter leur contenu comme du HTML. */
export function appendSnippet(container, segments, documentRef = document) {
  for (const segment of segments || []) {
    if (segment.match) {
      const mark = documentRef.createElement('mark');
      mark.textContent = segment.text;
      container.appendChild(mark);
    } else {
      container.appendChild(documentRef.createTextNode(segment.text));
    }
  }
}

/** Badges d'un résultat : type (PDF/Image), OCR et page PDF. Textes traduits, jamais du HTML. */
export function resultBadges(result) {
  const badges = [];
  if (result?.kind === 'pdf') badges.push({ kind: 'pdf', text: t('searchBadgePdf') });
  else if (result?.kind === 'image') badges.push({ kind: 'image', text: t('searchBadgeImage') });
  if (result?.ocr) badges.push({ kind: 'ocr', text: t('searchBadgeOcr') });
  if (result?.kind === 'pdf' && Number.isInteger(result.page) && result.page > 0) {
    badges.push({ kind: 'page', text: `${t('searchBadgePage')} ${result.page}` });
  }
  return badges;
}

export function initSearch({ searchNotes, reindexVault, onOpen, onOpenAttachment } = {}) {
  const dialog = document.getElementById('searchDialog');
  const button = document.getElementById('searchBtn');
  const input = document.getElementById('searchInput');
  const results = document.getElementById('searchResults');
  const status = document.getElementById('searchStatus');
  const closeButton = document.getElementById('searchCloseBtn');
  const reindexButton = document.getElementById('reindexBtn');
  const ocrStatus = document.getElementById('searchOcrStatus');
  const pdfStatus = document.getElementById('searchPdfStatus');
  if (!dialog || !button || !input || !results || !status || !closeButton || !reindexButton || !ocrStatus || !pdfStatus) {
    return null;
  }

  let generation = 0;
  let timer = null;
  let statusKey = 'searchEmpty';
  let statusDetail = '';
  let ocrKey;
  let pdfKey;

  function setIndexStatus(ocr, pdf) {
    ocrKey = ocr;
    pdfKey = pdf;
    for (const [element, key] of [[ocrStatus, ocr], [pdfStatus, pdf]]) {
      element.hidden = !key;
      element.textContent = key ? t(key) : '';
    }
  }

  function setStatus(key, detail = '') {
    statusKey = key;
    statusDetail = detail;
    status.textContent = detail ? `${detail} · ${t(key)}` : t(key);
  }

  function resultButtons() {
    return [...results.querySelectorAll('button.search-result')];
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  async function openResult(result) {
    try {
      if (result.kind === 'pdf' || result.kind === 'image') {
        dialog.close('attachment');
        const page = result.kind === 'pdf' && Number.isInteger(result.page) ? result.page : undefined;
        await (page ? onOpenAttachment(result.relativePath, { page }) : onOpenAttachment(result.relativePath));
        return;
      }
      await onOpen?.(result.relativePath);
      close();
    } catch {
      setStatus('searchError');
    }
  }

  function renderResults(response) {
    const focusedPath = document.activeElement?.dataset?.path;
    setIndexStatus(
      response.ocrUnavailable ? 'searchOcrUnavailable'
        : response.ocrPending ? 'searchOcrPending'
          : response.ocrFailed ? 'searchOcrFailed' : undefined,
      response.pdfPending ? 'searchPdfPending' : response.pdfFailed ? 'searchPdfFailed' : undefined,
    );
    results.replaceChildren();
    if (!response.results.length) {
      setStatus('searchNoResults');
      return;
    }
    setStatus(response.truncated ? 'searchTruncated' : 'searchResultsCount', String(response.results.length));
    for (const result of response.results) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'search-result';
      item.dataset.path = result.relativePath;

      const title = document.createElement('span');
      title.className = 'search-result-title';
      title.textContent = result.title;
      const path = document.createElement('span');
      path.className = 'search-result-path';
      path.textContent = result.relativePath;
      const snippet = document.createElement('span');
      snippet.className = 'search-result-snippet';
      appendSnippet(snippet, result.snippet);
      const badges = resultBadges(result);
      if (badges.length) {
        const meta = document.createElement('span');
        meta.className = 'search-result-badges';
        for (const badge of badges) {
          const label = document.createElement('span');
          label.className = `search-result-badge search-result-badge-${badge.kind}`;
          label.textContent = badge.text;
          meta.appendChild(label);
        }
        item.append(title, meta, path, snippet);
      } else {
        item.append(title, path, snippet);
      }
      item.addEventListener('click', () => openResult(result));
      item.addEventListener('keydown', (event) => {
        const buttons = resultButtons();
        const index = buttons.indexOf(item);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          buttons[(index + delta + buttons.length) % buttons.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          (event.key === 'Home' ? buttons[0] : buttons[buttons.length - 1])?.focus();
        }
      });
      results.appendChild(item);
    }
    if (focusedPath) (resultButtons().find((button) => button.dataset.path === focusedPath) || input).focus();
  }

  async function runSearch(quiet = false) {
    clearTimeout(timer);
    timer = null;
    // Un minuteur peut s'exécuter avant l'événement `close` natif.
    if (!dialog.open) return;
    const query = input.value.trim();
    const current = ++generation;
    if (!query) {
      results.replaceChildren();
      setStatus('searchEmpty');
      setIndexStatus();
      return;
    }
    if (typeof searchNotes !== 'function') {
      setStatus('searchError');
      return;
    }
    if (!quiet) setStatus('searchLoading');
    try {
      const response = await searchNotes(query, SEARCH_RESULT_LIMIT);
      if (current !== generation || !dialog.open) return;
      renderResults(response);
      if ((response.pdfPending || (response.ocrPending && !response.ocrUnavailable)) && dialog.open) {
        timer = setTimeout(() => runSearch(true), 1500);
      }
    } catch {
      if (current !== generation || !dialog.open) return;
      results.replaceChildren();
      setStatus('searchError');
      setIndexStatus();
    }
  }

  function open() {
    if (!dialog.open && document.querySelector('dialog[open]')) return;
    if (!dialog.open) {
      dialog.returnValue = '';
      dialog.showModal();
    }
    input.focus();
    input.select();
    if (input.value.trim()) runSearch();
  }

  button.addEventListener('click', open);
  closeButton.addEventListener('click', close);
  dialog.addEventListener('close', () => {
    generation += 1;
    clearTimeout(timer);
    if (dialog.returnValue !== 'attachment' && !document.querySelector('dialog[open]')) button.focus();
  });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    generation += 1;
    results.replaceChildren();
    setIndexStatus();
    const query = input.value.trim();
    if (!query) {
      setStatus('searchEmpty');
      return;
    }
    timer = setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (event) => {
    const buttons = resultButtons();
    if (event.key === 'ArrowDown' && buttons.length) {
      event.preventDefault();
      buttons[0].focus();
    } else if (event.key === 'Enter' && buttons.length) {
      event.preventDefault();
      buttons[0].click();
    }
  });
  reindexButton.addEventListener('click', async () => {
    if (typeof reindexVault !== 'function') return;
    clearTimeout(timer);
    generation += 1;
    reindexButton.disabled = true;
    setStatus('searchIndexing');
    try {
      await reindexVault();
      if (dialog.open) await runSearch();
      else setStatus('searchIndexReady');
    } catch {
      setStatus('searchError');
    } finally {
      reindexButton.disabled = false;
    }
  });
  window.addEventListener('keydown', (event) => {
    if (!isSearchShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    open();
  }, true);

  setStatus('searchEmpty');
  return {
    open,
    close,
    runSearch,
    refreshActive: () => {
      if (dialog.open && input.value.trim() && !reindexButton.disabled) void runSearch();
    },
    refreshStatus: () => { setStatus(statusKey, statusDetail); setIndexStatus(ocrKey, pdfKey); },
  };
}
