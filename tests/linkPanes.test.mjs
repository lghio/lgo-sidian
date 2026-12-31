import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupMentions, initOutgoingLinks, initUnlinkedMentions, mentionParts, outgoingLabel,
} from '../src/js/linkPanes.js';

function fakeDom() {
  const doc = {
    createElement: (tag) => ({
      tag, children: [], dataset: {}, attributes: {}, listeners: {},
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(type, listener) { this.listeners[type] = listener; },
    }),
  };
  const list = { ...doc.createElement('ul'), ownerDocument: doc, replaceChildren() { this.children.length = 0; } };
  return { doc, list, status: {}, count: {} };
}

test('pure helpers: labels, snippet split in UTF-16 and grouping by source', () => {
  assert.equal(outgoingLabel({ target: 'x', path: 'Dir/Été.md', kind: 'note' }), 'Été');
  assert.equal(outgoingLabel({ target: 'x', path: 'img/a.png', kind: 'attachment' }), 'a.png');
  assert.equal(outgoingLabel({ target: 'Missing note', kind: 'note' }), 'Missing note');
  assert.deepEqual(mentionParts({ snippet: '😀 voir Été ici', snippetStart: 8, text: 'Été' }),
    { before: '😀 voir ', match: 'Été', after: ' ici' });
  assert.deepEqual(mentionParts({ snippet: 'abc', snippetStart: 9, text: 'x' }),
    { before: 'abc', match: '', after: '' });
  assert.deepEqual(groupMentions([{ source: 'b.md', line: 1 }, { source: 'a.md', line: 2 }, { source: 'b.md', line: 3 }]),
    [{ source: 'b.md', items: [{ source: 'b.md', line: 1 }, { source: 'b.md', line: 3 }] },
      { source: 'a.md', items: [{ source: 'a.md', line: 2 }] }]);
});

test('outgoing links: count, resolved buttons with Ctrl+click new tab, greyed unresolved, stale ignored', async () => {
  const { list, status, count } = fakeDom();
  const requests = [];
  const opens = [];
  const pane = initOutgoingLinks({
    status, list, count,
    getOutgoing: (source, root) => new Promise((resolve, reject) => requests.push({ source, root, resolve, reject })),
    onOpen: (...args) => opens.push(args),
  });
  const old = pane.refresh('Old.md', 'root');
  const next = pane.refresh('A.md', 'root');
  assert.match(status.textContent, /liens sortants/);
  requests[0].resolve([{ target: 'Stale', path: 'Stale.md', kind: 'note', line: 1, count: 1 }]);
  await old;
  assert.equal(list.children.length, 0);
  const note = { target: 'B', path: 'Dir/B.md', kind: 'note', line: 2, count: 2 };
  requests[1].resolve([note, { target: 'Nowhere', kind: 'note', line: 3, count: 1 }]);
  await next;
  assert.equal(count.textContent, '(2)');
  assert.equal(status.textContent, '');
  const button = list.children[0].children[0];
  assert.equal(button.tag, 'button');
  assert.equal(button.title, 'Dir/B.md');
  assert.deepEqual(button.children, ['B ×2']);
  button.listeners.click({ ctrlKey: true });
  button.listeners.click({});
  assert.deepEqual(opens, [[note, { newTab: true }], [note, { newTab: false }]]);
  const unresolved = list.children[1].children[0];
  assert.equal(unresolved.tag, 'span');
  assert.equal(unresolved.className, 'link-unresolved');

  const empty = pane.refresh('E.md', 'root');
  requests[2].resolve([]);
  await empty;
  assert.match(status.textContent, /Aucun lien sortant/);
  const failed = pane.refresh('F.md', 'root');
  requests[3].reject(new Error('offline'));
  await failed;
  assert.match(status.textContent, /Impossible/);
});

test('unlinked mentions load only while expanded, mark the match and disable Lier while pending', async () => {
  const { list, status, count } = fakeDom();
  const section = { open: false, addEventListener(type, listener) { this[type] = listener; } };
  const requests = [];
  const links = [];
  let resolveLink;
  const pane = initUnlinkedMentions({
    section, status, list, count,
    getMentions: (target, root) => new Promise((resolve) => requests.push({ target, root, resolve })),
    onOpen: () => {},
    onLink: (mention, target) => {
      links.push([mention.line, target]);
      return new Promise((resolve) => { resolveLink = resolve; });
    },
  });
  await pane.refresh('Projet.md', 'root');
  assert.equal(requests.length, 0, 'collapsed section does not scan the vault');
  section.open = true;
  section.toggle();
  assert.match(status.textContent, /mentions non liées/);
  const mention = {
    source: 'Journal.md', line: 4, column: 5, text: 'projet', replacement: '[[Projet|projet]]',
    snippet: 'Le projet avance', snippetStart: 3, revision: 'r1',
  };
  requests[0].resolve({ mentions: [mention], truncated: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(count.textContent, '(1+)');
  assert.match(status.textContent, /limitée/);
  const group = list.children[0];
  assert.deepEqual(group.children[0].children, ['Journal.md']);
  const [snippet, link] = group.children[1].children[0].children;
  assert.equal(snippet.children[0], 'Le ');
  assert.equal(snippet.children[1].tag, 'mark');
  assert.deepEqual(snippet.children[1].children, ['projet']);
  assert.equal(snippet.children[2], ' avance');
  assert.equal(link.textContent, 'Lier');
  assert.match(link.attributes['aria-label'], /Lier : projet \(Journal\.md, ligne 4\)/);
  const click = link.listeners.click();
  assert.equal(link.disabled, true);
  await link.listeners.click();
  assert.equal(links.length, 1, 'no double write while pending');
  resolveLink(false);
  await click;
  assert.equal(link.disabled, false, 're-enabled after a failed link');
});
