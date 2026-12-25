import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, normalizeMode, nextMode, modeLabelKey } from '../src/js/modes.js';
import { MESSAGES } from '../src/js/messages.js';
import { decodeWikiTarget } from '../src/js/utils.js';

test('four editor modes exist in order', () => {
  assert.deepEqual(MODES, ['edit', 'live', 'split', 'view']);
});

test('normalizeMode falls back to live', () => {
  assert.equal(normalizeMode('view'), 'view');
  assert.equal(normalizeMode('unknown'), 'live');
  assert.equal(normalizeMode(null), 'live');
});

test('nextMode cycles edit -> live -> split -> view -> edit', () => {
  assert.equal(nextMode('edit'), 'live');
  assert.equal(nextMode('live'), 'split');
  assert.equal(nextMode('split'), 'view');
  assert.equal(nextMode('view'), 'edit');
});

test('every mode has an i18n label key in both languages', () => {
  for (const mode of MODES) {
    const key = modeLabelKey(mode);
    assert.equal(MESSAGES[key].length, 2);
    assert.ok(MESSAGES[key][0].length > 0);
    assert.ok(MESSAGES[key][1].length > 0);
  }
});

test('decodeWikiTarget decodes percent-encoded note names', () => {
  assert.equal(decodeWikiTarget('vault-note:Ma%20premi%C3%A8re%20note'), 'Ma première note');
  assert.equal(decodeWikiTarget('not-a-wiki-link'), null);
});
