import test from 'node:test';
import assert from 'node:assert/strict';
import { countText, formatNoteStats, frontmatterBodyStart, isSingular, noteStats } from '../src/js/wordCount.js';
import { MESSAGES } from '../src/js/messages.js';

test('countText counts accented words and code points, excluding line breaks', () => {
  assert.deepEqual(countText(''), { words: 0, chars: 0 });
  assert.deepEqual(countText('Été à Noël'), { words: 3, chars: 10 });
  assert.deepEqual(countText('e\u0301te\u0301'), { words: 1, chars: 3 }, 'decomposed accents count once');
  assert.deepEqual(countText('l’été, peut-être 3.14 !\r\nfin'), { words: 4, chars: 26 });
  assert.deepEqual(countText('# Titre\n- [ ] **tâche** | > --'), { words: 2, chars: 29 });
  assert.equal(countText('😀 ok').chars, 4, 'astral symbols are one character');
});

test('frontmatterBodyStart mirrors the Rust strip_frontmatter rule', () => {
  assert.equal(frontmatterBodyStart('---\na: 1\n---\nbody'), 13);
  assert.equal(frontmatterBodyStart('\uFEFF---\r\na: 1\r\n---\r\nbody'), 17);
  assert.equal(frontmatterBodyStart('---\na: 1\n---'), 12);
  assert.equal(frontmatterBodyStart('---\nnot closed\n'), 0);
  assert.equal(frontmatterBodyStart(' ---\na\n---\n'), 0);
  assert.equal(frontmatterBodyStart('texte'), 0);
});

test('noteStats excludes frontmatter for the note and for a selection', () => {
  const text = '---\ntags: [a, b]\n---\nUn deux trois\n';
  assert.deepEqual(noteStats(text), { words: 3, chars: 13, selection: false });
  assert.deepEqual(noteStats(text, [{ from: 0, to: 0 }]), { words: 3, chars: 13, selection: false });
  assert.deepEqual(noteStats(text, [{ from: 0, to: text.indexOf(' deux') }]), { words: 1, chars: 2, selection: true });
  const deux = text.indexOf('deux');
  assert.deepEqual(noteStats(text, [{ from: deux, to: deux + 4 }, { from: deux + 5, to: deux + 10 }]),
    { words: 2, chars: 9, selection: true });
  assert.deepEqual(noteStats(text, [{ from: 4, to: 10 }]), { words: 0, chars: 0, selection: true });
});

test('formatNoteStats uses FR/EN singular rules and localized numbers', () => {
  const translate = (lang) => (key) => MESSAGES[key][lang === 'en' ? 1 : 0];
  assert.equal(isSingular(0, 'fr'), true);
  assert.equal(isSingular(0, 'en'), false);
  assert.equal(formatNoteStats({ words: 1, chars: 1 }, translate('fr'), 'fr'), '1 mot · 1 caractère');
  assert.equal(formatNoteStats({ words: 0, chars: 0 }, translate('en'), 'en'), '0 words · 0 characters');
  assert.equal(formatNoteStats({ words: 1, chars: 4 }, translate('en'), 'en'), '1 word · 4 characters');
  assert.match(formatNoteStats({ words: 1234, chars: 5678 }, translate('fr'), 'fr'), /^1\s234 mots · 5\s678 caractères$/u);
  assert.equal(formatNoteStats({ words: 1234, chars: 5678 }, translate('en'), 'en'), '1,234 words · 5,678 characters');
});
