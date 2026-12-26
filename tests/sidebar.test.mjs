import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_MAIN_WIDTH,
  SIDEBAR_SPLITTER_WIDTH,
  MOBILE_SIDEBAR_WIDTH,
  SIDEBAR_STORAGE_KEY,
  validateSidebarWidth,
  sidebarMaximumWidth,
  clampSidebarWidth,
} from '../src/js/sidebar.js';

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
