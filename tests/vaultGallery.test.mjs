import test from 'node:test';
import assert from 'node:assert/strict';
import { galleryResults } from '../src/js/vaultGallery.js';

const files = [
  { relativePath: 'Photos/a.JPG', name: 'a.JPG', modifiedAt: '2026-01-03T00:00:00Z' },
  { relativePath: 'Photos/Sub/b.jpeg', name: 'b.jpeg', modifiedAt: '2026-01-02T00:00:00Z' },
  { relativePath: 'Photos/Sub/c.png', name: 'c.png', modifiedAt: '2026-01-01T00:00:00Z' },
  { relativePath: 'Other/d.jpg', name: 'd.jpg', modifiedAt: '2026-01-04T00:00:00Z' },
];

test('vault gallery combines folder descendants, grouped JPG/JPEG, search and sort', () => {
  assert.deepEqual(
    galleryResults(files, '', 'date-desc', 'Photos', 'jpg').map(({ relativePath }) => relativePath),
    ['Photos/a.JPG', 'Photos/Sub/b.jpeg'],
  );
  assert.deepEqual(
    galleryResults(files, 'B.', 'name-asc', 'Photos', 'jpg').map(({ relativePath }) => relativePath),
    ['Photos/Sub/b.jpeg'],
  );
  assert.deepEqual(
    galleryResults(files, '', 'date-desc', 'Photos/Sub', 'all').map(({ relativePath }) => relativePath),
    ['Photos/Sub/b.jpeg', 'Photos/Sub/c.png'],
  );
});
