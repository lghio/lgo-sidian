import test from 'node:test';
import assert from 'node:assert/strict';
import { TAB_HISTORY_LIMIT, historyTarget, renameInHistory, stepTabHistory } from '../src/js/tabHistory.js';

const note = (path) => ({ path, kind: 'note' });

test('back/forward walk one tab history and a new file drops forward entries', () => {
  let tab = { path: 'A.md', kind: 'note' };
  assert.equal(historyTarget(tab, -1), null);
  tab = { path: 'B.md', kind: 'note', ...stepTabHistory(tab, note('B.md')) };
  tab = { path: 'C.md', kind: 'note', ...stepTabHistory(tab, note('C.md')) };
  assert.deepEqual(historyTarget(tab, -1), note('B.md'));
  assert.equal(historyTarget(tab, 1), null);

  tab = { path: 'B.md', kind: 'note', ...stepTabHistory(tab, note('B.md'), -1) };
  assert.equal(tab.historyIndex, 1);
  assert.deepEqual(historyTarget(tab, 1), note('C.md'));
  assert.deepEqual(historyTarget(tab, -1), note('A.md'));

  tab = { path: 'D.png', kind: 'attachment', ...stepTabHistory(tab, { path: 'D.png', kind: 'attachment' }) };
  assert.deepEqual(tab.history.map((entry) => entry.path), ['A.md', 'B.md', 'D.png']);
  assert.equal(historyTarget(tab, 1), null);

  renameInHistory(tab, 'B.md', 'Bis.md');
  assert.deepEqual(tab.history.map((entry) => entry.path), ['A.md', 'Bis.md', 'D.png']);
});

test('history is capped and a stale step falls back to a normal open', () => {
  let tab = { path: 'n0.md', kind: 'note' };
  for (let i = 1; i <= TAB_HISTORY_LIMIT + 5; i += 1) tab = { ...tab, ...stepTabHistory(tab, note(`n${i}.md`)) };
  assert.equal(tab.history.length, TAB_HISTORY_LIMIT);
  assert.equal(tab.historyIndex, TAB_HISTORY_LIMIT - 1);
  const { history, historyIndex } = stepTabHistory(tab, note('other.md'), -1);
  assert.equal(history.at(-1).path, 'other.md');
  assert.equal(historyIndex, history.length - 1);
});
