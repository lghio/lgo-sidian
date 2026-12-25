import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, EditorSelection } from '@codemirror/state';
import {
  wrapSelection, toggleLinePrefix, insertSnippet, continueList, wikiLinkContext,
} from '../src/js/formatting.js';

function makeView(doc, from = doc.length, to = from) {
  return {
    state: EditorState.create({ doc, selection: EditorSelection.range(from, to) }),
    dispatch(spec) { this.state = this.state.update(spec).state; },
  };
}

const text = (v) => v.state.doc.toString();

test('bold wraps and unwraps selection', () => {
  const v = makeView('Bonjour le monde', 0, 7);
  wrapSelection(v, '**');
  assert.equal(text(v), '**Bonjour** le monde');
  assert.equal(v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to), 'Bonjour');
  wrapSelection(v, '**');
  assert.equal(text(v), 'Bonjour le monde');
});

test('italic, strike and code wrapping', () => {
  const v = makeView('texte', 0, 5);
  wrapSelection(v, '*');
  assert.equal(text(v), '*texte*');
  const s = makeView('texte', 0, 5);
  wrapSelection(s, '~~');
  assert.equal(text(s), '~~texte~~');
  const c = makeView('code', 0, 4);
  wrapSelection(c, '`');
  assert.equal(text(c), '`code`');
});

test('heading toggle H1 -> H2 -> plain', () => {
  const v = makeView('Titre', 2);
  toggleLinePrefix(v, '#{1,6}\\s+', '# ');
  assert.equal(text(v), '# Titre');
  toggleLinePrefix(v, '#{1,6}\\s+', '## ');
  assert.equal(text(v), '## Titre');
  toggleLinePrefix(v, '#{1,6}\\s+', '## ');
  assert.equal(text(v), 'Titre');
});

test('list, task and quote prefixes toggle on multiple lines', () => {
  const v = makeView('A\nB', 0, 3);
  toggleLinePrefix(v, '[-*+]\\s+(\\[[ xX]\\]\\s)?', '- [ ] ');
  assert.equal(text(v), '- [ ] A\n- [ ] B');
  toggleLinePrefix(v, '>\\s?', '> ');
  assert.equal(text(v), '> - [ ] A\n> - [ ] B');
});

test('Enter continues bullet, numbered and task lists', () => {
  const bullet = makeView('- un élément', 12);
  assert.equal(continueList(bullet), true);
  assert.equal(text(bullet), '- un élément\n- ');

  const numbered = makeView('2. deuxième', 11);
  assert.equal(continueList(numbered), true);
  assert.equal(text(numbered), '2. deuxième\n3. ');

  const task = makeView('- [x] fait', 10);
  assert.equal(continueList(task), true);
  assert.equal(text(task), '- [x] fait\n- [ ] ');
});

test('Enter on an empty list item removes the marker; plain line is ignored', () => {
  const empty = makeView('- ', 2);
  assert.equal(continueList(empty), true);
  assert.equal(text(empty), '');
  const plain = makeView('Paragraphe', 10);
  assert.equal(continueList(plain), false);
  assert.equal(text(plain), 'Paragraphe');
});

test('wiki-link autocomplete triggers only after [[ and offers vault files', () => {
  const notes = [
    { name: 'Bienvenue', relativePath: 'Bienvenue.md' },
    { name: 'Exemple de rendu', relativePath: 'Exemple de rendu.md' },
  ];
  const ctx = makeView('Voir [[Bi', 9);
  const res = wikiLinkContext({ state: ctx.state, pos: 9 }, notes);
  assert.ok(res);
  assert.equal(res.from, 7);
  assert.deepEqual(res.options.map((o) => o.label), ['Bienvenue', 'Exemple de rendu']);
  res.options[0].apply(ctx, res.options[0], res.from, 9);
  assert.equal(text(ctx), 'Voir [[Bienvenue]]');
  assert.equal(wikiLinkContext({ state: ctx.state, pos: 4 }, notes), null);
});

test('table snippet is inserted with cursor in first cell', () => {
  const v = makeView('', 0);
  insertSnippet(v, '| A | B |\n| :--- | :--- |\n|  |  |\n', 2);
  assert.ok(text(v).startsWith('| A | B |'));
  assert.equal(v.state.selection.main.anchor, 2);
});
