import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLru, findInlineMath, isMermaidFence, mathBlockAt, mermaidTheme, shortErrorMessage,
} from '../src/js/richContent.js';

const tex = (text) => findInlineMath(text).map(({ tex: value, display }) => [value, display]);

test('inline math follows the Obsidian/comrak dollar rules', () => {
  assert.deepEqual(tex('Euler $e^{i\\pi}+1=0$ fin'), [['e^{i\\pi}+1=0', false]]);
  assert.deepEqual(tex('A $$x^2$$ B'), [['x^2', true]]);
  assert.deepEqual(tex('$a$ et $b$'), [['a', false], ['b', false]]);
  assert.deepEqual(findInlineMath('x $a$ y')[0], { from: 2, to: 5, tex: 'a', display: false });
  assert.deepEqual(tex('Prix $5 and $6'), []);
  assert.deepEqual(tex('$ a$ puis $a $'), []);
  assert.deepEqual(tex('$a$5'), []);
  assert.deepEqual(tex('\\$x\\$ échappé'), []);
  assert.deepEqual(tex('$a\\$b$'), [['a\\$b', false]]);
  assert.deepEqual(tex('$$$x$$$'), []);
  assert.deepEqual(tex('$$ $$'), [[' ', true]]);
});

test('inline math is never found inside code spans', () => {
  assert.deepEqual(tex('`$x$` et ``a $y$ ` b`` puis $z$'), [['z', false]]);
  assert.deepEqual(tex('`non fermé $w$'), [['w', false]]);
});

test('display math blocks span lines until $$ and stop at a blank line', () => {
  const lines = (text) => text.split('\n').map((value) => ({ text: value }));
  assert.deepEqual(mathBlockAt(lines('$$\n\\frac{a}{b}\n$$\nsuite'), 0), { end: 2, tex: '\n\\frac{a}{b}\n' });
  assert.deepEqual(mathBlockAt(lines('$$ a +\nb $$'), 0), { end: 1, tex: ' a +\nb ' });
  assert.deepEqual(mathBlockAt(lines('$$x^2$$'), 0), { end: 0, tex: 'x^2' });
  assert.equal(mathBlockAt(lines('$$\nx\n\n$$'), 0), null);
  assert.equal(mathBlockAt(lines('$$\nx'), 0), null);
  assert.equal(mathBlockAt(lines('$$a$$ et $$b$$'), 0), null);
  assert.equal(mathBlockAt(lines('$$\n$$'), 0), null);
  assert.equal(mathBlockAt(lines('texte $$'), 0), null);
});

test('mermaid helpers: fence, theme, short errors and bounded cache', () => {
  assert.ok(isMermaidFence('mermaid'));
  assert.ok(isMermaidFence('Mermaid title'));
  assert.ok(!isMermaidFence('mermaidx'));
  assert.equal(mermaidTheme(true), 'dark');
  assert.equal(mermaidTheme(false), 'default');
  assert.equal(shortErrorMessage(new Error('KaTeX parse error: Undefined control sequence: \\foo')), 'Undefined control sequence: \\foo');
  assert.equal(shortErrorMessage(new Error('\nParse error on line 2:\n...')), 'Parse error on line 2:');
  assert.equal(shortErrorMessage('x'.repeat(300)).length, 160);
  assert.equal(shortErrorMessage(undefined), '');
  const lru = createLru(2);
  lru.set('a', 1);
  lru.set('b', 2);
  assert.equal(lru.get('a'), 1);
  lru.set('c', 3);
  assert.equal(lru.get('b'), undefined);
  assert.equal(lru.get('a'), 1);
  assert.equal(lru.size, 2);
});
