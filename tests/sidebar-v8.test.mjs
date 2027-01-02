import assert from 'node:assert/strict';
import test from 'node:test';
import {
  nextSidebarTab, setTreeBranch, sidebarSortDirection, sidebarSortKey, sortSidebarEntries,
} from '../src/js/sidebarControls.js';
import { filterCatalog, normalizeCatalog, sortCatalog } from '../src/js/diagrams/sidebarModel.js';
import { diagramFamilyOfPath } from '../src/js/diagrams/brandIcons.js';

test('brand icon family is derived from diagram file extensions only', () => {
  assert.equal(diagramFamilyOfPath('A/Flux.drawio'), 'drawio');
  assert.equal(diagramFamilyOfPath('A/Flux.DRAWIO.svg'), 'drawio');
  assert.equal(diagramFamilyOfPath('Croquis.excalidraw.md'), 'excalidraw');
  assert.equal(diagramFamilyOfPath('Seq.mmd'), 'mermaid');
  assert.equal(diagramFamilyOfPath('Note.md'), null);
  assert.equal(diagramFamilyOfPath('image.svg'), null);
});

test('horizontal tab bar wraps and Home/End only select tabs supplied as visible', () => {
  const tabs = ['files', 'recent', 'bookmarks', 'tags'];
  assert.equal(nextSidebarTab(tabs, 'files', 'ArrowLeft'), 'tags');
  assert.equal(nextSidebarTab(tabs, 'tags', 'ArrowRight'), 'files');
  assert.equal(nextSidebarTab(tabs, 'tags', 'Home'), 'files');
  assert.equal(nextSidebarTab(tabs, 'files', 'End'), 'tags');
  assert.equal(nextSidebarTab(tabs, 'files', 'ArrowDown'), undefined);
  assert.equal(nextSidebarTab(tabs, 'diagrams', 'Home'), undefined);
});

test('favorite sorting is natural by name and newest first by date, with independent reverse', () => {
  const notes = [
    { relativePath: 'A/Note 10.md', name: 'Note 10', modifiedAt: '2026-01-01T00:00:00Z' },
    { relativePath: 'B/Note 2.md', name: 'Note 2', modifiedAt: '2026-03-01T00:00:00Z' },
    { relativePath: 'C/Note 1.md', name: 'Note 1', modifiedAt: '2026-03-01T00:00:00Z' },
  ];
  const names = notes.map((note) => note.name);
  const ordered = (key, reversed) => sortSidebarEntries(notes, key, reversed, (note) => note.name).map((note) => note.name);
  assert.deepEqual(ordered('name', false), ['Note 1', 'Note 2', 'Note 10']);
  assert.deepEqual(ordered('name', true), ['Note 10', 'Note 2', 'Note 1']);
  assert.deepEqual(ordered('date', false), ['Note 1', 'Note 2', 'Note 10']);
  assert.deepEqual(ordered('date', true), ['Note 10', 'Note 1', 'Note 2']);
  assert.deepEqual(notes.map((note) => note.name), names);
  assert.equal(sidebarSortKey('unsupported'), 'name');
  assert.equal(sidebarSortDirection('name', false), 'asc');
  assert.equal(sidebarSortDirection('name', true), 'desc');
  assert.equal(sidebarSortDirection('date', false), 'desc');
  assert.equal(sidebarSortDirection('date', true), 'asc');
});

test('sidebar modification-date sort keeps the epoch fallback and ascending name and path on ties', () => {
  const recent = '2026-03-01T00:00:00Z';
  const notes = [
    { name: 'Note 1', relativePath: 'Z/Note 1.md', modifiedAt: recent },
    { name: 'Note 2', relativePath: 'B/Note 2.md' },
    { name: 'Note 10', relativePath: 'C/Note 10.md', modifiedAt: '1969-12-31T23:59:59Z' },
    { name: 'Note 1', relativePath: 'A/Note 1.md', modifiedAt: recent },
    { name: 'Note 3', relativePath: 'D/Note 3.md', modifiedAt: 'invalid' },
  ];
  const ordered = (reversed) => sortSidebarEntries(
    notes, 'date', reversed, (note) => note.name,
  ).map((note) => note.relativePath.slice(0, 1));
  assert.deepEqual(ordered(false), ['A', 'Z', 'B', 'D', 'C']);
  assert.deepEqual(ordered(true), ['C', 'B', 'D', 'A', 'Z']);
});

test('diagram family selection is a union intersected with the path filter; zero families shows nothing', () => {
  const catalog = normalizeCatalog([
    { relativePath: 'Project/Flow 10.drawio' },
    { relativePath: 'Project/Flow 2.excalidraw' },
    { relativePath: 'Project/Architecture.md', kind: 'mermaid' },
    { relativePath: 'Other/Flow 1.drawio' },
  ]);
  const filtered = filterCatalog(catalog, { query: 'project', families: ['drawio', 'excalidraw'] });
  assert.deepEqual(sortCatalog(filtered, 'name', true).map((item) => item.relativePath),
    ['Project/Flow 10.drawio', 'Project/Flow 2.excalidraw']);
  assert.deepEqual(filterCatalog(catalog, { families: [] }), []);
});

test('tree controls support both ordinary expansion and temporary filtered collapse', () => {
  const open = new Set(['A']);
  setTreeBranch(open, 'A/B', true);
  assert.deepEqual([...open], ['A', 'A/B']);
  const filteredClosed = new Set();
  setTreeBranch(filteredClosed, 'A', false, true);
  assert.deepEqual([...filteredClosed], ['A']);
  setTreeBranch(filteredClosed, 'A', true, true);
  assert.equal(filteredClosed.size, 0);
  assert.deepEqual([...open], ['A', 'A/B']);
  setTreeBranch(open, 'A/B', false);
  assert.deepEqual([...open], ['A']);
});
