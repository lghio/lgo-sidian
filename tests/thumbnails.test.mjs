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
  querySelectorAll(selector) {
    if (selector !== '[data-thumb]') throw new Error(selector);
    return this.children.flatMap((child) => [
      ...(child.dataset.thumb !== undefined ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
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
  // Cards are rebuilt before being inserted: a detached cache hit still paints.
  const again = host();
  again.isConnected = false;
  loader.attach(again, source('b.png'));
  assert.equal(again.dataset.state, 'ready');
  assert.equal(again.children[0].src, b.children[0].src);
  assert.equal(instances[0].observed.has(again), false);
  assert.deepEqual(reads, ['b.png']);
  // Scrolled out before its turn: skipped.
  instances[0].show(a, false);
  await settle();
  assert.deepEqual(reads, ['b.png']);
  const container = new Node('div');
  container.append(b, again);
  loader.prune([source('a.png').key]);
  assert.deepEqual(urls.revoked, ['blob:test/1']);
  assert.equal(b.dataset.state, 'fallback', 'eviction removes the displayed URL first');
  assert.equal(again.children[0].tag, 'i');
  loader.detach(container);
  assert.deepEqual(urls.revoked, ['blob:test/1'], 'detaching does not revoke the URL twice');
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
  const retry = host();
  retry.isConnected = false;
  loader.attach(retry, source('c.png'));
  assert.equal(retry.dataset.state, 'fallback');
  assert.equal(retry.children[0].tag, 'i');
});

test('a read finishing after removal caches the result without repainting the old host', async () => {
  const { Observer, instances } = fakeObserver();
  let release;
  const loader = createThumbnailLoader({
    doc, urls: fakeUrls(), Observer,
    load: () => new Promise((resolve) => { release = resolve; }),
  });
  const image = source('a.png');
  const old = loader.attach(host(), image);
  instances[0].show(old);
  old.isConnected = false;
  release({});
  await settle();
  assert.equal(old.dataset.state, 'pending');
  assert.equal(old.children[0].tag, 'i');
  assert.equal(loader.has(image.key), true);
});

test('preserved hosts reuse blobs; eviction removes displayed sources before revoking URLs', async () => {
  const urls = fakeUrls();
  let reads = 0;
  const loader = createThumbnailLoader({
    doc, urls, Observer: null, load: async () => { reads += 1; return {}; },
  });
  const container = new Node('div');
  const image = source('a.png');
  const first = loader.attach(host(), image);
  container.append(first);
  await settle();
  const url = first.children[0].src;
  loader.detach(container, { preserve: true });

  loader.resume(container);
  assert.equal(first.dataset.state, 'ready');
  assert.equal(first.children[0].src, url);
  assert.equal(reads, 1, 'returning to the view reuses the cached blob');

  loader.prune([]);
  assert.deepEqual(urls.revoked, [url]);
  assert.equal(first.dataset.state, 'fallback', 'eviction removes the blob-backed image first');
  loader.detach(container);
  assert.deepEqual(urls.revoked, [url], 'detaching an evicted host does not revoke twice');
});

test('a late read for an entry replaced in-place cannot paint or cache stale content', async () => {
  const urls = fakeUrls();
  const pending = new Map();
  const reads = [];
  const loader = createThumbnailLoader({
    doc, urls, Observer: null,
    load: ({ key }) => {
      reads.push(key);
      return new Promise((resolve) => pending.set(key, resolve));
    },
  });
  const node = host();
  const before = source('a.png');
  const after = { ...source('a.png'), key: thumbnailKey({
    relativePath: 'a.png', modifiedAt: 'updated', sizeBytes: 2,
  }) };
  loader.attach(node, before);
  await settle();
  loader.attach(node, after);
  pending.get(before.key)({});
  await settle();
  assert.deepEqual(reads, [before.key, after.key]);
  assert.equal(node.dataset.state, 'pending');
  assert.equal(loader.has(before.key), false);
  pending.get(after.key)({});
  await settle();
  assert.equal(node.dataset.state, 'ready');
  assert.equal(node.children[0].src, 'blob:test/2');
});
