import test from 'node:test';
import assert from 'node:assert/strict';
import { getLanguage, setLanguage } from '../src/js/i18n.js';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_MAIN_WIDTH,
  SIDEBAR_SPLITTER_WIDTH,
  MOBILE_SIDEBAR_WIDTH,
  SIDEBAR_STORAGE_KEY,
  MOBILE_MIN_SIDEBAR_WIDTH,
  MOBILE_MIN_MAIN_WIDTH,
  MOBILE_SIDEBAR_STORAGE_KEY,
  validateSidebarWidth,
  sidebarMaximumWidth,
  clampSidebarWidth,
  validateMobileSidebarWidth,
  mobileSidebarMaximumWidth,
  clampMobileSidebarWidth,
  renderMarkdownNoteCount,
} from '../src/js/sidebar.js';

test('mobile sidebar uses its own bounds and a separate cache key', () => {
  assert.equal(MOBILE_MIN_SIDEBAR_WIDTH, 100);
  assert.equal(MOBILE_MIN_MAIN_WIDTH, 120);
  assert.equal(MOBILE_SIDEBAR_STORAGE_KEY, 'sidebarWidthMobile');
  assert.notEqual(MOBILE_SIDEBAR_STORAGE_KEY, SIDEBAR_STORAGE_KEY);
});

test('validateMobileSidebarWidth accepts only integers within mobile bounds', () => {
  assert.equal(validateMobileSidebarWidth(100), 100);
  assert.equal(validateMobileSidebarWidth(150), 150);
  assert.equal(validateMobileSidebarWidth(' 220 '), 220);
  assert.equal(validateMobileSidebarWidth(480), 480);
  for (const invalid of [99, 481, 150.5, NaN, Infinity, -150, null, undefined, true, '', 'abc', '150.0', [], {}]) {
    assert.equal(validateMobileSidebarWidth(invalid), null, String(invalid));
  }
});

test('mobile maximum keeps a usable range on phone viewports', () => {
  // 390 px (iPhone portrait) : 390 - 120 - 16 = 254, alors que le max desktop s'effondre à 160.
  assert.equal(sidebarMaximumWidth(390), 160);
  assert.equal(mobileSidebarMaximumWidth(390), 254);
  assert.equal(mobileSidebarMaximumWidth(360), 224);
  assert.equal(mobileSidebarMaximumWidth(700), 480);
  assert.equal(mobileSidebarMaximumWidth(200), 100);
  assert.equal(mobileSidebarMaximumWidth(NaN), 480);
  assert.equal(mobileSidebarMaximumWidth(0), 480);
  assert.equal(mobileSidebarMaximumWidth(Number.POSITIVE_INFINITY), 480);
});

test('clampMobileSidebarWidth clamps to mobile bounds and defaults to 150', () => {
  assert.equal(clampMobileSidebarWidth(50), 100);
  assert.equal(clampMobileSidebarWidth(120), 120);
  assert.equal(clampMobileSidebarWidth(900), 480);
  assert.equal(clampMobileSidebarWidth('200'), 200);
  assert.equal(clampMobileSidebarWidth(300, 390), 254);
  assert.equal(clampMobileSidebarWidth(50, 390), 100);
  assert.equal(clampMobileSidebarWidth(300, 200), 100);
  for (const invalid of [null, undefined, '', 'abc', NaN, Infinity, {}, []]) {
    assert.equal(clampMobileSidebarWidth(invalid), MOBILE_SIDEBAR_WIDTH, String(invalid));
  }
});

test('sidebar constants and dedicated cache key are shared', () => {
  assert.equal(DEFAULT_SIDEBAR_WIDTH, 260);
  assert.equal(MIN_SIDEBAR_WIDTH, 160);
  assert.equal(MAX_SIDEBAR_WIDTH, 480);
  assert.equal(MIN_MAIN_WIDTH, 320);
  assert.equal(SIDEBAR_SPLITTER_WIDTH, 16);
  assert.equal(MOBILE_SIDEBAR_WIDTH, 150);
  assert.equal(SIDEBAR_STORAGE_KEY, 'sidebarWidth');
});

test('validateSidebarWidth accepts only integers within bounds', () => {
  assert.equal(validateSidebarWidth(160), 160);
  assert.equal(validateSidebarWidth(260), 260);
  assert.equal(validateSidebarWidth(480), 480);
  assert.equal(validateSidebarWidth(' 384 '), 384);
  for (const invalid of [159, 481, 260.5, NaN, Infinity, -260, null, undefined, true, '', 'abc', '260.0', [], {}]) {
    assert.equal(validateSidebarWidth(invalid), null, String(invalid));
  }
});

test('clampSidebarWidth clamps global bounds and falls back safely', () => {
  assert.equal(clampSidebarWidth(100), 160);
  assert.equal(clampSidebarWidth(900), 480);
  assert.equal(clampSidebarWidth(320), 320);
  assert.equal(clampSidebarWidth('420'), 420);
  for (const invalid of [null, undefined, '', 'abc', NaN, Infinity, {}, []]) {
    assert.equal(clampSidebarWidth(invalid), 260, String(invalid));
  }
});

test('dynamic clamp reserves main width when space allows', () => {
  assert.equal(sidebarMaximumWidth(1200), 480);
  assert.equal(sidebarMaximumWidth(800), 464);
  assert.equal(clampSidebarWidth(480, 800), 464);
  assert.equal(sidebarMaximumWidth(496), 160);
  assert.equal(clampSidebarWidth(260, 496), 160);
  assert.equal(sidebarMaximumWidth(400), 160);
  assert.equal(sidebarMaximumWidth(Number.POSITIVE_INFINITY), 480);
  assert.equal(sidebarMaximumWidth(NaN), 480);
});

test('Markdown note count uses the loaded catalogue only in the tree and follows the language', (t) => {
  const language = getLanguage();
  for (const [name, value] of [
    ['document', { documentElement: {}, querySelectorAll: () => [] }],
    ['localStorage', { setItem() {} }],
  ]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }

  const element = { hidden: true, textContent: '' };
  const state = { rootPath: '', view: 'files', notes: [], filter: 'no match' };
  renderMarkdownNoteCount(element, state);
  assert.deepEqual(element, { hidden: true, textContent: '' });

  const catalogue = [{ relativePath: 'A.md' }, { relativePath: 'folder/B.md' }];
  state.rootPath = '/fixture';
  try {
    for (const [count, fr, en] of [
      [0, '0 note Markdown', '0 Markdown notes'],
      [1, '1 note Markdown', '1 Markdown note'],
      [2, '2 notes Markdown', '2 Markdown notes'],
    ]) {
      state.notes = catalogue.slice(0, count);
      setLanguage('fr');
      renderMarkdownNoteCount(element, state);
      assert.deepEqual(element, { hidden: false, textContent: fr });
      setLanguage('en');
      renderMarkdownNoteCount(element, state);
      assert.deepEqual(element, { hidden: false, textContent: en });
    }

    for (const view of ['recent', 'bookmarks', 'tags', 'outline']) {
      state.view = view;
      renderMarkdownNoteCount(element, state);
      assert.equal(element.hidden, true, view);
    }
    state.view = 'files';
    renderMarkdownNoteCount(element, state);
    assert.deepEqual(element, { hidden: false, textContent: '2 Markdown notes' });
  } finally {
    setLanguage(language);
  }
});
