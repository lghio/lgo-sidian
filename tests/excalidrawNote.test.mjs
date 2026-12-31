import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExcalidrawNote, excalidrawNoteFor, loadEmbeddedFiles, newExcalidrawNote, parseExcalidrawNote, wikiTarget,
} from '../src/js/diagrams/excalidrawNote.js';
import { mergeScene, readScene, wikiLink } from '../src/js/diagrams/excalidrawModel.js';

const base = { type: 'excalidraw', version: 2, source: 'test', appState: {}, files: {} };
const text = (id, value, extra = {}) => ({
  id, type: 'text', x: 0, y: 0, width: 50, height: 20, text: value, originalText: value, fontSize: 20,
  fontFamily: 1, textAlign: 'left', verticalAlign: 'top', version: 1, versionNonce: 1, seed: 1, ...extra,
});
const scene = (elements) => JSON.stringify({ ...base, elements });

test('a new Excalidraw note is recognised as an empty drawing', () => {
  const note = newExcalidrawNote();
  assert.match(note, /^---\n\nexcalidraw-plugin: parsed\ntags: \[excalidraw\]/);
  const parsed = parseExcalidrawNote(note);
  assert.deepEqual(JSON.parse(parsed.json).elements, []);
  assert.equal(parsed.embedded.size, 0);
});

test('ordinary notes and unreadable drawings are told apart', () => {
  assert.equal(parseExcalidrawNote('# Plain\n\n```json\n{}\n```\n'), null);
  const broken = '---\nexcalidraw-plugin: parsed\n---\n%%\n## Drawing\n```json\n{not json\n```\n%%\n';
  assert.ok(parseExcalidrawNote(broken).message);
});

test('the user head survives and the data section is regenerated', () => {
  const original = '---\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n---\nMy own notes\n\n%%\n# Excalidraw Data\n## Text Elements\nold ^x\n';
  const json = scene([
    text('a1', 'Hello'),
    text('a2', 'See note', { link: '[[Folder/Note|alias]]' }),
    { id: 'img', type: 'image', fileId: 'f1', x: 0, y: 0, width: 10, height: 10 },
    text('gone', 'Deleted', { isDeleted: true }),
  ]);
  const note = buildExcalidrawNote(original, json, new Map([['f1', 'pics/a.png'], ['unused', 'b.png']]));
  assert.ok(note.startsWith('---\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n---\nMy own notes\n\n\n# Excalidraw Data'));
  assert.doesNotMatch(note, /old \^x/);
  assert.match(note, /^Hello \^a1$/m);
  assert.doesNotMatch(note, /Deleted \^gone/);
  assert.match(note, /## Element Links\na2: \[\[Folder\/Note\|alias\]\]/);
  assert.match(note, /## Embedded Files\nf1: \[\[pics\/a\.png\]\]\n/);
  assert.doesNotMatch(note, /b\.png/);

  const parsed = parseExcalidrawNote(note);
  assert.deepEqual([...parsed.embedded], [['f1', 'pics/a.png']]);
  assert.equal(JSON.parse(parsed.json).elements.length, 4);
  // Rebuilding the rebuilt note is stable.
  assert.equal(buildExcalidrawNote(note, parsed.json, parsed.embedded), note);
});

test('backticks in text cannot close the Drawing fence', () => {
  const note = buildExcalidrawNote(newExcalidrawNote(), scene([text('t', 'a ``` b')]), new Map());
  assert.equal(note.match(/^```/gm).length, 2);
  assert.equal(JSON.parse(parseExcalidrawNote(note).json).elements[0].text, 'a ``` b');
});

test('wiki links are kept only in drawing notes', () => {
  assert.equal(wikiTarget('[[A/B|c]]'), 'A/B');
  assert.equal(wikiTarget('https://x'), null);
  assert.equal(wikiLink(' [[Note]] '), '[[Note]]');
  assert.equal(wikiLink('javascript:alert(1)'), null);
  const json = scene([text('t', 'Link', { link: '[[Note]]' })]);
  assert.equal(readScene(json).elements[0].link, null);
  const linked = readScene(json, { wikiLinks: true });
  assert.equal(linked.elements[0].link, '[[Note]]');
  const merged = JSON.parse(mergeScene(linked, { ...JSON.parse(json),
    elements: [{ ...linked.elements[0], version: 2, link: '[[Other]]' }] }));
  assert.equal(merged.elements[0].link, '[[Other]]');
});

test('embedded vault images become scene files; missing or non-raster ones are skipped', async () => {
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const embedded = new Map([['a', 'pic.png'], ['b', 'gone.png'], ['c', 'doc.pdf']]);
  const files = await loadEmbeddedFiles(embedded, {
    resolveFile: (target) => (target === 'gone.png' ? null : `img/${target}`),
    readImage: async (path) => (path.endsWith('.pdf') ? { type: 'application/pdf', bytes: png } : { type: 'image/png', bytes: png }),
  });
  assert.deepEqual(Object.keys(files), ['a']);
  assert.match(files.a.dataURL, /^data:image\/png;base64,iVBOR/);
});

test('X.excalidraw links resolve to the plugin note X.excalidraw.md', () => {
  const notes = [{ relativePath: 'Drawings/Plan.excalidraw.md' }, { relativePath: 'Other.md' }];
  assert.equal(excalidrawNoteFor('Drawings/Plan.excalidraw', notes), 'Drawings/Plan.excalidraw.md');
  assert.equal(excalidrawNoteFor('plan.excalidraw', notes), 'Drawings/Plan.excalidraw.md');
  assert.equal(excalidrawNoteFor('Missing.excalidraw', notes), null);
  assert.equal(excalidrawNoteFor('Plan.excalidraw#x', notes), null);
  assert.equal(excalidrawNoteFor('Plan.drawio', notes), null);
});
