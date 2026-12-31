import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, EditorSelection } from '@codemirror/state';
import {
  wrapSelection, toggleLinePrefix, insertSnippet, continueList, wikiLinkContext,
  setHeading, wrapBlock, insertRule, stripFormatting, clearFormatting, nextCase, changeCase,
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

test('heading menu sets H1-H6, toggles the same level off and 0 makes a paragraph', () => {
  const v = makeView('Titre\nSuite', 0, 8);
  setHeading(v, 4);
  assert.equal(text(v), '#### Titre\n#### Suite');
  setHeading(v, 6);
  assert.equal(text(v), '###### Titre\n###### Suite');
  setHeading(v, 6);
  assert.equal(text(v), 'Titre\nSuite');
  const one = makeView('## Deux', 3);
  setHeading(one, 1);
  assert.equal(text(one), '# Deux');
  setHeading(one, 0);
  assert.equal(text(one), 'Deux');
});

test('highlight wraps with == and code/math blocks wrap the selection on their own lines', () => {
  const h = makeView('mot', 0, 3);
  wrapSelection(h, '==');
  assert.equal(text(h), '==mot==');
  const code = makeView('avant x = 1 après', 6, 11);
  wrapBlock(code, '```');
  assert.equal(text(code), 'avant \n```\nx = 1\n```\n après');
  assert.equal(code.state.sliceDoc(code.state.selection.main.from, code.state.selection.main.to), 'x = 1');
  const math = makeView('', 0);
  wrapBlock(math, '$$');
  assert.equal(text(math), '$$\n\n$$');
  assert.equal(math.state.selection.main.anchor, 3);
});

test('horizontal rule never turns the previous line into a setext heading', () => {
  const v = makeView('Paragraphe', 3);
  insertRule(v);
  assert.equal(text(v), 'Paragraphe\n\n---\n');
  const blank = makeView('Texte\n', 6);
  insertRule(blank);
  assert.equal(text(blank), 'Texte\n\n---\n');
  const empty = makeView('', 0);
  insertRule(empty);
  assert.equal(text(empty), '---\n');
});

test('clear formatting strips inline markers and heading/quote prefixes but keeps snake_case and links', () => {
  assert.equal(stripFormatting('## **Gras** *ital* ~~barré~~ ==surligné== `code` __fort__ _em_ snake_case [l](u)'),
    'Gras ital barré surligné code fort em snake_case [l](u)');
  assert.equal(stripFormatting('> > citation **x**\n- liste'), 'citation x\n- liste');
  const v = makeView('# Titre **gras**\nautre', 3);
  clearFormatting(v);
  assert.equal(text(v), 'Titre gras\nautre');
});

test('change case cycles UPPER, Title, lower on the selection or the word at the cursor', () => {
  assert.equal(nextCase('été chaud'), 'ÉTÉ CHAUD');
  assert.equal(nextCase('ÉTÉ CHAUD'), 'Été Chaud');
  assert.equal(nextCase('Été Chaud'), 'été chaud');
  const v = makeView('un mot ici', 4);
  changeCase(v);
  assert.equal(text(v), 'un MOT ici');
});

test('embed completion offers attachments only after ![[ with unique basenames', () => {
  const notes = [{ name: 'Note', relativePath: 'Note.md' }];
  const files = [{ relativePath: 'img/a.png' }, { relativePath: 'x/b.png' }, { relativePath: 'y/b.png' }];
  const embed = makeView('![[', 3);
  const res = wikiLinkContext({ state: embed.state, pos: 3 }, notes, files);
  assert.deepEqual(res.options.map((o) => o.label), ['a.png', 'x/b.png', 'y/b.png', 'Note']);
  res.options[0].apply(embed, res.options[0], res.from, 3);
  assert.equal(text(embed), '![[a.png]]');
  const link = makeView('[[', 2);
  assert.deepEqual(wikiLinkContext({ state: link.state, pos: 2 }, notes, files).options.map((o) => o.label), ['Note']);
});
