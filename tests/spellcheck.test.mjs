import assert from 'node:assert/strict';
import test from 'node:test';
import { markdown } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import nspell from 'nspell';
import fr from 'dictionary-fr';
import en from 'dictionary-en';
import { checkVisibleParagraphs, suggestionsFor } from '../src/js/spellcheck/check.js';
import { visibleSpellcheckParagraphs } from '../src/js/spellcheck/markdown.js';
import { createSpellcheckSettings } from '../src/js/spellcheckSettings.js';

const dictionaries = Object.entries({ fr, en }).map(([language, data]) => {
  const engine = nspell(data);
  return { language, correct: (word) => engine.correct(word), suggest: (word) => engine.suggest(word) };
});

test('suggestions are capped at three, deduplicated and shared between active languages', () => {
  const english = dictionaries.filter((d) => d.language === 'en');
  assert.equal(suggestionsFor('writting', english)[0], 'writing');
  const mixed = suggestionsFor('orthograffe', dictionaries);
  assert.ok(mixed.includes('orthographe'), mixed);
  assert.ok(mixed.length <= 3 && new Set(mixed).size === mixed.length);
  const fake = [
    { suggest: () => ['a', 'b', 'c', 'd'] },
    { suggest: () => ['x', 'a'] },
  ];
  assert.deepEqual(suggestionsFor('w', fake), ['a', 'x', 'b']);
  assert.deepEqual(suggestionsFor('w', [{ suggest: () => [] }]), []);
});

function project(doc, ranges = [{ from: 0, to: doc.length }]) {
  const state = EditorState.create({ doc, extensions: [markdown()] });
  // A real editor finishes this incremental parse in the background.
  assert.ok(ensureSyntaxTree(state, doc.length, 1000));
  return visibleSpellcheckParagraphs(state.update({}).state, ranges);
}

function check(doc, languages = ['fr', 'en'], ranges) {
  return checkVisibleParagraphs(project(doc, ranges), dictionaries.filter((d) => languages.includes(d.language)))
    .map(({ dominant, marks }) => ({ dominant, words: marks.map(({ from, to }) => doc.slice(from, to)) }));
}

test('FR and US English paragraphs keep Unicode offsets and mark only real fixture typos', () => {
  const doc = "Les e\u0301lèves découvrent l’école française, où cette orthograffe est incorrecte.\n" +
    "Ils apprennent à gérer leur porte-monnaie.\n\n" +
    "The teacher's students are writting a beautiful story and they don’t want edits.";
  assert.deepEqual(check(doc), [
    { dominant: 'fr', words: ['orthograffe'] },
    { dominant: 'en', words: ['writting'] },
  ]);
});

test('dominance prioritizes but never restricts acceptance; short and mixed prose can abstain', () => {
  const doc = 'Les élèves français rédigent plusieurs phrases entières, workflow et orthograffe.\n\n' +
    'Les élèves découvrent cette histoire française, with an English sentence and a typo: bonjor.\n\n' +
    'Le design.\n\n' + 'Bonjour bonjour BONJOUR world world WORLD.';
  assert.deepEqual(check(doc), [
    { dominant: 'fr', words: ['orthograffe'] },
    { dominant: null, words: ['bonjor'] },
    { dominant: null, words: [] },
    { dominant: null, words: [] },
  ]);
});

test('changing active dictionaries immediately changes eligibility, including no dictionaries', () => {
  const doc = 'Bonjour les élèves. Beautiful children.';
  assert.deepEqual(check(doc)[0].words, []);
  assert.deepEqual(check(doc, ['fr'])[0].words, ['Beautiful', 'children']);
  assert.deepEqual(check(doc, ['en'])[0].words, ['Bonjour', 'les', 'élèves']);
  assert.deepEqual(check(doc, []), []);
});

test('code, metadata, Markdown targets and technical tokens do not become spelling marks', () => {
  const doc = [
    '\uFEFF---\nunknwon: metadatta\n---',
    '```unexisstent\nconst wrognnn = require("tecknical")\n```',
    '    indendted commant',
    '<!-- commment -->',
    'A `functtion` [[targget|aliass]] ![[figurre.png]] #tagg :shortcodde: [^citte]',
    'HTTP WebView2 myThing git_status std::vec functtion() api-v2 --verbbose src\\fille.txt',
    'https://exampel.org/typpo ftp://mauvais.local/typpo www.exampel.org user@exampel.org',
    '<span data-wrogn="attrribute">phrase</span> &amp;',
    '[lisiblle](targett.md "headerr") et [readabble][referrence]',
    '[referrence]: pagge.md "headding"',
  ].join('\n\n');
  assert.deepEqual(check(doc).flatMap(({ words }) => words), ['lisiblle', 'readabble']);
});

test('only visible source snippets are checked, grouped across gaps in one paragraph', () => {
  const doc = 'Misspellled hors vue.\n\nLes élèves découvrent\nune langue française ' +
    'ghostwordd et accueill dans cette phrase.\n\nHidden typooo.';
  const from = doc.indexOf('Les');
  const gap = doc.indexOf('ghostwordd');
  const to = doc.indexOf('\n\nHidden');
  const ranges = [{ from, to: gap }, { from: gap + 'ghostwordd '.length, to }];
  const paragraphs = project(doc, ranges);
  assert.equal(paragraphs.length, 1);
  assert.equal(paragraphs[0].length, 2);
  assert.deepEqual(check(doc, undefined, ranges), [{ dominant: 'fr', words: ['accueill'] }]);
  // Edges may slice through a wrapped or elided line. Don't mark word fragments.
  assert.deepEqual(check(doc, undefined, [{ from: 4, to: 9 }]), [{ dominant: null, words: [] }]);
});

test('the editor projection and results stay bounded for very large visible text', () => {
  const doc = 'ghostwordd '.repeat(3500);
  const paragraphs = project(doc);
  const sent = paragraphs.flat().map(({ text }) => text).join('');
  assert.ok(sent.length > 0 && sent.length < doc.length);
  const [{ marks }] = checkVisibleParagraphs(paragraphs, dictionaries);
  assert.equal(marks.length, 512);
  assert.ok(marks.every(({ from, to }) => doc.slice(from, to) === 'ghostwordd'));
});

test('spellcheck choices are local, canonically ordered, and persist empty as explicitly disabled', () => {
  const data = new Map([['uiLanguage', 'en']]);
  const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) };
  const settings = createSpellcheckSettings(storage);
  assert.deepEqual(settings.getLanguages(), ['fr', 'en']);
  assert.deepEqual(settings.setLanguages(['en', 'fr', 'en']), { changed: false, persisted: null });
  assert.deepEqual(settings.setLanguages(['fr-CA']), { changed: false, persisted: null });
  assert.deepEqual(settings.setLanguages(['en']), { changed: true, persisted: true });
  data.set('uiLanguage', 'fr');
  assert.deepEqual(createSpellcheckSettings(storage).getLanguages(), ['en']);
  assert.deepEqual(settings.setLanguages([]), { changed: true, persisted: true });
  assert.deepEqual(createSpellcheckSettings(storage).getLanguages(), []);
  data.set('spellcheckLanguages.v1', '{');
  assert.deepEqual(createSpellcheckSettings(storage).getLanguages(), ['fr', 'en']);
  const unavailable = createSpellcheckSettings(null);
  assert.deepEqual(unavailable.setLanguages(['fr']), { changed: true, persisted: false });
  assert.deepEqual(unavailable.getLanguages(), ['fr']);
});
