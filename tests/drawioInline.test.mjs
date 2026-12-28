import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { inlineDiagramContext, inlineDiagramField, setDiagramAnchor } from '../src/js/diagrams/inlineDiagramField.js';
import { isEditorPort } from '../src/js/diagrams/drawioOfficial.js';
import { blockDiagramPath } from '../src/js/diagrams/paths.js';

test('inline .drawio paths are standalone, canonical and alias-aware', () => {
  assert.equal(blockDiagramPath('   ![[Folder/Plan é.DRAWIO|alias]]'), 'Folder/Plan é.DRAWIO');
  for (const line of ['pre ![[A.drawio]]', '[[A.drawio]]', '![[../A.drawio]]', '![[A.excalidraw.md]]',
    '![[A.drawio#page]]', '    ![[A.drawio]]', '![[A.drawio]] text']) {
    assert.equal(blockDiagramPath(line), null, line);
  }
});

test('inline slot ignores fenced code and frontmatter, survives cursor moves and tracks edit offsets', () => {
  const state = EditorState.create({
    doc: '---\n![[hidden.drawio]]\n---\n\n```\n![[code.drawio]]\n```\n\n![[A.drawio|alias]]\n\nAfter',
    extensions: [markdown(), inlineDiagramField, inlineDiagramContext.of({ language: () => 'en' })],
  });
  const widgets = (current) => {
    const result = [];
    current.field(inlineDiagramField).decorations.between(0, current.doc.length, (from, to, deco) => {
      assert.equal(from, to);
      result.push([from, deco.widget.path, deco.widget.active]);
    });
    return result;
  };
  const line = state.doc.line(9);
  assert.deepEqual(widgets(state), [[line.to, 'A.drawio', false]]);
  const opened = state.update({ effects: setDiagramAnchor.of({ path: 'A.drawio', position: line.from }) }).state;
  const cursor = opened.update({ selection: { anchor: line.from } }).state;
  assert.equal(cursor.field(inlineDiagramField), opened.field(inlineDiagramField));
  const moved = cursor.update({ changes: { from: 0, insert: '\n\n' } }).state;
  assert.deepEqual(widgets(moved).filter((entry) => entry[2]), [[line.to + 2, 'A.drawio', true]]);
  const removed = moved.update({ changes: { from: line.from + 2, to: line.to + 2, insert: 'plain text' } }).state;
  assert.equal(widgets(removed).some((entry) => entry[2]), false);
  assert.equal(removed.field(inlineDiagramField).anchor.path, 'A.drawio', 'draft must remain addressable');
});

test('the draw.io channel accepts only a port from the expected opaque iframe and nonce', () => {
  const source = {};
  const message = { source, origin: 'null', data: { type: 'lgo-drawio-port', id: 'nonce' }, ports: [{}] };
  assert.equal(isEditorPort(message, source, 'nonce'), true);
  for (const change of [{ origin: 'https://example.test' }, { source: {} }, { ports: [] }, { data: null },
    { data: { type: 'lgo-drawio-port', id: 'other' } }]) {
    assert.equal(isEditorPort({ ...message, ...change }, source, 'nonce'), false);
  }
});
