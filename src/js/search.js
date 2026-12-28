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

export function initSearch({ searchNotes, reindexVault, onOpen } = {}) {
  const dialog = document.getElementById('searchDialog');
  const button = document.getElementById('searchBtn');
  const input = document.getElementById('searchInput');
  const results = document.getElementById('searchResults');
  const status = document.getElementById('searchStatus');
  const closeButton = document.getElementById('searchCloseBtn');
  const reindexButton = document.getElementById('reindexBtn');
  if (!dialog || !button || !input || !results || !status || !closeButton || !reindexButton) {
    return null;
  }

  let generation = 0;
  let timer = null;
  let statusKey = 'searchEmpty';
  let statusDetail = '';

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

  async function openResult(path) {
    try {
      await onOpen?.(path);
      close();
    } catch {
      setStatus('searchError');
    }
  }

  function renderResults(response) {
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
      item.append(title, path, snippet);
      item.addEventListener('click', () => openResult(result.relativePath));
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
  }

  async function runSearch() {
    clearTimeout(timer);
    timer = null;
    const query = input.value.trim();
    const current = ++generation;
    if (!query) {
      results.replaceChildren();
      setStatus('searchEmpty');
      return;
    }
    if (typeof searchNotes !== 'function') {
      setStatus('searchError');
      return;
    }
    setStatus('searchLoading');
    try {
      const response = await searchNotes(query, SEARCH_RESULT_LIMIT);
      if (current !== generation) return;
      renderResults(response);
    } catch {
      if (current !== generation) return;
      results.replaceChildren();
      setStatus('searchError');
    }
  }

  function open() {
    if (!dialog.open && document.querySelector('dialog[open]')) return;
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
    if (input.value.trim() && !resultButtons().length) runSearch();
  }

  button.addEventListener('click', open);
  closeButton.addEventListener('click', close);
  dialog.addEventListener('close', () => {
    generation += 1;
    clearTimeout(timer);
    button.focus();
  });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    generation += 1;
    const query = input.value.trim();
    if (!query) {
      results.replaceChildren();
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
    refreshStatus: () => setStatus(statusKey, statusDetail),
  };
}
