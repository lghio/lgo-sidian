import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as lucide from 'lucide-static';
import { TABLE_ACTIONS } from '../src/js/tableEditing.js';
import { setupTableToolbar, TABLE_TOOLS, tableToolItems } from '../src/js/tableToolbar.js';
import { MESSAGES } from '../src/js/messages.js';

const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const toolbarSource = readFileSync(new URL('../src/js/formatToolbar.js', import.meta.url), 'utf8');
const iconList = /const ICONS = \{([^}]+)\}/.exec(toolbarSource)[1].split(',').map((s) => s.trim()).filter(Boolean);

test('H1, H2 and H3 are direct icon buttons; H4-H6 and paragraph stay in the « more headings » menu', () => {
  for (const level of [1, 2, 3]) {
    const button = new RegExp(`<button type="button" data-format="h${level}" data-icon="Heading${level}"[^>]*>`).exec(html);
    assert.ok(button, `h${level} direct button`);
    assert.doesNotMatch(button[0], /role="menuitem"/);
  }
  for (const format of ['h4', 'h5', 'h6', 'h0']) {
    assert.match(html, new RegExp(`role="menuitem" data-format="${format}"`), format);
  }
  assert.match(html, /id="headingMenuBtn"[^>]*data-i18n-title="fmtMoreHeadings"/);
  for (const icon of ['Heading1', 'Heading2', 'Heading3']) assert.ok(iconList.includes(icon), icon);
});

test('table strip actions exist in tableEditing, have FR/EN labels and bundled icons', () => {
  assert.ok(TABLE_TOOLS.length >= 15);
  for (const { action, icon, labelKey } of TABLE_TOOLS) {
    assert.ok(TABLE_ACTIONS.includes(action), action);
    assert.ok(MESSAGES[labelKey]?.[0] && MESSAGES[labelKey]?.[1], labelKey);
    assert.ok(iconList.includes(icon), `${icon} registered in formatToolbar ICONS`);
    assert.ok(lucide[icon], `${icon} exists in lucide-static`);
  }
  assert.ok(MESSAGES.tableMoreActions && MESSAGES.fmtMoreHeadings);
  for (const action of ['add-row', 'delete-row', 'add-column', 'delete-column', 'align-left', 'align-center', 'align-right']) {
    assert.ok(TABLE_TOOLS.some((tool) => tool.action === action), action);
  }
  const items = tableToolItems();
  assert.ok(!items[0].sep && !items.at(-1).sep, 'no leading/trailing separator');
  assert.ok(items.every((item, i) => !item.sep || !items[i + 1]?.sep), 'no double separator');
  assert.match(html, /<div id="tableToolbar" class="format-bar table-toolbar" role="toolbar"[^>]* hidden><\/div>/);
  assert.match(html, /id="tableToolsBtn"[^>]*aria-expanded="false" aria-controls="tableToolbar"/);
});

function fakeDom() {
  const listeners = new Map();
  const make = (tag) => {
    const el = {
      tagName: tag.toUpperCase(), dataset: {}, attributes: {}, children: [], hidden: false, disabled: false, className: '',
      classList: { set: new Set(), toggle(name, on) { on ? this.set.add(name) : this.set.delete(name); }, contains(n) { return this.set.has(n); } },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      getAttribute(name) { return this.attributes[name]; },
      insertAdjacentHTML(_, markup) { this.icon = markup; },
      append(...nodes) { this.children.push(...nodes); },
      focus() { focused = this; },
      addEventListener(type, fn) { listeners.set(`${this.id}:${type}`, fn); },
      closest() { return this.tagName === 'BUTTON' ? this : null; },
      querySelector() { return this.children.find((child) => child.tagName === 'BUTTON' && !child.disabled) ?? null; },
    };
    return el;
  };
  let focused = null;
  const doc = { createElement: make };
  const strip = Object.assign(make('div'), { id: 'tableToolbar', ownerDocument: doc });
  const toggle = Object.assign(make('button'), { id: 'tableToolsBtn' });
  const fire = (el, type, event) => listeners.get(`${el.id}:${type}`)?.(event);
  return { strip, toggle, fire, focused: () => focused };
}

test('table icon expands the strip, re-click or Escape folds it, buttons run the action', () => {
  const { strip, toggle, fire, focused } = fakeDom();
  const ran = [];
  let more = 0;
  const controller = setupTableToolbar({
    strip, toggle, run: (action) => ran.push(action), more: () => { more += 1; },
    icon: (name) => `<svg data-name="${name}"></svg>`, label: (key) => MESSAGES[key][0],
  });
  const buttons = strip.children.filter((child) => child.tagName === 'BUTTON');
  assert.equal(buttons.length, TABLE_TOOLS.length + 1, 'one button per action + « more »');
  assert.equal(buttons[0].title, 'Insérer un tableau');
  assert.equal(buttons[0].dataset.i18nTitle, 'tableInsert');
  assert.equal(strip.hidden, true, 'folded by default');
  assert.equal(toggle.attributes['aria-expanded'], 'false');

  controller.toggle({ focus: true });
  assert.equal(strip.hidden, false);
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(focused(), buttons[0]);

  const addRow = buttons.find((b) => b.dataset.tableAction === 'add-row');
  fire(strip, 'click', { target: addRow });
  fire(strip, 'click', { target: buttons.at(-1) });
  assert.deepEqual(ran, ['add-row']);
  assert.equal(more, 1);
  addRow.disabled = true;
  fire(strip, 'click', { target: addRow });
  assert.deepEqual(ran, ['add-row'], 'disabled buttons do nothing');

  let stopped = false;
  fire(strip, 'keydown', { key: 'Escape', stopPropagation: () => { stopped = true; } });
  assert.equal(strip.hidden, true);
  assert.ok(stopped);
  assert.equal(focused(), toggle, 'focus returns to the table icon');

  controller.toggle();
  controller.toggle();
  assert.equal(strip.hidden, true, 're-click folds');

  toggle.hidden = true;
  controller.setExpanded(true);
  assert.equal(strip.hidden, true, 'never expands while the Tables module hides the icon');
});
