import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBookmarkList,
  isBookmarked,
  toggleBookmarkInList,
  bookmarkedNotes,
} from '../src/js/bookmarks.js';

test('normalizeBookmarkList filters invalid paths, sorts and dedupes case-insensitively', () => {
  const raw = [
    'b.md',
    'A.md',
    'a.md',
    'Sous dossier\\Beta.md',
    '../hors.md',
    '/absolu.md',
    'C:/temp.md',
    'note.txt',
    '',
    null,
    42,
    'dossier//double.md',
  ];
  assert.deepEqual(normalizeBookmarkList(raw), ['A.md', 'b.md', 'Sous dossier/Beta.md']);
  assert.deepEqual(normalizeBookmarkList(null), []);
  assert.deepEqual(normalizeBookmarkList('pas une liste'), []);
  assert.deepEqual(normalizeBookmarkList([]), []);
});

test('isBookmarked compares paths case-insensitively with slash normalization', () => {
  const list = ['Sous dossier/Beta.md'];
  assert.equal(isBookmarked(list, 'sous dossier/beta.md'), true);
  assert.equal(isBookmarked(list, 'Sous dossier\\Beta.md'), true);
  assert.equal(isBookmarked(list, 'Alpha.md'), false);
  assert.equal(isBookmarked(null, 'Alpha.md'), false);
});

test('toggleBookmarkInList adds then removes and always returns a normalized list', () => {
  const added = toggleBookmarkInList([], 'Alpha.md');
  assert.deepEqual(added, ['Alpha.md']);
  const addedAgain = toggleBookmarkInList(added, 'alpha.md');
  assert.deepEqual(addedAgain, [], 'un second toggle retire le favori');
  const two = toggleBookmarkInList(['b.md'], 'A.md');
  assert.deepEqual(two, ['A.md', 'b.md']);
});

test('bookmarkedNotes keeps only existing vault notes in vault order', () => {
  const notes = [
    { relativePath: 'Alpha.md', name: 'Alpha' },
    { relativePath: 'Beta.md', name: 'Beta' },
    { relativePath: 'Gamma.md', name: 'Gamma' },
  ];
  const favorites = bookmarkedNotes(notes, ['Gamma.md', 'Inexistante.md', 'Alpha.md']);
  assert.deepEqual(favorites.map((n) => n.relativePath), ['Alpha.md', 'Gamma.md']);
  assert.deepEqual(bookmarkedNotes(notes, []), []);
  assert.deepEqual(bookmarkedNotes(null, ['Alpha.md']), []);
});
