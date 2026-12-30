import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { t } from '../src/js/i18n.js';
import {
  GALLERY_DEFAULTS,
  createGalleryHydrator,
  galleryErrorKey,
  normalizeGalleryPath,
  parseGallerySettings,
  releaseGallery,
  sortGalleryImages,
} from '../src/js/gallery.js';

test('gallery settings follow the plugin defaults', () => {
  assert.deepEqual(parseGallerySettings('path: 2_images'), { ...GALLERY_DEFAULTS, path: '2_images' });
  assert.equal(parseGallerySettings('').path, undefined);
  assert.equal(parseGallerySettings('path:   ').path, undefined);
  assert.equal(parseGallerySettings('type: vertical').path, undefined);
});

test('gallery settings resolve Templater folder tokens against the note path', () => {
  const src = 'path: <% tp.file.folder(true) %>/2_images';
  assert.equal(parseGallerySettings(src, { notePath: 'PM/Projet/_images.md' }).path, 'PM/Projet/2_images');
  assert.equal(parseGallerySettings(src, { notePath: 'root.md' }).path, '2_images');
  assert.equal(parseGallerySettings('path: <%- tp.file.folder() -%>', { notePath: 'PM/Projet/n.md' }).path, 'Projet');
  assert.equal(parseGallerySettings(src).path, '<% tp.file.folder(true) %>/2_images');
});

test('gallery settings parse every key, normalize the path and clamp numbers', () => {
  const settings = parseGallerySettings([
    'path: \\Photos\\Été 2026\\ ',
    'Type: Vertical',
    'gutter: 12',
    'radius: 500',
    'sortby: NAME',
    'sort: asc',
    'height: 10',
    'columns: 4',
    'mobile: 2',
    'unknown: value',
  ].join('\r\n'));
  assert.deepEqual(settings, {
    path: 'Photos/Été 2026',
    type: 'vertical',
    gutter: 12,
    radius: 200,
    sortby: 'name',
    sort: 'asc',
    height: 40,
    columns: 4,
    mobile: 2,
  });
  assert.equal(normalizeGalleryPath(' /a/b/ '), 'a/b');
  assert.equal(normalizeGalleryPath('/'), '');
  assert.equal(parseGallerySettings('path: /').path, '');
  assert.equal(parseGallerySettings('path: "Quoted dir"').path, 'Quoted dir');
});

test('invalid gallery values fall back to defaults', () => {
  const settings = parseGallerySettings('path: a\ntype: diagonal\ngutter: -3\nradius: abc\nsortby: size\nsort: random\nheight: 1.5\ncolumns: 0\nmobile: 99\ngutter2: 4');
  assert.equal(settings.type, 'horizontal');
  assert.equal(settings.gutter, 8);
  assert.equal(settings.radius, 0);
  assert.equal(settings.sortby, 'ctime');
  assert.equal(settings.sort, 'desc');
  assert.equal(settings.height, 260);
  assert.equal(settings.columns, 1);
  assert.equal(settings.mobile, 12);
  assert.equal(parseGallerySettings('path: a\ngutter: 8px').gutter, 8);
});

const IMAGES = [
  { relativePath: 'g/b.png', name: 'b.png', createdAt: '2026-01-02T00:00:00Z', modifiedAt: '2026-03-01T00:00:00Z' },
  { relativePath: 'g/A.png', name: 'A.png', createdAt: '2026-01-03T00:00:00Z', modifiedAt: '2026-02-01T00:00:00Z' },
  { relativePath: 'g/c.png', name: 'c.png', createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-04-01T00:00:00Z' },
];
const names = (images) => images.map((image) => image.name);

test('gallery images sort by ctime, mtime or case-insensitive name', () => {
  assert.deepEqual(names(sortGalleryImages(IMAGES, GALLERY_DEFAULTS)), ['A.png', 'b.png', 'c.png']);
  assert.deepEqual(names(sortGalleryImages(IMAGES, { sortby: 'ctime', sort: 'asc' })), ['c.png', 'b.png', 'A.png']);
  assert.deepEqual(names(sortGalleryImages(IMAGES, { sortby: 'mtime', sort: 'desc' })), ['c.png', 'b.png', 'A.png']);
  assert.deepEqual(names(sortGalleryImages(IMAGES, { sortby: 'name', sort: 'asc' })), ['A.png', 'b.png', 'c.png']);
  assert.deepEqual(names(sortGalleryImages(IMAGES, { sortby: 'name', sort: 'desc' })), ['c.png', 'b.png', 'A.png']);
  assert.equal(IMAGES[0].name, 'b.png', 'input is not mutated');
  assert.deepEqual(sortGalleryImages(null, GALLERY_DEFAULTS), []);
});

test('gallery listing errors map to i18n keys', () => {
  assert.equal(galleryErrorKey('gallery_folder_not_found'), 'galleryFolderNotFound');
  assert.equal(galleryErrorKey(new Error('invalid_gallery_folder')), 'galleryInvalidFolder');
  assert.equal(galleryErrorKey(new Error('boom')), 'galleryUnavailable');
});

// DOM minimal : suffisant pour l'hydratation (createElement/textContent uniquement).
class FakeElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.listeners = {};
    this.className = '';
    this._text = '';
    const props = {};
    this.style = { setProperty: (name, value) => { props[name] = value; }, props };
    const element = this;
    this.classList = {
      add: (name) => { element.className = `${element.className} ${name}`.trim(); },
      remove: (name) => { element.className = element.className.split(' ').filter((item) => item !== name).join(' '); },
      contains: (name) => element.className.split(' ').includes(name),
    };
  }
  get isConnected() { return this === this.ownerDocument.body || Boolean(this.parentElement?.isConnected); }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this._text = String(value); this.children = []; }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  replaceChildren(...children) { this.children.forEach((child) => { child.parentElement = null; }); this.children = []; this._text = ''; this.append(...children); }
  replaceWith(next) {
    const siblings = this.parentElement.children;
    siblings[siblings.indexOf(this)] = next;
    next.parentElement = this.parentElement;
    this.parentElement = null;
  }
  remove() { const parent = this.parentElement; if (parent) { parent.children.splice(parent.children.indexOf(this), 1); this.parentElement = null; } }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  dispatch(type, event = {}) { (this.listeners[type] || []).forEach((listener) => listener(event)); }
  all() { return this.children.flatMap((child) => [child, ...child.all()]); }
  querySelectorAll(selector) {
    if (selector !== 'pre > code.language-img-gallery') throw new Error(selector);
    return this.all().filter((el) => el.tagName === 'CODE' && el.className === 'language-img-gallery' && el.parentElement?.tagName === 'PRE');
  }
}

function fakeDocument() {
  const doc = { defaultView: {}, createElement: (tag) => new FakeElement(tag, doc) };
  doc.body = new FakeElement('body', doc);
  return doc;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('hydration replaces img-gallery blocks, loads blobs with bounded concurrency and revokes them', async () => {
  const doc = fakeDocument();
  const pre = doc.createElement('pre');
  const code = doc.createElement('code');
  code.className = 'language-img-gallery';
  code.textContent = 'path: Photos\nsortby: name\nsort: asc\ngutter: 4\nradius: 6';
  pre.appendChild(code);
  doc.body.appendChild(pre);

  const images = Array.from({ length: 6 }, (_, index) => ({
    relativePath: `Photos/${index}.png`, name: `${index}.png`, createdAt: '2026-01-01T00:00:00Z',
  }));
  let active = 0;
  let peak = 0;
  const pending = [];
  const opened = [];
  const listCalls = [];
  const hydrator = createGalleryHydrator({
    listImages: async (folder) => { listCalls.push(folder); return images; },
    readImage: (path) => new Promise((resolve) => {
      active += 1;
      peak = Math.max(peak, active);
      pending.push(() => { active -= 1; resolve({ type: 'image/png', bytes: new TextEncoder().encode(path).buffer }); });
    }),
    onOpen: (image, blob) => opened.push([image.relativePath, blob?.type]),
  });
  hydrator.hydrate(doc.body);
  const container = doc.body.children[0];
  assert.equal(container.className, 'img-gallery-block');
  await flush();
  assert.deepEqual(listCalls, ['Photos']);
  const grid = container.children[0];
  assert.equal(grid.className, 'img-gallery img-gallery-horizontal');
  assert.equal(grid.style.marginRight, '-4px');
  assert.equal(grid.children.length, 6);
  assert.equal(grid.children[0].style.margin, '0 4px 4px 0');
  assert.equal(grid.children[0].style.height, '260px');
  assert.equal(grid.children[0].style.borderRadius, '6px');
  assert.equal(grid.children[0].children[0].alt, '0.png');
  assert.equal(peak, 4, 'at most four attachment reads in flight');
  while (pending.length) { pending.shift()(); await flush(); }
  assert.equal(peak, 4);
  const urls = [...container.__galleryUrls];
  assert.equal(urls.length, 6);
  assert.ok(grid.children.every((figure) => figure.children[0].src?.startsWith('blob:')));
  grid.children[2].dispatch('click');
  assert.deepEqual(opened, [['Photos/2.png', 'image/png']]);

  releaseGallery(container);
  assert.deepEqual(container.__galleryUrls, []);
  for (const url of urls) assert.equal(resolveObjectURL(url), undefined, 'blob URL revoked');
});

test('hydration renders errors and ignores stale or disconnected results', async () => {
  const doc = fakeDocument();
  const mount = (source) => {
    const container = doc.createElement('div');
    doc.body.appendChild(container);
    return [container, source];
  };
  let current = true;
  let release;
  const hydrator = createGalleryHydrator({
    listImages: async (folder) => {
      if (folder === 'missing') throw 'gallery_folder_not_found';
      if (folder === '..') throw new Error('invalid_gallery_folder');
      if (folder === 'empty') return [];
      return new Promise((resolve) => { release = () => resolve([{ relativePath: 'slow/a.png', name: 'a.png' }]); });
    },
    readImage: async () => ({ type: 'image/png', bytes: new ArrayBuffer(1) }),
    isCurrent: () => current,
  });
  const cases = [['type: vertical', 'galleryMissingPath'], ['path: missing', 'galleryFolderNotFound'],
    ['path: ..', 'galleryInvalidFolder'], ['path: empty', 'galleryNoImages']];
  for (const [source, key] of cases) {
    const [container] = mount(source);
    await hydrator.hydrateBlock(container, source);
    assert.equal(container.children[0].className, 'img-gallery-error', source);
    assert.equal(container.textContent, t(key), source);
    assert.notEqual(t(key), key, `${key} is translated`);
  }

  const [stale] = mount('path: slow');
  const pendingHydration = hydrator.hydrateBlock(stale, 'path: slow');
  current = false;
  release();
  await pendingHydration;
  assert.equal(stale.children[0].className, 'img-gallery-status', 'stale vault result is ignored');
});
