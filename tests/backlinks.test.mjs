import test from 'node:test';
import assert from 'node:assert/strict';
import { initBacklinks } from '../src/js/backlinks.js';

test('backlinks has empty, loading and error states, ignores stale responses and uses text for labels', async () => {
  const panel = {};
  const status = {};
  const requests = [];
  const opens = [];
  const doc = {
    createElement: () => ({
      children: [], dataset: {},
      append(...children) { this.children.push(...children); },
      addEventListener(_, click) { this.click = click; },
    }),
  };
  const list = {
    ...doc.createElement(),
    ownerDocument: doc,
    replaceChildren() { this.children.length = 0; },
  };
  const controller = initBacklinks({
    panel, status, list,
    getBacklinks: (target, root) => new Promise((resolve, reject) => requests.push({ target, root, resolve, reject })),
    onOpen: (...args) => opens.push(args),
  });
  let current = true;
  const old = controller.refresh('Old.md', 'test', () => true);
  const next = controller.refresh('Next.md', 'test', () => current);
  assert.equal(panel.hidden, false);
  assert.match(status.textContent, /Recherche/);
  requests[0].resolve([{ source: 'Old source.md', line: 1 }]);
  await old;
  assert.equal(list.children.length, 0);
  assert.equal(requests[1].target, 'Next.md');
  assert.equal(requests[1].root, 'test');
  requests[1].resolve([{ source: 'a & b.md', line: 21, alias: '<literal alias>' }]);
  await next;
  const button = list.children[0].children[0];
  assert.equal(button.children[0], 'a & b.md · ');
  assert.equal(button.children[1].textContent, 'ligne');
  assert.equal(button.children[2], ' 21 · <literal alias>');
  button.click();
  current = false;
  button.click();
  assert.deepEqual(opens, [['a & b.md', 21]]);

  const empty = controller.refresh('Empty.md', 'test', () => true);
  requests[2].resolve([]);
  await empty;
  assert.match(status.textContent, /Aucun lien entrant/);
  const failure = controller.refresh('Failure.md', 'test', () => true);
  requests[3].reject(new Error('offline'));
  await failure;
  assert.match(status.textContent, /Impossible/);
  await controller.refresh(null, 'test');
  assert.equal(panel.hidden, true);
});
