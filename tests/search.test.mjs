import test from 'node:test';
import assert from 'node:assert/strict';
import { appendSnippet, isSearchShortcut, SEARCH_DEBOUNCE_MS, SEARCH_RESULT_LIMIT } from '../src/js/search.js';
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
