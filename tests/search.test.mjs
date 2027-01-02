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
    'searchTruncated', 'searchIndexing', 'searchOpenIndex', 'reindex', 'closeSearch',
  ]) {
    assert.equal(MESSAGES[key].length, 2, key);
    assert.ok(MESSAGES[key][0].length > 0, key);
    assert.ok(MESSAGES[key][1].length > 0, key);
  }
});

test('OCR settings help agrees with the optional ONNX status', () => {
  const [fr, en] = MESSAGES.ocrSettingsHint;
  assert.match(fr, /ONNX est utilisé si un bundle vérifié est configuré/);
  assert.match(en, /ONNX engine is used when a verified bundle is configured/);
  assert.doesNotMatch(fr, /ONNX.*pas encore activé/i);
  assert.doesNotMatch(en, /ONNX.*not enabled yet/i);
});

test('watch refreshes only the active nonempty search and a superseded result cannot replace it', async (t) => {
  const element = (extra = {}) => ({
    addEventListener() {}, replaceChildren() {}, querySelectorAll: () => [],
    ...extra,
  });
  const dialog = element({ open: false, close(value) { this.open = false; this.returnValue = value; } });
  const input = element({ value: '' });
  const status = element();
  const index = element({ addEventListener(_, fn) { this.click = fn; } });
  const elements = {
    searchDialog: dialog, searchInput: input, searchStatus: status, searchOpenIndexBtn: index,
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
  let opened = 0;
  const search = initSearch({
    searchNotes: (query) => new Promise((resolve, reject) => requests.push({ query, resolve, reject })),
    onOpenIndex: () => { assert.equal(dialog.open, false); opened += 1; },
    reindexVault: () => assert.fail('Navigation must not rebuild'),
  });
  search.refreshActive();
  dialog.open = true;
  search.refreshActive();
  assert.equal(requests.length, 0);
  input.value = 'active query';
  const old = search.runSearch();
  search.refreshActive();
  assert.deepEqual(requests.map(({ query }) => query), ['active query', 'active query']);
  requests[1].resolve({ results: [] });
  await Promise.resolve();
  requests[0].reject(new Error('stale request'));
  await old;
  assert.equal(status.textContent, 'Aucun résultat');

  const closing = search.runSearch();
  // The native close event (which cancels timers) hasn't run yet.
  index.click();
  assert.equal(dialog.returnValue, 'index');
  assert.equal(opened, 1);
  await search.runSearch();
  search.refreshActive();
  assert.equal(requests.length, 3, 'a background debounce or poll must not search after navigation');
  requests[2].reject(new Error('response after closing'));
  await closing;
  assert.equal(status.textContent, 'Recherche…');
});

test('search results expose type, OCR and page badges with FR/EN messages', async () => {
  const { resultBadges } = await import('../src/js/search.js');
  assert.deepEqual(resultBadges({ kind: 'markdown' }), []);
  assert.deepEqual(resultBadges({ kind: 'pdf', page: 2, ocr: false }).map((badge) => badge.kind), ['pdf', 'page']);
  assert.equal(resultBadges({ kind: 'pdf', page: 2 })[1].text.endsWith(' 2'), true);
  assert.deepEqual(resultBadges({ kind: 'pdf', page: 3, ocr: true }).map((badge) => badge.kind), ['pdf', 'ocr', 'page']);
  assert.deepEqual(resultBadges({ kind: 'image', ocr: true }).map((badge) => badge.kind), ['image', 'ocr']);
  assert.deepEqual(resultBadges({ kind: 'image', page: 4 }).map((badge) => badge.kind), ['image']);
  for (const key of [
    'searchBadgePdf', 'searchBadgeImage', 'searchBadgeOcr', 'searchBadgePage',
    'ocrSettingsTitle', 'ocrSettingsHint', 'ocrMaxFileSummary',
    'ocrStatusLoading', 'ocrStatusUnavailable',
    'ocrEngineOnnx', 'ocrEngineWindows', 'ocrEngineNone', 'ocrReasonUnsupportedPlatform',
    'ocrReasonEngineUnavailable', 'ocrReasonModelsMissing', 'ocrReasonModelsInvalid', 'ocrReasonRuntimeMissing',
  ]) {
    assert.equal(MESSAGES[key]?.length, 2, key);
    assert.ok(MESSAGES[key][0] && MESSAGES[key][1], key);
  }
});

test('OCR status is described as read-only plain text', async () => {
  const { describeOcrStatus, initOcrSettings } = await import('../src/js/ocrSettings.js');
  const t = (key) => `<${key}>`;
  assert.equal(describeOcrStatus(undefined, t), '<ocrStatusUnavailable>');
  assert.equal(
    describeOcrStatus({ engine: 'windows', languages: ['fr-FR'], maxFileMb: 25 }, t),
    '<ocrEngineWindows> (fr-FR) · <ocrMaxFileSummary> 25',
  );
  assert.equal(
    describeOcrStatus({ engine: 'none', languages: [], maxFileMb: 10, reason: 'ocr_unsupported_platform' }, t),
    '<ocrEngineNone> · <ocrReasonUnsupportedPlatform> · <ocrMaxFileSummary> 10',
  );
  assert.equal(
    describeOcrStatus({ engine: 'none', languages: [], maxFileMb: 10, reason: 'ocr_engine_unavailable' }, t),
    '<ocrEngineNone> · <ocrReasonEngineUnavailable> · <ocrMaxFileSummary> 10',
  );
  assert.equal(
    describeOcrStatus({ engine: 'none', languages: [], maxFileMb: 10, reason: 'ocr_models_missing' }, t),
    '<ocrEngineNone> · <ocrReasonModelsMissing> · <ocrMaxFileSummary> 10',
  );
  assert.equal(
    describeOcrStatus({ engine: 'onnx', languages: ['fr'], maxFileMb: 10 }, t),
    '<ocrEngineOnnx> (fr) · <ocrMaxFileSummary> 10',
  );
  assert.equal(
    describeOcrStatus({ engine: '<img src=x>', languages: ['x'], maxFileMb: 1 }, t),
    '<ocrEngineNone> · <ocrMaxFileSummary> 1',
    'unknown engines are treated as none',
  );

  const engine = { textContent: '' };
  const documentRef = { getElementById: (id) => (id === 'ocrSettingsEngine' ? engine : null) };
  const panel = initOcrSettings({
    getOcrStatus: async () => ({ engine: 'none', languages: [], maxFileMb: 25, reason: 'ocr_unsupported_platform' }),
    t,
    documentRef,
  });
  await panel.refresh();
  assert.equal(engine.textContent, '<ocrEngineNone> · <ocrReasonUnsupportedPlatform> · <ocrMaxFileSummary> 25');
  const failing = initOcrSettings({ getOcrStatus: async () => { throw new Error('offline'); }, t, documentRef });
  await failing.refresh();
  assert.equal(engine.textContent, '<ocrStatusUnavailable>');
});
