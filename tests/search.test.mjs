import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesAttachment } from '../src/js/attachments.js';

test('the file filter combines extension, filename fragments and accents', () => {
  assert.ok(matchesAttachment('Dossier/Récépissé202601.PDF', '.pdf recepisse 2026'));
  assert.ok(!matchesAttachment('Dossier/Récépissé202501.PDF', '.pdf recepisse 2026'));
  assert.ok(!matchesAttachment('Dossier.pdf/Récépissé202601.PNG', '.pdf 2026'));
});
import { appendSnippet, initSearch, isSearchShortcut, SEARCH_DEBOUNCE_MS, SEARCH_RESULT_LIMIT } from '../src/js/search.js';
import { MESSAGES } from '../src/js/messages.js';

test('search shortcut supports Ctrl and Cmd without Alt', () => {
  assert.equal(isSearchShortcut({ ctrlKey: true, key: 'k' }), true);
  assert.equal(isSearchShortcut({ metaKey: true, key: 'K' }), true);
  assert.equal(isSearchShortcut({ ctrlKey: true, altKey: true, key: 'k' }), false);
  assert.equal(isSearchShortcut({ ctrlKey: true, key: 'f' }), false);
  assert.equal(SEARCH_DEBOUNCE_MS, 250);
  assert.equal(SEARCH_RESULT_LIMIT, 50);
});

test('snippet renderer uses text nodes and mark elements, never HTML parsing', () => {
  const documentRef = {
    createTextNode(text) {
      return { nodeType: 3, textContent: text };
    },
    createElement(tag) {
      return { tag, textContent: '', children: [], appendChild(child) { this.children.push(child); } };
    },
  };
  const container = { children: [], appendChild(child) { this.children.push(child); } };
  appendSnippet(container, [
    { text: '<script>alert(1)</script> ', match: false },
    { text: 'Crème', match: true },
    { text: ' brûlée', match: false },
  ], documentRef);

  assert.equal(container.children.length, 3);
  assert.equal(container.children[0].nodeType, 3);
  assert.equal(container.children[0].textContent, '<script>alert(1)</script> ');
  assert.equal(container.children[1].tag, 'mark');
  assert.equal(container.children[1].textContent, 'Crème');
  assert.equal(container.children[2].nodeType, 3);
  assert.equal('innerHTML' in container, false);
});

test('search panel messages exist in French and English', () => {
  for (const key of [
    'search', 'searchTitle', 'searchLabel', 'searchPlaceholder', 'searchEmpty',
    'searchLoading', 'searchNoResults', 'searchError', 'searchResultsCount',
    'searchTruncated', 'searchIndexing', 'searchIndexReady', 'reindex', 'closeSearch',
  ]) {
    assert.equal(MESSAGES[key].length, 2, key);
    assert.ok(MESSAGES[key][0].length > 0, key);
    assert.ok(MESSAGES[key][1].length > 0, key);
  }
});

test('watch refreshes only the active nonempty search and a superseded result cannot replace it', async (t) => {
  const element = (extra = {}) => ({
    addEventListener() {}, replaceChildren() {}, querySelectorAll: () => [],
    ...extra,
  });
  const dialog = element({ open: false });
  const input = element({ value: '' });
  const status = element();
  const reindex = element({ disabled: false });
  const elements = {
    searchDialog: dialog, searchInput: input, searchStatus: status, reindexBtn: reindex,
    searchBtn: element(), searchCloseBtn: element(), searchResults: element(),
    searchOcrStatus: element(), searchPdfStatus: element(),
  };
  for (const [name, value] of [
    ['document', { getElementById: (id) => elements[id] }],
    ['window', element()],
  ]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  const requests = [];
  const search = initSearch({
    searchNotes: (query) => new Promise((resolve, reject) => requests.push({ query, resolve, reject })),
  });
  search.refreshActive();
  dialog.open = true;
  search.refreshActive();
  assert.equal(requests.length, 0);
  input.value = 'active query';
  const old = search.runSearch();
  reindex.disabled = true;
  search.refreshActive();
  assert.equal(requests.length, 1);
  reindex.disabled = false;
  search.refreshActive();
  assert.deepEqual(requests.map(({ query }) => query), ['active query', 'active query']);
  requests[1].resolve({ results: [] });
  await Promise.resolve();
  requests[0].reject(new Error('stale request'));
  await old;
  assert.equal(status.textContent, 'Aucun résultat');
});
