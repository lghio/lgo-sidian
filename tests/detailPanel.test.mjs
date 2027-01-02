import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createDetailPanel, DETAIL_BLOCKS, DETAIL_LAYOUT_KEY, DETAIL_OPEN_KEY, migrateSidebarView, moveDetailBlock,
  normalizeDetailLayout, readDetailPrefs, setDetailBlockEnabled,
} from '../src/js/detailPanel.js';
import { MESSAGES } from '../src/js/messages.js';

const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const mainSource = readFileSync(new URL('../src/js/main.js', import.meta.url), 'utf8');
const ids = DETAIL_BLOCKS.map((block) => block.id);

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test('registry: Outline on top, then backlinks, outgoing links and mentions; every block has FR/EN labels', () => {
  assert.deepEqual(ids, ['outline', 'backlinks', 'outgoing', 'mentions']);
  for (const { labelKey } of DETAIL_BLOCKS) assert.ok(MESSAGES[labelKey]?.[0] && MESSAGES[labelKey]?.[1], labelKey);
  for (const key of ['detailPanel', 'detailPanelToggle', 'detailPanelHide', 'detailBlocksTitle', 'detailMoveUp', 'detailMoveDown']) {
    assert.ok(MESSAGES[key]?.[0] && MESSAGES[key]?.[1], key);
  }
});

test('layout normalisation keeps a complete, duplicate-free order and ignores unknown or malformed data', () => {
  assert.deepEqual(normalizeDetailLayout(null), { order: ids, hidden: [] });
  assert.deepEqual(normalizeDetailLayout('oops'), { order: ids, hidden: [] });
  assert.deepEqual(normalizeDetailLayout({ order: ['mentions', 'x', 'mentions', 3, 'outline'], hidden: ['x', 'outgoing', 'outgoing'] }),
    { order: ['mentions', 'outline', 'backlinks', 'outgoing'], hidden: ['outgoing'] });
  assert.deepEqual(normalizeDetailLayout({ order: 'outline', hidden: {} }), { order: ids, hidden: [] });
});

test('blocks move up/down (bounded) and can be disabled then re-enabled', () => {
  const base = normalizeDetailLayout(null);
  assert.deepEqual(moveDetailBlock(base, 'backlinks', -1).order, ['backlinks', 'outline', 'outgoing', 'mentions']);
  assert.deepEqual(moveDetailBlock(base, 'outline', -1).order, ids, 'top stays on top');
  assert.deepEqual(moveDetailBlock(base, 'mentions', 1).order, ids, 'bottom stays at bottom');
  assert.deepEqual(moveDetailBlock(base, 'nope', 1).order, ids);
  const off = setDetailBlockEnabled(base, 'outline', false);
  assert.deepEqual(off.hidden, ['outline']);
  assert.deepEqual(setDetailBlockEnabled(off, 'outline', false).hidden, ['outline'], 'idempotent');
  assert.deepEqual(setDetailBlockEnabled(off, 'outline', true).hidden, []);
  assert.deepEqual(base.hidden, [], 'pure: input untouched');
});

test('panel preferences: visible by default, persisted OFF respected, narrow screens start closed', () => {
  assert.equal(readDetailPrefs(memoryStorage()).open, true);
  assert.equal(readDetailPrefs(memoryStorage({ [DETAIL_OPEN_KEY]: '0' })).open, false);
  assert.equal(readDetailPrefs(memoryStorage({ [DETAIL_OPEN_KEY]: '1' }), { narrow: true }).open, false);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.deepEqual(readDetailPrefs(broken), { open: true, layout: { order: ids, hidden: [] } });
  assert.deepEqual(readDetailPrefs(memoryStorage({ [DETAIL_LAYOUT_KEY]: '{bad json' })).layout.order, ids);
});

test('migration: the former sidebar Outline view falls back to Files once', () => {
  const storage = memoryStorage({ sidebarView: 'outline' });
  assert.equal(migrateSidebarView(storage), 'files');
  assert.equal(storage.data.get('sidebarView'), 'files');
  const tags = memoryStorage({ sidebarView: 'tags' });
  assert.equal(migrateSidebarView(tags), 'tags');
  assert.equal(migrateSidebarView(memoryStorage()), null);
  assert.match(mainSource, /const SIDEBAR_VIEWS = \['files', 'recent', 'bookmarks', 'tags', 'diagrams'\];/);
  assert.match(mainSource, /migrateSidebarView\(localStorage\);/);
  assert.doesNotMatch(html, /viewOutlineBtn/);
});

function element(tag = 'div', id = '') {
  const listeners = {};
  const el = {
    tagName: tag.toUpperCase(), id, hidden: false, disabled: false, checked: false, textContent: '', title: '',
    dataset: {}, attributes: {}, children: [], classes: new Set(), listeners,
    classList: { toggle: (name, on) => (on ? el.classes.add(name) : el.classes.delete(name)) },
    ownerDocument: { createElement: (name) => element(name) },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    append(...nodes) {
      for (const node of nodes) {
        const at = this.children.indexOf(node);
        if (at >= 0) this.children.splice(at, 1);
        this.children.push(node);
      }
    },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    focus() { el.focused = true; },
    querySelector(selector) {
      const all = [];
      const walk = (node) => { for (const child of node.children ?? []) { all.push(child); walk(child); } };
      walk(this);
      if (selector === 'input') return all.find((node) => node.tagName === 'INPUT') ?? null;
      const move = /data-detail-move="([^"]+)"/.exec(selector);
      if (move) return all.find((node) => node.dataset.detailMove === move[1]) ?? null;
      const toggle = /data-detail-toggle="([^"]+)"/.exec(selector);
      if (toggle) return all.find((node) => node.dataset.detailToggle === toggle[1]) ?? null;
      return all.find((node) => node.tagName === 'BUTTON') ?? null;
    },
  };
  return el;
}

const click = (el) => el.listeners.click?.forEach((fn) => fn({}));

test('controller: toolbar toggle persists, settings reorder/disable blocks and persist them', () => {
  const storage = memoryStorage();
  const dom = {
    panel: element('aside', 'detailPanel'), container: element('div', 'detailBlocks'),
    toggleButton: element('button'), closeButton: element('button'), settingsButton: element('button'),
    settings: element('div', 'detailSettings'),
  };
  dom.settings.hidden = true;
  const blocks = DETAIL_BLOCKS.map((block) => ({ ...block, element: element('section') }));
  const changes = [];
  const panel = createDetailPanel({ ...dom, blocks, storage, t: (key) => key, media: { matches: false }, onChange: (c) => changes.push(c) });

  assert.equal(dom.panel.hidden, false, 'visible by default');
  assert.equal(dom.toggleButton.attributes['aria-pressed'], 'true');
  assert.deepEqual(dom.container.children, blocks.map((b) => b.element), 'Outline first');
  assert.ok(panel.isBlockVisible('outline'));

  click(dom.toggleButton);
  assert.equal(dom.panel.hidden, true);
  assert.equal(storage.data.get(DETAIL_OPEN_KEY), '0');
  assert.equal(panel.isBlockVisible('outline'), false);
  click(dom.toggleButton);
  assert.equal(storage.data.get(DETAIL_OPEN_KEY), '1');

  click(dom.settingsButton);
  assert.equal(dom.settings.hidden, false);
  assert.equal(dom.settingsButton.attributes['aria-expanded'], 'true');
  click(dom.settings.querySelector('[data-detail-move="backlinks:-1"]'));
  assert.deepEqual(panel.layout.order, ['backlinks', 'outline', 'outgoing', 'mentions']);
  assert.equal(dom.container.children[0], blocks[1].element, 'DOM order follows the layout');
  assert.deepEqual(JSON.parse(storage.data.get(DETAIL_LAYOUT_KEY)).order, panel.layout.order);

  const outlineToggle = dom.settings.querySelector('[data-detail-toggle="outline"]');
  outlineToggle.checked = false;
  outlineToggle.listeners.change.forEach((fn) => fn());
  assert.ok(blocks[0].element.classes.has('is-disabled'));
  assert.equal(panel.isBlockVisible('outline'), false);
  assert.deepEqual(JSON.parse(storage.data.get(DETAIL_LAYOUT_KEY)).hidden, ['outline']);

  panel.reveal('outline');
  assert.equal(panel.isBlockVisible('outline'), true, 'reveal re-enables the block');
  assert.ok(changes.at(-1).visible.includes('outline'));

  // A fresh controller restores everything from storage.
  const again = createDetailPanel({ ...dom, blocks, storage, media: { matches: false } });
  assert.deepEqual(again.layout.order, ['backlinks', 'outline', 'outgoing', 'mentions']);
  assert.equal(again.open, true);
});

test('narrow screens: overlay, closed at load, Escape closes without touching the desktop preference', () => {
  const storage = memoryStorage({ [DETAIL_OPEN_KEY]: '1' });
  const dom = {
    panel: element('aside', 'detailPanel'), container: element('div'), toggleButton: element('button'),
    closeButton: element('button'), settingsButton: element('button'), settings: element('div'),
  };
  dom.settings.hidden = true;
  const blocks = DETAIL_BLOCKS.map((block) => ({ ...block, element: element('section') }));
  const panel = createDetailPanel({ ...dom, blocks, storage, media: { matches: true } });
  assert.equal(dom.panel.hidden, true);
  assert.ok(dom.panel.classes.has('is-overlay'));
  click(dom.toggleButton);
  assert.equal(panel.open, true);
  let stopped = false;
  dom.panel.listeners.keydown.forEach((fn) => fn({ key: 'Escape', stopPropagation: () => { stopped = true; } }));
  assert.equal(panel.open, false);
  assert.ok(stopped);
  assert.equal(storage.data.get(DETAIL_OPEN_KEY), '1', 'narrow toggles are not persisted');
});

test('markup: third column after the editor, toolbar toggle, links blocks moved out of the editor view', () => {
  const main = html.indexOf('</main>');
  const panel = html.indexOf('<aside id="detailPanel"');
  assert.ok(main > 0 && panel > main, 'detail panel is the column right of <main>');
  assert.match(html, /<button id="detailPanelBtn"[^>]*aria-pressed="true" aria-controls="detailPanel"/);
  const editorView = html.slice(html.indexOf('<section id="editorView"'), html.indexOf('<section id="attachmentView"'));
  assert.doesNotMatch(editorView, /backlinksPanel|outgoingList|mentionsList/);
  for (const id of ids) assert.match(html, new RegExp(`data-detail-block="${id}"`));
  for (const id of ['backlinksPanel', 'backlinksList', 'outgoingList', 'mentionsSection', 'detailOutlineList']) {
    assert.ok(html.slice(panel).includes(`id="${id}"`), id);
  }
});

test('workspace: the Recycle Bin delete button lives in the Settings Files section, not at the bottom of the sidebar', () => {
  assert.doesNotMatch(html, /sidebar-foot/);
  assert.doesNotMatch(html, /<dialog id="settingsDialog"/);
  const settings = html.slice(html.indexOf('<section id="settingsPanelFiles"'), html.indexOf('<section id="settingsPanelSpellcheck"'));
  assert.match(settings, /<button id="deleteNoteBtn" class="btn btn-danger"/);
  assert.match(mainSource, /function deleteCurrentNote\(\) \{[\s\S]*?closeUtilityTab\(utilityTabs\.active\);[\s\S]*?askDelete\(/,
    'leaves the Settings tab, then the existing confirmation dialog');
  for (const key of ['deleteNoteSettingsTitle', 'deleteNoteSettingsHint', 'deleteNoteSettings', 'deleteNote']) {
    assert.ok(MESSAGES[key]?.[0] && MESSAGES[key]?.[1], key);
  }
});
