import assert from 'node:assert/strict';
import test from 'node:test';
import { canThumbnail, createThumbnailLoader, thumbnailKey } from '../src/js/thumbnails.js';

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.isConnected = true;
    this.listeners = new Map();
  }
  get childNodes() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
}
const doc = { createElement: (tag) => new Node(tag) };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeUrls() {
  let next = 0;
  const revoked = [];
  return { revoked, createObjectURL: () => `blob:test/${++next}`, revokeObjectURL: (url) => revoked.push(url) };
}

function fakeObserver() {
  const instances = [];
  class Observer {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.observed = new Set();
      instances.push(this);
    }
    observe(node) { this.observed.add(node); }
    unobserve(node) { this.observed.delete(node); }
    show(node, isIntersecting = true) { this.callback([{ target: node, isIntersecting }]); }
  }
  return { Observer, instances };
}

const host = () => { const node = new Node('span'); node.append(new Node('i')); return node; };
const source = (path) => ({ type: 'image', path, key: thumbnailKey({ relativePath: path, modifiedAt: 't', sizeBytes: 1 }) });

test('canThumbnail accepts readable, bounded image attachments only', () => {
  assert.equal(canThumbnail({ kind: 'attachment', relativePath: 'a/B.PNG', sizeBytes: 10 }), true);
  assert.equal(canThumbnail({ kind: 'attachment', relativePath: 'a/b.heic', sizeBytes: 10 }), false);
  assert.equal(canThumbnail({ kind: 'other', relativePath: 'a/b.png', sizeBytes: 10 }), false);
  assert.equal(canThumbnail({ kind: 'attachment', relativePath: 'a/b.jpg', sizeBytes: 99 }, 50), false);
  assert.notEqual(thumbnailKey({ relativePath: 'a.png', modifiedAt: '1' }), thumbnailKey({ relativePath: 'a.png', modifiedAt: '2' }));
});

test('nothing is read until a thumbnail intersects; reads are sequential and cached', async () => {
  const { Observer, instances } = fakeObserver();
  const urls = fakeUrls();
  const reads = [];
  const loader = createThumbnailLoader({
    doc, urls, Observer, load: async ({ path }) => { reads.push(path); return {}; },
  });
  const a = loader.attach(host(), source('a.png'));
  const b = loader.attach(host(), source('b.png'));
  assert.equal(a.dataset.state, 'pending');
  await settle();
  assert.deepEqual(reads, []);
  instances[0].show(b);
  await settle();
  assert.deepEqual(reads, ['b.png']);
  assert.equal(b.dataset.state, 'ready');
  assert.equal(b.children[0].loading, 'lazy');
  // Same key again: painted from cache, no read.
  const again = loader.attach(host(), source('b.png'));
  assert.equal(again.dataset.state, 'ready');
  assert.deepEqual(reads, ['b.png']);
  // Scrolled out before its turn: skipped.
  instances[0].show(a, false);
  await settle();
  assert.deepEqual(reads, ['b.png']);
  loader.prune([source('a.png').key]);
  assert.deepEqual(urls.revoked, ['blob:test/1']);
});

test('reset discards in-flight reads of the previous vault and error falls back to the icon', async () => {
  const urls = fakeUrls();
  let release;
  let scope = 'A';
  const loader = createThumbnailLoader({
    doc, urls, Observer: null, getScope: () => scope,
    load: () => new Promise((resolve) => { release = resolve; }),
  });
  const node = loader.attach(host(), source('a.png'));
  scope = 'B';
  loader.reset();
  release({});
  await settle();
  assert.equal(node.dataset.state, 'pending');
  assert.equal(loader.size, 0);
  assert.deepEqual(urls.revoked, ['blob:test/1']);

  const next = loader.attach(host(), source('c.png'));
  release({});
  await settle();
  assert.equal(next.dataset.state, 'ready');
  next.children[0].listeners.get('error')();
  assert.equal(next.dataset.state, 'fallback');
  assert.equal(next.children[0].tag, 'i');
  const retry = loader.attach(host(), source('c.png'));
  assert.equal(retry.dataset.state, 'fallback');
});
