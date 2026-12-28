import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { createEmbeddedDiagram, newDiagramPath, planDiagramEmbed } from '../src/js/diagrams/insertDiagram.js';
import { loadDiagramEngine } from '../src/js/diagrams/engines.js';
import { EMPTY as EMPTY_DRAWIO } from '../src/js/diagrams/drawioModel.js';
import { inlineDiagramContext, inlineDiagramField, setDiagramAnchor } from '../src/js/diagrams/inlineDiagramField.js';
import { liveEmbedContext, livePreviewBlockField } from '../src/js/livePreview.js';
import { MESSAGES } from '../src/js/messages.js';

const formats = ['excalidraw', 'drawio'];
const path = 'Diagram-123.excalidraw';
const embed = `![[${path}]]`;
const editorState = (doc, anchor, head = anchor, extensions = []) =>
  EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown(), ...extensions] });

test('both toolbar formats get a unique native filename at the vault root', () => {
  for (const format of formats) {
    const path = newDiagramPath(format);
    assert.match(path, new RegExp(`^Diagram-[a-f0-9]{24}\\.${format}$`));
    assert.notEqual(newDiagramPath(format), path);
  }
});

test('the draw.io toolbar label is available in French and English', () => {
  assert.deepEqual(MESSAGES.newDrawio, ['Nouveau dessin draw.io', 'New draw.io drawing']);
});

for (const format of formats) {
  const path = `Diagram-123.${format}`;
  const embed = `![[${path}]]`;

  test(`new ${format} inserts a standalone block at the selection head without deleting any text`, () => {
    for (const [doc, anchor, head, expected] of [
      ['', 0, 0, embed],
      ['avant après', 0, 5, `avant\n\n${embed}\n\n après`],
      ['avant après', 11, 6, `avant \n\n${embed}\n\naprès`],
      ['avant\n\naprès', 7, 7, `avant\n\n${embed}\n\naprès`],
      ['avant', 0, 0, `${embed}\n\navant`],
      ['avant', 5, 5, `avant\n\n${embed}`],
    ]) {
      const state = editorState(doc, anchor, head);
      const plan = planDiagramEmbed(state, path);
      assert.ok(plan);
      const { state: inserted } = state.update({ changes: plan.changes, selection: { anchor: plan.cursor } });
      assert.equal(inserted.doc.toString(), expected);
      assert.equal(inserted.doc.lineAt(plan.anchor).text, embed);
      assert.equal(plan.changes.from, head);
      assert.equal(plan.changes.to, undefined);
    }
  });

  test(`new ${format} refuses source positions that cannot yield a rendered block`, () => {
    for (const doc of ['---\nkey: ↓value\n---\n', '```md\ncode↓\n```', '    co↓de', 'text `co↓de`',
      '<div>\nco↓de\n</div>', '```\n\n↓']) {
      assert.equal(planDiagramEmbed(editorState(doc.replace('↓', ''), doc.indexOf('↓')), path), null, doc);
    }
    assert.equal(planDiagramEmbed(editorState('text', 1, 1, [EditorState.readOnly.of(true)]), path), null);
  });
}

test('a native Excalidraw embed has an inline trigger, switches to a slot, then restores Live Preview', () => {
  const state = editorState(`---\n${embed}\n---\n\n\`\`\`\n${embed}\n\`\`\`\n\n${embed}\n\nText`, 0, 0, [
    inlineDiagramField, inlineDiagramContext.of({ language: () => 'en' }),
    liveEmbedContext.of({}), livePreviewBlockField,
  ]);
  const widgets = (state) => {
    const result = [];
    state.field(inlineDiagramField).decorations.between(0, state.doc.length,
      (pos, _, { widget }) => result.push([pos, widget.path, widget.active]));
    return result;
  };
  const line = state.doc.line(9);
  assert.deepEqual(widgets(state), [[line.to, path, false]]);
  const previewSize = state.field(livePreviewBlockField).size;
  const opened = state.update({ effects: setDiagramAnchor.of({ path, position: line.from }) }).state;
  assert.deepEqual(widgets(opened), [[line.to, path, true]]);
  assert.equal(opened.field(livePreviewBlockField).size, previewSize - 1);
  const closed = opened.update({ effects: setDiagramAnchor.of(null) }).state;
  assert.deepEqual(widgets(closed), widgets(state));
  assert.equal(closed.field(livePreviewBlockField).size, previewSize);
});

function workflow(format = 'excalidraw') {
  const calls = [];
  let current = true;
  const path = `Diagram-123.${format}`;
  const diagram = { relativePath: path, content: format === 'drawio' ? EMPTY_DRAWIO : '{}', revision: '1' };
  const options = {
    path, root: 'fixture', isCurrent: () => current,
    loadEngine: async (engineFormat) => {
      calls.push(['engine', engineFormat]);
      return engineFormat === 'drawio' ? loadDiagramEngine(engineFormat) : { empty: () => '{}' };
    },
    create: async (...args) => { calls.push(['create', ...args]); return diagram; },
    insert: () => { calls.push(['insert']); return 0; },
    open: (...args) => calls.push(['open', ...args]),
  };
  return { calls, options, diagram, leave: () => { current = false; } };
}

test('creates the native file with the matching engine before inserting and opening it', async () => {
  for (const format of formats) {
    const { calls, options, diagram } = workflow(format);
    assert.equal(await createEmbeddedDiagram(options), 'opened');
    assert.deepEqual(calls, [
      ['engine', format], ['create', options.path, diagram.content, 'fixture'], ['insert'], ['open', diagram, 0],
    ]);
  }
});

test('a failed creation, or a stale note before or during creation, cannot change the editor', async () => {
  for (const format of formats) {
    const before = workflow(format);
    const loading = createEmbeddedDiagram(before.options);
    before.leave();
    assert.equal(await loading, 'stale');
    assert.deepEqual(before.calls.map(([call]) => call), ['engine']);

    const during = workflow(format);
    const create = during.options.create;
    during.options.create = (...args) => { during.leave(); return create(...args); };
    assert.equal(await createEmbeddedDiagram(during.options), 'detached');
    assert.deepEqual(during.calls.map(([call]) => call), ['engine', 'create']);

    const failed = workflow(format);
    failed.options.create = async () => { throw new Error('CONFLICT: file exists'); };
    await assert.rejects(createEmbeddedDiagram(failed.options), /CONFLICT/);
    assert.deepEqual(failed.calls.map(([call]) => call), ['engine']);
  }
});
