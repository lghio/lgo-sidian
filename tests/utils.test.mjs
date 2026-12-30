import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAppVersion, formatDate, formatDateTime, decodeWikiTarget, parseStoredStringArray } from '../src/js/utils.js';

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

test('applyAppVersion renders a normalized badge and stays hidden on missing data', () => {
  const el = { textContent: '', hidden: true };
  assert.equal(applyAppVersion(el, { version: '0.2.3' }), true);
  assert.equal(el.textContent, 'v0.2.3');
  assert.equal(el.hidden, false);

  // Préfixe « v » déjà présent : conservé tel quel.
  const prefixed = { textContent: '', hidden: true };
  assert.equal(applyAppVersion(prefixed, { version: 'v1.0.0-rc.1' }), true);
  assert.equal(prefixed.textContent, 'v1.0.0-rc.1');

  // Cas invalides : aucun texte écrit, badge masqué, retour false.
  for (const info of [null, undefined, {}, { version: '' }, { version: '   ' }, { version: 42 }]) {
    const target = { textContent: '', hidden: true };
    assert.equal(applyAppVersion(target, info), false);
    assert.equal(target.textContent, '');
    assert.equal(target.hidden, true);
  }
  assert.equal(applyAppVersion(null, { version: '1.0.0' }), false);
});

test('sidecar notes are detected case-insensitively and filtered unless shown', async () => {
  const { isSidecarPath, filterSidecarNotes } = await import('../src/js/utils.js');
  assert.equal(isSidecarPath('2_images/foo.png.sidecar.md'), true);
  assert.equal(isSidecarPath('A/B.JPG.SideCar.MD'), true);
  assert.equal(isSidecarPath('sidecar.md'), false);
  assert.equal(isSidecarPath('notes/sidecar notes.md'), false);
  assert.equal(isSidecarPath('foo.sidecar.md.bak'), false);
  assert.equal(isSidecarPath(undefined), false);
  const notes = [{ relativePath: 'a.md' }, { relativePath: 'img/x.png.sidecar.md' }, { relativePath: 'b.md' }];
  assert.deepEqual(filterSidecarNotes(notes).map((note) => note.relativePath), ['a.md', 'b.md']);
  assert.equal(filterSidecarNotes(notes, true), notes);
  assert.equal(notes.length, 3);
});
