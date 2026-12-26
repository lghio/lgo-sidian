import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, formatDateTime, decodeWikiTarget, parseStoredStringArray } from '../src/js/utils.js';

test('formatDateTime renders date and time parts', () => {
  const out = formatDateTime('2026-12-25T20:44:03Z');
  assert.ok(out.length > 0);
  assert.match(out, /2026/);
  // Une heure HH:MM (fr) ou h:MM AM/PM (en) est toujours présente.
  assert.match(out, /\d{1,2}:\d{2}/);
});

test('formatDateTime handles empty and invalid values', () => {
  assert.equal(formatDateTime(''), '');
  assert.equal(formatDateTime(null), '');
  assert.equal(formatDateTime('not-a-date'), '');
});

test('formatDate renders day, month and year only', () => {
  assert.match(formatDate('2026-12-25T20:44:03Z'), /2026/);
  assert.equal(formatDate(''), '');
});

test('decodeWikiTarget decodes percent-encoded note names', () => {
  assert.equal(decodeWikiTarget('vault-note:Ma%20note'), 'Ma note');
  assert.equal(decodeWikiTarget('other:Ma%20note'), null);
});

test('parseStoredStringArray accepts valid string arrays and safely rejects corrupted values', () => {
  assert.deepEqual(parseStoredStringArray('["a", "dossier/b"]'), ['a', 'dossier/b']);
  assert.deepEqual(parseStoredStringArray('["a", 42, null]'), ['a']);
  assert.deepEqual(parseStoredStringArray('{corrompu'), []);
  assert.deepEqual(parseStoredStringArray('{"not":"an array"}'), []);
  assert.deepEqual(parseStoredStringArray(null), []);
});
