import assert from 'node:assert/strict';
import test from 'node:test';
import { autocompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { history, redo, undo, undoDepth } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec } from '@codemirror/state';
import { keymap, runScopeHandlers } from '@codemirror/view';
import { getTableContext, runTableAction, tableEditingKeymap } from '../src/js/tableEditing.js';

const table = '| Name | Value |\n| :--- | ---: |\n| Écho | 10 |\n| Lima | 2 |';

// Use CodeMirror's real state/transaction/history/keymap without mounting a DOM.
function editor(marked, extensions = [], language = markdown()) {
  const normal = marked.replace(/\r\n/g, '\n');
  const anchor = Math.max(0, normal.indexOf('¦'));
  const view = {
    state: EditorState.create({
      doc: marked.replace('¦', ''),
      selection: { anchor },
      extensions: [language, history(), ...extensions, tableEditingKeymap],
    }),
    updates: [],
    dispatch(spec) {
      const tr = spec.startState ? spec : view.state.update(spec);
      view.updates.push(tr);
      view.state = tr.state;
    },
  };
  return view;
}

const context = (view) => getTableContext(view.state);
const source = (view) => view.state.doc.toString();
const at = (text, token) => text.replace(token, `¦${token}`);
function go(view, token, delta = 0) {
  const pos = source(view).indexOf(token);
  assert.notEqual(pos, -1, token);
  view.dispatch({ selection: { anchor: pos + delta } });
}
function action(view, id, options) {
  assert.deepEqual(runTableAction(view, id, options), { ok: true }, id);
}
function unchanged(view, id, reason, options) {
  const before = view.state;
  assert.deepEqual(runTableAction(view, id, options), { ok: false, reason }, id);
  assert.equal(view.state, before, 'failed command does not dispatch');
}
function key(view, name, modifiers = {}) {
  return runScopeHandlers(view, {
    key: name, keyCode: { Tab: 9, Enter: 13 }[name], preventDefault() {}, ...modifiers,
  }, 'editor');
}
function cell(view, row, column) {
  assert.deepEqual([context(view)?.row, context(view)?.column], [row, column]);
}

test('context uses GFM block structure even with markdown() in the editor', () => {
  const marked = at(table, '10');
  const plain = editor(marked);
  const gfm = editor(marked, [], markdown({ base: markdownLanguage }));
  assert.equal(syntaxTree(plain.state).topNode.firstChild.name, 'Paragraph');
  assert.equal(syntaxTree(gfm.state).topNode.firstChild.name, 'Table');
  const expected = {
    row: 1, column: 1, rows: [['Name', 'Value'], ['Écho', '10'], ['Lima', '2']],
    alignments: ['left', 'right'],
  };
  assert.deepEqual(context(plain), expected);
  assert.deepEqual(context(gfm), expected);
  go(plain, 'Name');
  cell(plain, 0, 0);
  go(plain, ':---');
  assert.equal(context(plain), null, 'the delimiter is not an editable row');
});

test('format pads short rows and canonicalizes alignment without crossing neighboring blocks', () => {
  const before = '## Avant | titre\n\nPrécédent\n\n';
  const after = '\n# Après | titre\nUn paragraphe\n\n| A | B |\n|---|---|\n| c | d |\n';
  const view = editor(`${before}Nom|Valeur\n:--|--:\nse¦ul |\n| | 2 |${after}`);
  assert.deepEqual(context(view).rows, [['Nom', 'Valeur'], ['seul', ''], ['', '2']]);
  action(view, 'format');
  assert.equal(source(view), `${before}| Nom  | Valeur |\n| :--- | -----: |\n| seul |        |\n|      | 2      |${after}`);
  cell(view, 1, 0);
  assert.equal(view.state.doc.sliceString(view.state.selection.main.head - 2, view.state.selection.main.head + 2), 'seul');
  const tr = view.updates[0];
  assert.equal(view.updates.length, 1);
  tr.changes.iterChanges((from, to) => assert.deepEqual([from, to], [before.length, tr.startState.doc.length - after.length]));
  action(view, 'format');
  assert.equal(view.updates.length, 1, 'format is idempotent');
});

test('surplus, pipe-less continuation, nested table and ambiguous adjacent blocks are not rewritten', () => {
  for (const [body, reason] of [
    ['| extra | raw | cell |', 'unsafe-table'],
    ['un paragraphe sans séparation', 'unsafe-table'],
    ['    x | y', 'unsafe-table'],
    ['3. ordered | list', 'unsafe-table'],
    ['[ref]: /somewhere "a|b"', 'unsafe-table'],
    ['| Another | table |\n|---|---|', 'unsafe-table'],
    ['|', 'unsafe-table'],
    ['> | quoted | text |', null],
  ]) {
    const view = editor(`| A¦ | B |\n|---|---|\n| x | y |\n${body}`);
    if (reason) {
      assert.equal(context(view), null, body);
      for (const id of ['format', 'delete-column', 'delete-row', 'next-cell', 'export-csv']) unchanged(view, id, reason);
    } else {
      action(view, 'align-center');
      assert.ok(source(view).endsWith(`\n${body}`));
    }
  }
  for (const prefix of ['Texte avant\n', '> citation\n', '- liste\n', '1. liste\n']) {
    unchanged(editor(prefix + at(table, 'Name')), 'format', 'unsafe-table');
  }
  for (const nested of [
    '> | A¦ | B |\n> |---|---|\n> | x | y |',
    '- | A¦ | B |\n  |---|---|\n  | x | y |',
    '1. item\n\n   > | A¦ | B |\n   > |---|---|',
    '    | A¦ | B |\n    |---|---|',
    `\`\`\`md\n${at(table, 'Name')}\n\`\`\``,
    `~~~md\n${at(table, 'Name')}`,
    `<div>\n${at(table, 'Name')}\n</div>`,
    `<!--\n${at(table, 'Name')}\n-->`,
  ]) {
    const view = editor(nested);
    assert.equal(context(view), null, nested);
    unchanged(view, 'format', 'not-in-table');
  }
});

test('frontmatter is protected, including BOM, open YAML and competing YAML/Rust closers', () => {
  const yaml = `\uFEFF---\nkey: value\n\n${table}\n`;
  for (const ending of ['', '---\n# après', '...\n\n# après', '...\n\n---\n# après']) {
    const view = editor(`${at(yaml, 'Name')}${ending}`);
    assert.equal(context(view), null);
    unchanged(view, 'format', 'not-in-table');
    unchanged(view, 'insert', 'unsafe-insert');
  }
  const shadowed = editor(`${yaml}...\n\n${at(table, 'Name')}\n\n---\n`);
  assert.equal(context(shadowed), null, 'Rust finds the later exact --- and strips both apparent tables');
  unchanged(shadowed, 'insert', 'unsafe-insert');
  for (const prefix of ['\uFEFF---\nkey: value\n---\n', '---\nkey: value\n...\n\n', '\uFEFF']) {
    const view = editor(prefix + at(table, 'Écho'));
    action(view, 'align-center');
    assert.ok(source(view).startsWith(prefix));
    cell(view, 1, 0);
  }
});

test('wiki aliases (including image embeds) and escaped GFM pipes remain verbatim in Markdown', () => {
  const view = editor([
    '| [[Répertoire/Note#Partie|Titre|étendu]] | ![[image.png|Un visuel]] |',
    '| --- | --- |',
    String.raw`| un\|deux | ` + '`a\\|b` |',
    String.raw`| [[Folder/Note\|alias]] | [[Note|]] ¦|`,
  ].join('\n'));
  const original = [
    ['[[Répertoire/Note#Partie|Titre|étendu]]', '![[image.png|Un visuel]]'],
    [String.raw`un\|deux`, '`a\\|b`'],
    [String.raw`[[Folder/Note\|alias]]`, '[[Note|]]'],
  ];
  assert.deepEqual(context(view).rows, original);
  action(view, 'move-column-left');
  assert.deepEqual(context(view).rows, original.map(([a, b]) => [b, a]));
  cell(view, 2, 0);
  assert.deepEqual(runTableAction(view, 'export-csv'), {
    ok: true,
    csv: '![[image.png|Un visuel]],[[Répertoire/Note#Partie|Titre|étendu]]\r\n`a|b`,un|deux\r\n[[Note|]],[[Folder/Note\\|alias]]',
  });
});

test('unescaped literal pipes and even backslash runs are refused even with matching widths', () => {
  for (const raw of [
    '`a|b`', '`[[Note|alias]]`', '<i data-text="a|b">', '[a|b](path.md)',
    '[go](/[[Note|alias]])', '<!-- a|b -->', String.raw`\[[Note|alias]]`,
    String.raw`a\\|b`, '<http://example.test/a|b>',
  ]) {
    const view = editor(`| ${raw} | other¦ |\n|---|---|---|`);
    assert.equal(context(view), null, raw);
    unchanged(view, 'format', 'unsafe-table');
  }
  const odd = editor(String.raw`| a\\\|b | oth¦er |` + '\n|---|---|');
  action(odd, 'format');
  assert.deepEqual(context(odd).rows[0], [String.raw`a\\\|b`, 'other']);
  assert.equal(runTableAction(odd, 'export-csv').csv, String.raw`a\\|b,other`);
});

test('insert uses localized headers and adds a separate block without changing existing text', () => {
  const view = editor('Paragraphe avant\n  ¦\n# Après');
  action(view, 'insert', { headers: ['Nom', '[Valeur] | unité', 'État'] });
  assert.deepEqual(context(view), {
    row: 1, column: 0,
    rows: [['Nom', String.raw`\[Valeur\] \| unité`, 'État'], ['', '', '']],
    alignments: ['none', 'none', 'none'],
  });
  assert.ok(source(view).startsWith('Paragraphe avant\n\n|'));
  assert.ok(source(view).endsWith('|\n\n  \n# Après'));
  assert.equal(view.updates.length, 1);
  view.updates[0].changes.iterChanges((from, to) => assert.equal(from, to));
  assert.ok(undo(view));
  assert.equal(source(view), 'Paragraphe avant\n  \n# Après');
  for (const marked of ['¦', '\uFEFF¦', '¦# Titre', 'Dernière ligne¦', '```\nsource\n```¦', `${table}\n¦`]) {
    const adjacent = editor(marked);
    action(adjacent, 'insert');
    assert.deepEqual(context(adjacent).rows[0], ['Column 1', 'Column 2']);
    if (marked.startsWith('\uFEFF')) assert.ok(source(adjacent).startsWith('\uFEFF|'));
  }
});

test('insert refuses selection, mid-line, nested/open blocks and invalid labels', () => {
  for (const marked of [
    'para¦graph', 'première ligne¦\nsuite du paragraphe', '```\n¦\ncode\n```',
    '~~~\ncode\n¦', '<script>\n¦\n</script>', '<!--\n¦\n-->',
    '    code\n¦\n    autre', 'Texte¦\n---\n', '- premier\n¦\n- second',
    '> première ligne\n> ¦\n> dernière ligne', '---\nclé: valeur\n¦',
    `> citation\n¦${table}`, `- liste¦\n${table}`,
    at(table, 'Écho'),
  ]) {
    unchanged(editor(marked), 'insert', 'unsafe-insert');
  }
  const view = editor('a¦bc');
  view.dispatch({ selection: { anchor: 0, head: 2 } });
  unchanged(view, 'insert', 'unsafe-selection');
  for (const headers of [['Only'], ['A', ''], ['A', 'B\nC'], ['A', undefined], Array(2)]) {
    unchanged(editor('¦'), 'insert', 'invalid-options', { headers });
  }
  unchanged(editor('¦'), 'insert', 'table-too-large', { headers: Array(50_001).fill('A') });
});

test('row commands move body rows, protect the header and keep selection with the row', () => {
  const view = editor(at(table, '10'));
  action(view, 'move-row-down');
  cell(view, 2, 1);
  assert.deepEqual(context(view).rows, [['Name', 'Value'], ['Lima', '2'], ['Écho', '10']]);
  unchanged(view, 'move-row-down', 'boundary');
  action(view, 'move-row-up');
  cell(view, 1, 1);
  unchanged(view, 'move-row-up', 'boundary');
  action(view, 'add-row');
  cell(view, 2, 1);
  assert.deepEqual(context(view).rows[2], ['', '']);
  action(view, 'delete-row');
  assert.deepEqual(context(view).rows, [['Name', 'Value'], ['Écho', '10'], ['Lima', '2']]);
  go(view, 'Name');
  unchanged(view, 'delete-row', 'boundary');
  unchanged(view, 'move-row-down', 'boundary');
  action(view, 'add-row');
  cell(view, 1, 0);
  assert.deepEqual(context(view).rows[1], ['', '']);
});

test('column operations move alignments and reselect the appropriate surviving/new cell', () => {
  const view = editor(at(table, 'Écho'));
  unchanged(view, 'move-column-left', 'boundary');
  action(view, 'move-column-right');
  cell(view, 1, 1);
  assert.deepEqual(context(view).alignments, ['right', 'left']);
  assert.deepEqual(context(view).rows[1], ['10', 'Écho']);
  action(view, 'move-column-left');
  cell(view, 1, 0);
  action(view, 'add-column');
  cell(view, 1, 1);
  assert.deepEqual(context(view).rows[1], ['Écho', '', '10']);
  for (const align of ['center', 'right', 'left', 'none']) {
    action(view, `align-${align}`);
    assert.equal(context(view).alignments[1], align);
  }
  action(view, 'delete-column');
  cell(view, 1, 1);
  action(view, 'delete-column');
  cell(view, 1, 0);
  assert.deepEqual(context(view).rows, [['Name'], ['Écho'], ['Lima']]);
  unchanged(view, 'delete-column', 'boundary');
  go(view, 'Écho');
  action(view, 'delete-row');
  action(view, 'delete-row');
  assert.deepEqual(context(view).rows, [['Name']]);
});

test('sort is locale-aware, numeric, stable in both directions and follows the selected body row', () => {
  for (const locale of ['fr', 'en']) {
    const view = editor('| Clé | ID |\n|---|---|\n| É10 | Z |\n| ¦é2 | 🙂 |\n| E2 | B |\n| a | C |');
    action(view, 'sort-asc', { locale });
    assert.deepEqual(context(view).rows.map(([key]) => key), ['Clé', 'a', 'é2', 'E2', 'É10']);
    action(view, 'sort-desc', { locale });
    assert.deepEqual(context(view).rows.map(([key]) => key), ['Clé', 'É10', 'é2', 'E2', 'a']);
    cell(view, 2, 0);
  }
  const view = editor(at(table, '10'));
  unchanged(view, 'sort-asc', 'invalid-options', { locale: 'not_valid' });
  action(view, 'sort-asc');
  cell(view, 2, 1);
  assert.deepEqual(context(view).rows[2], ['Écho', '10']);
});

test('CSV uses commas, CRLF, RFC quoting, Markdown pipes and a formula-text guard; no dispatch', () => {
  const view = editor([
    '| Choix¦ | Texte | Calcul |',
    '|---|---|---|',
    String.raw`| a\|b | "Bonjour", toi | =1+1 |`,
    '| [[Note|Titre]] | **brut** | \u200B@SUM(A1) |',
    '| -2 | ＋2 |',
  ].join('\n'), [EditorState.readOnly.of(true)]);
  assert.deepEqual(runTableAction(view, 'export-csv'), {
    ok: true,
    csv: 'Choix,Texte,Calcul\r\na|b,"""Bonjour"", toi",\'=1+1\r\n[[Note|Titre]],**brut**,\'\u200B@SUM(A1)\r\n\'-2,\'＋2,',
  });
  assert.equal(view.updates.length, 0);
  unchanged(view, 'format', 'read-only');
});

test('Tab, Shift+Tab and Enter navigate columns, wrap rows and append at the end', () => {
  const view = editor('| A¦ | 🧪 B |\n|---|---|\n| x | y |');
  assert.equal(key(view, 'Tab', { shiftKey: true }), true);
  assert.equal(view.updates.length, 0);
  assert.equal(key(view, 'Tab'), true);
  cell(view, 0, 1);
  assert.equal(view.state.doc.sliceString(view.state.selection.main.head, view.state.selection.main.head + 2), '🧪');
  assert.equal(key(view, 'Tab'), true);
  cell(view, 1, 0);
  assert.equal(key(view, 'Tab', { shiftKey: true }), true);
  cell(view, 0, 1);
  assert.equal(key(view, 'Enter'), true);
  cell(view, 1, 1);
  assert.equal(key(view, 'Enter'), true);
  cell(view, 2, 1);
  assert.equal(key(view, 'Tab'), true);
  cell(view, 3, 0);
  assert.deepEqual(context(view).rows, [['A', '🧪 B'], ['x', 'y'], ['', ''], ['', '']]);
});

test('keymap leaves completion, IME, modifier chords, read-only, and outside-table actions alone', () => {
  let fallbacks = 0;
  const fallback = () => { fallbacks++; return true; };
  const existing = Prec.high(keymap.of([
    { key: 'Tab', run: fallback }, { key: 'Enter', run: fallback }, { key: 'Ctrl-Enter', run: fallback },
  ]));
  const view = editor(at(table, '10'), [existing, autocompletion({ override: [() => null] })]);
  assert.equal(key(view, 'Enter', { ctrlKey: true }), true);
  assert.equal(key(view, 'Tab', { ctrlKey: true }), false);
  assert.equal(view.updates.length, 0);
  assert.equal(fallbacks, 1);
  view.compositionStarted = true;
  unchanged(view, 'next-cell', 'input-active');
  assert.equal(key(view, 'Tab'), true);
  view.compositionStarted = false;
  assert.ok(startCompletion(view));
  assert.equal(completionStatus(view.state), 'pending');
  unchanged(view, 'next-row', 'input-active');
  assert.equal(key(view, 'Enter'), true);
  for (const out of [
    editor('une ligne ¦ordinaire', [existing]),
    editor(at(table, '10'), [existing, EditorState.readOnly.of(true)]),
  ]) {
    assert.equal(key(out, 'Tab'), true, 'existing key binding gets control');
    assert.equal(out.updates.length, 0);
  }
  assert.equal(fallbacks, 5);
  assert.equal(context(view).column, 1);
});

test('autoformat happens only on commands and undo isolates the command from adjacent typing', () => {
  const view = editor('| a | b |\n|---|---|\n| x¦ | y |');
  function type(text) {
    view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' });
  }
  type('1');
  const typed = source(view);
  const typedAt = view.state.selection.main.head;
  assert.equal(typed, '| a | b |\n|---|---|\n| x1 | y |');
  assert.equal(undoDepth(view.state), 1);
  assert.equal(key(view, 'Enter'), true);
  const structured = source(view);
  assert.equal(undoDepth(view.state), 2);
  assert.equal(view.updates.length, 2, 'format and row addition are one transaction');
  type('2');
  assert.equal(undoDepth(view.state), 3);
  assert.ok(undo(view));
  assert.equal(source(view), structured);
  assert.ok(undo(view));
  assert.equal(source(view), typed);
  assert.equal(view.state.selection.main.head, typedAt);
  assert.ok(undo(view));
  assert.equal(source(view), '| a | b |\n|---|---|\n| x | y |');
  assert.ok(redo(view));
  assert.equal(source(view), typed);
});

test('multiple carets are refused and CRLF-configured states preserve line serialization', () => {
  const view = editor(at(table, 'Name'), [EditorState.allowMultipleSelections.of(true)]);
  view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(9)]) });
  assert.equal(context(view), null);
  unchanged(view, 'add-row', 'unsafe-selection');
  unchanged(view, 'unknown', 'unknown-action');
  const crlf = editor(at(table, 'Écho').replaceAll('\n', '\r\n'), [EditorState.lineSeparator.of('\r\n')]);
  action(crlf, 'add-row');
  assert.equal(crlf.state.doc.lines, 5);
  assert.match(crlf.state.sliceDoc(), /\|\r\n\|/);
  assert.equal(crlf.state.sliceDoc().replaceAll('\r\n', '').includes('\n'), false);
  cell(crlf, 2, 0);
});
