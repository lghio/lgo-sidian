import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { decodeCompressedJson } from '../src/js/diagrams/excalidrawCompression.js';
import { extractExcalidrawDrawing, findExcalidrawDrawing } from '../src/js/diagrams/excalidrawMarkdown.js';
import { readScene } from '../src/js/diagrams/excalidrawModel.js';
import { prepareExcalidrawNotePreview } from '../src/js/diagrams/previews.js';
import { livePreviewBlockField } from '../src/js/livePreview.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const compressed = fixture('atelier-dessin.md'); // Scene generated with LZ-String 1.5.0 compressToBase64.
const json = fixture('rectangle.excalidraw.md');
const corrupted = compressed.replace(/^N4Ig.*$/m, 'not a compressed scene');
const getLiveDrawing = (state) => {
  const drawings = [];
  state.field(livePreviewBlockField).between(0, state.doc.length, (from, to, { widget }) => {
    if (widget.block?.language === 'compressed-json') drawings.push([from, to]);
  });
  return drawings;
};

test('reads an LZ-String drawing with UTF-16 literals and tolerant line wrapping', () => {
  for (const note of [compressed, `\uFEFF${compressed.replaceAll('\n', '\r\n')}`,
    compressed.replace(/^N4Ig.{20}/m, '$&\n')]) {
    const scene = readScene(extractExcalidrawDrawing(note).json);
    assert.equal(scene.raw.source, 'fixture synthétique 🧪');
    assert.deepEqual(scene.elements.map(({ id, type, width, height }) => [id, type, width, height]),
      [['sample-diamond', 'diamond', 172, 96]]);
  }
});

test('rejects invalid codes, truncation, nonzero trailing data and output beyond the budget', () => {
  const known = 'BIUwNmD2AEDukCcwBMg=';
  assert.equal(decodeCompressedJson(known, 11), 'Hello world');
  assert.equal(decodeCompressedJson('Q==='), '');
  assert.throws(() => decodeCompressedJson(known, 10), /^Error: limit$/);
  for (const vector of ['', '///=', 'BIUwNmD2AEDukCcwB', 'QAAZ', 'Q======', 'QI==', '%foo']) {
    assert.throws(() => decodeCompressedJson(vector), /^Error: invalid$/, vector);
  }
  assert.equal(extractExcalidrawDrawing(corrupted).message, 'diagramMarkdownExport');
});

test('projects only the recognized Drawing block for the visual preview', () => {
  for (const source of [compressed, json]) {
    const { markdown, marker, block } = prepareExcalidrawNotePreview(source);
    assert.equal(markdown, `${source.slice(0, block.from)}\n\n\`\`\`${marker}\n\`\`\`\n\n${source.slice(block.to)}`);
    assert.match(source.slice(block.from, block.to), /^%%\n## Drawing\n[\s\S]*\n%%$/);
    assert.equal(markdown.includes(block.payload), false);
    assert.equal(prepareExcalidrawNotePreview(source.replace('excalidraw-plugin: parsed', 'plugin: parsed')), null);
    assert.equal(prepareExcalidrawNotePreview(source.replace('## Drawing', '## Not Drawing')), null);
  }
  assert.match(prepareExcalidrawNotePreview(compressed).markdown, /```json\n{"exemple":true}/);
  assert.equal(prepareExcalidrawNotePreview(corrupted).block.payload, 'not a compressed scene');
  const collision = prepareExcalidrawNotePreview(`${compressed}\n\`\`\`lgo-excalidraw-preview-0\nExample\n\`\`\`\n`);
  assert.notEqual(collision.marker, 'lgo-excalidraw-preview-0');
  assert.match(collision.markdown, /```lgo-excalidraw-preview-0\nExample/);
});

test('Live replaces the Drawing block only when the selection is outside; source remains editable', () => {
  const state = EditorState.create({ doc: compressed, extensions: [markdown(), livePreviewBlockField] });
  const { from, to } = findExcalidrawDrawing(compressed);
  assert.deepEqual(getLiveDrawing(state), [[from, to]]);
  for (const anchor of [from, compressed.indexOf('## Drawing'), compressed.indexOf('N4Ig') + 5, to]) {
    const inside = state.update({ selection: { anchor } }).state;
    assert.deepEqual(getLiveDrawing(inside), []);
    assert.equal(inside.doc.toString(), compressed);
    assert.deepEqual(getLiveDrawing(inside.update({ selection: { anchor: to + 1 } }).state), [[from, to]]);
  }
  assert.deepEqual(getLiveDrawing(state.update({ selection: { anchor: 0, head: to + 1 } }).state), []);
  const marker = compressed.indexOf('excalidraw-plugin');
  const edit = state.update({ changes: { from: marker, to: marker + 17, insert: 'ordinary-property' } }).state;
  assert.deepEqual(getLiveDrawing(edit), []);
});
