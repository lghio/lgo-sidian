import assert from 'node:assert/strict';
import test from 'node:test';
import { DASHBOARD_IMAGE_STEP, createDashboard } from '../src/js/dashboard.js';
import {
  DASHBOARD_PAGE_SIZE, canOpenDashboardFile, dashboardPage, dashboardShortcuts,
  filterDashboard, prepareDashboardCatalog, sortDashboard,
} from '../src/js/dashboardCatalog.js';

const day = (date, hour = 12, minute = 0) => new Date(2026, 1, date, hour, minute).toISOString();
const file = (relativePath, kind = 'other', data = {}) => ({
  relativePath, name: relativePath.split('/').at(-1), kind, modifiedAt: day(7),
  createdAt: null, sizeBytes: 27, incoming: 0, outgoing: 0, tags: [], properties: {}, ...data,
});
const paths = (entries) => [...entries].map((entry) => entry.file.relativePath);
const makeCatalog = (files, folders = ['']) => prepareDashboardCatalog({ folders, files });
const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

test('exclusive dashboard categories sum to the total but do not grant opening capabilities', () => {
  const files = [
    file('notes/group.excalidraw.MD', 'note'), file('pics/logo.svg'), file('pics/logo.PNG', 'attachment'),
    file('music.MP3'), file('video.webm'), file('notes/ref.Pdf', 'attachment'),
    file('flow.Excalidraw', 'diagram'), file('room.canvas'), file('table.base'), file('README'),
  ];
  const catalog = makeCatalog(files, ['', 'notes', 'notes/Empty', 'pics']);
  assert.equal(catalog.folderCount, 3);
  assert.equal(catalog.entries.length, 10);
  assert.deepEqual(catalog.counts, { markdown: 1, images: 2, audio: 1, video: 1, pdf: 1, diagrams: 1, canvas: 1, bases: 1, other: 1 });
  assert.deepEqual(files.filter(canOpenDashboardFile), [files[0], files[2], files[5]]);
});

test('bookmark and opened subsets reconcile paths, skip missing files and preserve parent order', () => {
  const catalog = makeCatalog([
    file('A/Première.md', 'note'), file('A/Seconde.md', 'note'),
    file('B/Casse.md', 'note'), file('B/casse.md', 'note'), file('A/page.pdf', 'attachment'),
  ]);
  const bookmarks = dashboardShortcuts(catalog, [
    'a\\SECONDE.MD', 'absent.md', 'B/CASSE.MD', 'A/Première.md', 'A/Seconde.md',
  ], true);
  const opened = dashboardShortcuts(catalog, ['A/page.pdf', 'a/PREMIÈRE.md', 'A/Seconde.md', 'A/page.pdf']);
  assert.deepEqual(paths(bookmarks), ['A/Seconde.md', 'A/Première.md']);
  assert.deepEqual(paths(opened), ['A/page.pdf', 'A/Seconde.md']);
  assert.deepEqual(paths(filterDashboard(catalog, { source: 'opened', category: 'pdf' }, { opened })), ['A/page.pdf']);
  assert.deepEqual(paths(filterDashboard(catalog, { source: 'bookmarks', query: 'PREMIERE' }, { bookmarks })), ['A/Première.md']);
});

test('name/path, AND tags, excluded tags, and YAML conditions compose on the same file', () => {
  const matching = file('Équipe/Alpha.md', 'note', {
    tags: ['work', 'sub/part'], properties: { Étape: ['À lire', 'Bientôt'], done: false, count: 0 },
  });
  const catalog = makeCatalog([
    matching,
    file('Équipe/Alpha 2.md', 'note', { tags: ['work', 'sub/part', 'blocked'], properties: matching.properties }),
    file('Équipe/Alpha 3.md', 'note', { tags: ['work', 'sub'], properties: matching.properties }),
    file('Équipe/Alpha 4.md', 'note', { tags: matching.tags, properties: { Étape: 'non', Autre: 'À lire' } }),
    file('Équipe/Alpha.pdf', 'attachment'),
    file('Archives/Alpha.md', 'note', { tags: matching.tags, properties: matching.properties }),
  ]);
  const filters = {
    query: '  EQUIPE\\ ALPHA  ', category: 'markdown', includeTags: '#WORK, sub/part #work',
    excludeTags: '#stale BLOCKED', propertyName: 'etape', propertyValue: 'a lire',
  };
  assert.deepEqual(paths(filterDashboard(catalog, filters)), [matching.relativePath]);
  assert.deepEqual(paths(filterDashboard(catalog, { ...filters, propertyName: 'etap' })), []);
  assert.deepEqual(paths(filterDashboard(catalog, { propertyName: 'done', propertyValue: 'false' })),
    ['Équipe/Alpha.md', 'Équipe/Alpha 2.md', 'Équipe/Alpha 3.md', 'Archives/Alpha.md']);
  assert.equal(filterDashboard(catalog, { propertyValue: '0' }).length, 4);
});

test('date bounds are inclusive local dates; missing creation dates cannot match a date range', () => {
  const catalog = makeCatalog([
    file('A.md', 'note', { modifiedAt: day(7, 23, 59), createdAt: day(6) }),
    file('B.md', 'note', { modifiedAt: day(8, 0), createdAt: day(7, 23, 59) }),
    file('C.md', 'note', { modifiedAt: day(6, 23, 59) }),
  ]);
  const range = { dateFrom: '2026-02-07', dateTo: '2026-02-07' };
  assert.deepEqual(paths(filterDashboard(catalog, range)), ['A.md']);
  assert.deepEqual(paths(filterDashboard(catalog, { ...range, dateField: 'createdAt' })), ['B.md']);
  assert.deepEqual(paths(filterDashboard(catalog, { dateTo: range.dateTo })), ['A.md', 'C.md']);
  assert.deepEqual(paths(filterDashboard(catalog, { dateField: 'createdAt', dateFrom: '2026-02-06' })), ['A.md', 'B.md']);
  assert.deepEqual(paths(filterDashboard(catalog, { ...range, dateTo: '2026-02-05' })), []);
  assert.equal(filterDashboard(catalog, { dateField: 'createdAt' }).length, 3);
});

test('sorts numerically with stable path ties and keeps missing dates last; pages stay bounded', () => {
  const data = [
    file('z/Note 10.md', 'note', { createdAt: day(1), outgoing: 5 }),
    file('b/Note 2.md', 'note', { createdAt: day(3), outgoing: 5 }),
    file('A/Note 2.md', 'note', { outgoing: 2 }),
  ];
  const { entries } = makeCatalog(data);
  assert.deepEqual(paths(sortDashboard(entries, 'name', 'asc', collator)),
    ['A/Note 2.md', 'b/Note 2.md', 'z/Note 10.md']);
  assert.deepEqual(paths(sortDashboard(entries, 'createdAt', 'asc', collator)),
    ['z/Note 10.md', 'b/Note 2.md', 'A/Note 2.md']);
  assert.deepEqual(paths(sortDashboard(entries, 'createdAt', 'desc', collator)),
    ['b/Note 2.md', 'z/Note 10.md', 'A/Note 2.md']);
  assert.deepEqual(paths(sortDashboard(entries, 'outgoing', 'desc', collator)),
    ['b/Note 2.md', 'z/Note 10.md', 'A/Note 2.md']);
  assert.deepEqual(paths(entries), data.map((item) => item.relativePath));
  const many = Array.from({ length: DASHBOARD_PAGE_SIZE * 2 + 1 }, (_, index) => index);
  assert.equal(dashboardPage(many, 1).entries.length, DASHBOARD_PAGE_SIZE);
  assert.equal(dashboardPage(many, 2).entries[0], DASHBOARD_PAGE_SIZE);
  assert.deepEqual(dashboardPage(many, 99),
    { page: 3, pageCount: 3, start: DASHBOARD_PAGE_SIZE * 2, entries: [DASHBOARD_PAGE_SIZE * 2] });
  assert.equal(dashboardPage([], 3).page, 1);
});

// Small DOM double for controller wiring; the model above needs no DOM at all.
class Element {
  constructor(tag, doc) {
    this.tag = tag;
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.hidden = false;
    this.value = '';
    this.text = '';
    this.dataset = {};
    this.isConnected = true;
    this.classList = { add: (value) => { this.className = value; } };
  }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.text = value; }
  get childElementCount() { return this.children.length; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this.text = ''; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  addEventListener(event, callback) { this.listeners.set(event, callback); }
  dispatch(event, data = {}) { this.listeners.get(event)?.(data); }
  focus() { this.ownerDocument.activeElement = this; }
  visibleDescendants() {
    if (this.hidden) return [];
    return [this, ...this.children.flatMap((child) => child.visibleDescendants())];
  }
}

function mount(listDashboard, options) {
  const doc = { createElement: (tag) => new Element(tag, doc) };
  const panel = doc.createElement('section');
  const dashboard = createDashboard({ panel, listDashboard, ...options });
  const find = (predicate) => panel.visibleDescendants().find(predicate);
  const button = (text) => find((node) => node.tag === 'button' && node.textContent === text);
  const byClass = (name) => find((node) => node.className?.split(' ').includes(name));
  return { dashboard, panel, doc, find, button, byClass };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('category buttons open the navigator, keep typing focus and paginate the rendered rows', async () => {
  const files = Array.from({ length: DASHBOARD_PAGE_SIZE + 1 }, (_, index) => file(`Notes/${index}.md`, 'note'));
  files.push(file('Media/song.mp3'));
  const { dashboard, panel, doc, button, find, byClass } = mount(async () => ({ files, folders: [''] }));
  dashboard.setContext({ rootPath: 'fixture-A', visible: true });
  await settle();
  const chartMarkdown = find((node) => node.tag === 'button' && node.attributes.get('aria-label')?.startsWith('Markdown — 26'));
  assert.ok(chartMarkdown);
  chartMarkdown.dispatch('click');
  const query = find((node) => node.type === 'search');
  assert.equal(doc.activeElement, query);
  assert.equal(byClass('dashboard-results').children.length, DASHBOARD_PAGE_SIZE);
  const next = button('Page suivante');
  next.focus();
  next.dispatch('click');
  assert.equal(doc.activeElement, next);
  assert.equal(next.attributes.get('aria-disabled'), 'true');
  assert.equal(byClass('dashboard-results').children.length, 1);
  assert.doesNotMatch(panel.visibleDescendants().map((node) => node.text).join(' '), /song\.mp3/);
  query.focus();
  query.value = 'Notes/3.md';
  query.dispatch('input');
  assert.equal(doc.activeElement, query);
  assert.equal(byClass('dashboard-results').children.length, 1);
  assert.ok(button('3.md'));
});

test('controller delegates normal/new-tab opening, shows inert metadata and localizes in place', async () => {
  const files = [
    file('Fiche.md', 'note', { tags: ['one'], properties: { raw: '<img src=x>' }, incoming: 2, outgoing: 3 }),
    file('fiche.pdf', 'attachment'), file('Fiche.drawio', 'diagram'),
  ];
  const opened = [];
  let lang = 'fr';
  const { dashboard, panel, button, find, byClass } = mount(async () => ({ files, folders: [''] }), {
    onOpen: (...args) => opened.push(args), getLang: () => lang,
  });
  dashboard.setContext({
    rootPath: 'fixture-A', visible: true, bookmarks: ['Fiche.md'], recentOpened: ['fiche.pdf', 'Fiche.md'],
  });
  await settle();
  const groups = panel.visibleDescendants().filter((node) => node.className === 'dashboard-quick');
  assert.match(groups[1].textContent, /fiche\.pdf.*Fiche\.md/);
  assert.match(groups[2].textContent, /Fiche\.md/);
  assert.doesNotMatch(groups[2].textContent, /fiche\.pdf/);
  button('Navigateur').dispatch('click');
  button('Fiche.md').dispatch('click');
  button('fiche.pdf').dispatch('click', { metaKey: true });
  button('Nouvel onglet').dispatch('click');
  assert.deepEqual(opened, [[files[0], false], [files[1], true], [files[0], true]]);
  assert.equal(button('Fiche.drawio'), undefined);
  assert.match(byClass('dashboard-results').textContent, /pas d’ouverture ni d’aperçu/);
  assert.match(byClass('dashboard-results').textContent, /Liens entrants2Liens sortants3/);
  const details = byClass('dashboard-properties');
  assert.doesNotMatch(details.textContent, /<img/);
  details.open = true;
  details.dispatch('toggle');
  assert.match(details.textContent, /<img src=x>/);
  assert.equal(find((node) => node.tag === 'img'), undefined);
  const query = find((node) => node.type === 'search');
  query.value = 'Fiche';
  query.dispatch('input');
  lang = 'en';
  dashboard.refreshLocale();
  assert.equal(find((node) => node.type === 'search'), query);
  assert.equal(query.value, 'Fiche');
  assert.equal(panel.lang, 'en');
  assert.match(byClass('dashboard-results').textContent, /Listed only/);
});

test('loading is visibility-driven, coalesces invalidations and rejects old-vault results', async () => {
  const requests = [];
  const { dashboard, panel, button } = mount((root) => new Promise((resolve, reject) => {
    requests.push({ root, resolve, reject });
  }));
  const context = (rootPath, visible) => dashboard.setContext({ rootPath, visible });
  context('fixture-A', false);
  dashboard.invalidate();
  assert.equal(requests.length, 0);
  context('fixture-A', true);
  context('fixture-B', true);
  dashboard.invalidate();
  dashboard.invalidate();
  assert.deepEqual(requests.map(({ root }) => root), ['fixture-A', 'fixture-B']);
  requests[0].resolve({ files: [file('Secret-A.md', 'note')], folders: [] });
  requests[1].resolve({ files: [file('Superseded-B.md', 'note')], folders: [] });
  await settle();
  assert.doesNotMatch(panel.textContent, /Secret-A|Superseded-B/);
  assert.deepEqual(requests.map(({ root }) => root), ['fixture-A', 'fixture-B', 'fixture-B']);
  requests[2].reject(new Error('synthetic error'));
  await settle();
  assert.match(panel.textContent, /Impossible de charger/);
  button('Réessayer').dispatch('click');
  requests[3].resolve({ files: [file('New-B.md', 'note')], folders: [] });
  await settle();
  assert.match(panel.textContent, /New-B\.md/);
  assert.doesNotMatch(panel.textContent, /Impossible de charger|synthetic error/);
  context('fixture-C', false);
  assert.equal(panel.hidden, true);
  assert.doesNotMatch(panel.textContent, /New-B\.md/);
  assert.equal(requests.length, 4);
});

test('dashboard, help and indexing buttons sit together before search and control workspace tab panels', async () => {
  const { readFileSync } = await import('node:fs');
  const { UTILITY_TABS } = await import('../src/js/utilityTabs.js');
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  const toolbar = html.slice(html.indexOf('<div class="toolbar">'), html.indexOf('</header>'));
  const ids = [...toolbar.matchAll(/<button id="([^"]+)"/g)].map(([, id]) => id);
  const start = ids.indexOf('dashboardBtn');
  assert.deepEqual(ids.slice(start, start + 4), ['dashboardBtn', 'helpBtn', 'indexBtn', 'searchBtn']);
  for (const { id, buttonId, panelId, labelKey } of UTILITY_TABS) {
    assert.equal((html.match(new RegExp(`id="${buttonId}"`, 'g')) || []).length, 1);
    assert.match(toolbar, new RegExp(`id="${buttonId}"[^>]*aria-controls="${panelId}"[^>]*data-i18n="${labelKey}"`));
    assert.match(html, new RegExp(`<section id="${panelId}"[^>]*role="tabpanel"[^>]* hidden>`));
    if (id !== 'dashboard') assert.match(html, new RegExp(`id="${panelId}"[^>]*aria-labelledby="file-tab-${id}"`));
  }
  assert.doesNotMatch(html, /dashboard-launch/);
});

test('overview shows lazy image thumbnails in batches; opening and fallbacks stay as before', async () => {
  const images = Array.from({ length: DASHBOARD_IMAGE_STEP + 2 }, (_, index) => file(`Pics/${index}.png`, 'attachment', {
    modifiedAt: day(1 + index),
  }));
  const files = [...images, file('Pics/raw.heic', 'other'), file('Pics/huge.jpg', 'attachment', { sizeBytes: 64 * 1024 * 1024 }), file('Note.md', 'note')];
  const reads = [];
  const opened = [];
  const { dashboard, panel, find, button } = mount(async () => ({ files, folders: [''] }), {
    onOpen: (...args) => opened.push(args),
    readImage: async (path) => { reads.push(path); return path.endsWith('7.png') ? null : new Blob(['x'], { type: 'image/png' }); },
  });
  // Invisible dashboard: nothing is listed, nothing is read.
  dashboard.setContext({ rootPath: 'fixture-A', visible: false });
  await settle();
  assert.equal(reads.length, 0);
  dashboard.setContext({ rootPath: 'fixture-A', visible: true });
  await settle();
  const grid = () => panel.visibleDescendants().find((node) => node.className === 'dashboard-list dashboard-image-grid');
  const section = panel.visibleDescendants().find((node) => node.className === 'dashboard-quick dashboard-images');
  assert.ok(section, 'image section is visible');
  assert.match(section.textContent, /12 sur 16/);
  assert.equal(grid().children.length, DASHBOARD_IMAGE_STEP);
  // Most recent first; only the rendered batch is read (no IntersectionObserver in Node: immediate).
  await settle();
  assert.deepEqual(reads.slice(0, 2), ['Pics/13.png', 'Pics/12.png']);
  assert.ok(reads.length <= DASHBOARD_IMAGE_STEP);
  assert.ok(!reads.includes('Pics/raw.heic') && !reads.includes('Pics/huge.jpg'));
  const tile = grid().children[0].children[0];
  assert.equal(tile.tag, 'button');
  const thumb = tile.children[0];
  assert.equal(thumb.dataset.state, 'ready');
  const img = thumb.children[0];
  assert.equal(img.tag, 'img');
  assert.equal(img.loading, 'lazy');
  assert.match(img.src, /^blob:/);
  // onerror → icon fallback.
  img.dispatch('error');
  assert.equal(thumb.dataset.state, 'fallback');
  assert.equal(thumb.children[0].className, 'dashboard-thumb-icon');
  const failed = grid().children.find((item) => item.children[0].title === 'Pics/7.png').children[0].children[0];
  assert.equal(failed.dataset.state, 'fallback');
  tile.dispatch('click', { ctrlKey: true });
  assert.deepEqual(opened, [[images[13], true]]);
  button('Afficher plus d’images').dispatch('click');
  assert.equal(grid().children.length, 16);
  await settle();
  // Already read thumbnails come from the cache; non-decodable/huge files keep the icon.
  assert.equal(reads.filter((path) => path === 'Pics/12.png').length, 1);
  assert.ok(!reads.includes('Pics/raw.heic') && !reads.includes('Pics/huge.jpg'));
  assert.equal(find((node) => node.tag === 'button' && node.textContent === 'Afficher plus d’images'), undefined);
});
