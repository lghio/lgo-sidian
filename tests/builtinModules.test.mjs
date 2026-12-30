import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinModules } from '../src/js/builtinModules.js';
import { initSettings, SETTINGS_TABS } from '../src/js/settings.js';

const ids = ['tables', 'galleries', 'tasks', 'diagrams', 'copy-html'];

function storageWith(raw = null) {
  const writes = [];
  return {
    writes,
    getItem(key) {
      assert.equal(key, 'builtinModules.v1');
      return raw;
    },
    setItem(key, value) {
      writes.push([key, JSON.parse(value)]);
      raw = value;
    },
  };
}

test('modules default to enabled; unknown ids, invalid values and unchanged states never write', () => {
  const storage = storageWith();
  const { isEnabled, setEnabled } = createBuiltinModules(storage);
  for (const id of ids) {
    assert.equal(isEnabled(id), true);
    assert.deepEqual(setEnabled(id, true), { changed: false, persisted: null });
  }
  for (const id of ['other', '__proto__', 'constructor', ['tables']]) {
    assert.equal(isEnabled(id), false);
    assert.deepEqual(setEnabled(id, false), { changed: false, persisted: null });
  }
  for (const value of ['false', null, 0]) {
    assert.deepEqual(setEnabled('tasks', value), { changed: false, persisted: null });
    assert.equal(isEnabled('tasks'), true);
  }
  assert.deepEqual(storage.writes, []);
});

test('load only known booleans with defaults per key and persist disable/enable across reloads', () => {
  const storage = storageWith('{"tables":false,"galleries":"false","diagrams":null,"other":true,"__proto__":false}');
  const modules = createBuiltinModules(storage);
  assert.deepEqual(ids.map(modules.isEnabled), [false, true, true, true, true]);
  assert.deepEqual(modules.setEnabled('tables', false), { changed: false, persisted: null });
  assert.deepEqual(storage.writes, []);

  assert.deepEqual(modules.setEnabled('copy-html', false), { changed: true, persisted: true });
  const reloaded = createBuiltinModules(storage);
  assert.deepEqual(ids.map(reloaded.isEnabled), [false, true, true, true, false]);
  assert.deepEqual(reloaded.setEnabled('copy-html', true), { changed: true, persisted: true });
  assert.deepEqual(storage.writes, [
    ['builtinModules.v1', { tables: false, galleries: true, tasks: true, diagrams: true, 'copy-html': false }],
    ['builtinModules.v1', { tables: false, galleries: true, tasks: true, diagrams: true, 'copy-html': true }],
  ]);
  assert.deepEqual(ids.map(createBuiltinModules(storage).isEnabled), [false, true, true, true, true]);
});

test('malformed or non-object JSON leaves defaults and can be replaced by a valid change', () => {
  for (const raw of ['{"tables":', 'null', '[]', '"tables"', 'false']) {
    const storage = storageWith(raw);
    const modules = createBuiltinModules(storage);
    assert.deepEqual(ids.map(modules.isEnabled), [true, true, true, true, true], raw);
    assert.deepEqual(storage.writes, []);
    assert.deepEqual(modules.setEnabled('galleries', false), { changed: true, persisted: true });
    assert.equal(createBuiltinModules(storage).isEnabled('galleries'), false);
  }
});

function unavailable() {
  throw new Error('Storage unavailable');
}

test('missing or throwing storage does not prevent in-memory changes', () => {
  const readOnly = { getItem: () => '{"tables":false}', setItem: unavailable };
  assert.equal(createBuiltinModules(readOnly).isEnabled('tables'), false);
  for (const storage of [null, {}, readOnly, { getItem: unavailable, setItem: unavailable }]) {
    const modules = createBuiltinModules(storage);
    assert.equal(modules.isEnabled('diagrams'), true);
    assert.deepEqual(modules.setEnabled('diagrams', false), { changed: true, persisted: false });
    assert.equal(modules.isEnabled('diagrams'), false);
    assert.deepEqual(modules.setEnabled('diagrams', false), { changed: false, persisted: null });
    assert.deepEqual(modules.setEnabled('diagrams', true), { changed: true, persisted: false });
    assert.equal(modules.isEnabled('diagrams'), true);
  }
});

test('the default uses localStorage without requiring its getter to succeed', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  const storage = storageWith('{"diagrams":false}');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  assert.equal(createBuiltinModules().isEnabled('diagrams'), false);

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: unavailable });
  const fallback = createBuiltinModules();
  assert.equal(fallback.isEnabled('diagrams'), true);
  assert.deepEqual(fallback.setEnabled('diagrams', false), { changed: true, persisted: false });
});

function settingsFixture(t, tabIds) {
  globalThis.document = { createElement: () => ({ append() {}, appendChild() {} }) };
  t.after(() => { delete globalThis.document; });
  const tabList = new EventTarget();
  let focused;
  const tabs = tabIds.map((id) => Object.assign(new EventTarget(), {
    dataset: { settingsTab: id },
    parentElement: tabList,
    classList: { toggle() {} },
    setAttribute(name, value) { this[name] = value; },
    focus() { focused = id; },
  }));
  const panels = tabIds.map((id) => ({ dataset: { settingsPanel: id } }));
  return {
    options: {
      dialog: { showModal() { this.open = true; } },
      closeButton: new EventTarget(),
      tabs,
      panels,
      sidecarToggle: new EventTarget(),
      isSidecarShown: () => false,
      onSidecarChange() {},
      whatsNew: { replaceChildren() {}, appendChild() {} },
      about: { version: {}, buildDate: {}, runtimeLabel: {}, runtimeVersion: {}, link: new EventTarget() },
    },
    keydown(key) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
      tabList.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    },
    assertSelected(id) {
      assert.equal(focused, id);
      for (const [index, tab] of tabs.entries()) {
        const active = tabIds[index] === id;
        assert.equal(tab['aria-selected'], String(active));
        assert.equal(tab.tabIndex, active ? 0 : -1);
        assert.equal(panels[index].hidden, !active);
      }
    },
  };
}

test('settings bind iterable module checkboxes and restore real state only on explicit refusal', (t) => {
  const { options } = settingsFixture(t, SETTINGS_TABS);
  const modules = createBuiltinModules(null);
  modules.setEnabled('tasks', false);
  const toggles = ids.map((id) => Object.assign(new EventTarget(), { dataset: { builtinModule: id } }));
  const calls = [];
  const reads = [];
  const settings = initSettings({
    ...options,
    moduleToggles: toggles.values(),
    isModuleEnabled(id) {
      reads.push(id);
      return modules.isEnabled(id);
    },
    onModuleChange(id, enabled) {
      calls.push([id, enabled]);
      if (id === 'diagrams') return false;
      modules.setEnabled(id, enabled);
    },
  });
  settings.open('modules');
  assert.deepEqual(toggles.map((toggle) => toggle.checked), [true, true, false, true, true]);
  reads.length = 0;
  const [, , tasks, diagrams] = toggles;
  tasks.checked = true;
  tasks.dispatchEvent(new Event('change'));
  diagrams.checked = false;
  diagrams.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, [['tasks', true], ['diagrams', false]]);
  assert.deepEqual(reads, ['diagrams']);
  assert.equal(tasks.checked, true);
  assert.equal(modules.isEnabled('tasks'), true);
  assert.equal(diagrams.checked, true);

  modules.setEnabled('tables', false);
  settings.refresh();
  assert.equal(toggles[0].checked, false);
});

test('settings keyboard navigation includes Modules when present and skips it in old markup', (t) => {
  assert.deepEqual(SETTINGS_TABS, ['general', 'modules', 'whats-new', 'about']);
  const withModules = settingsFixture(t, SETTINGS_TABS);
  initSettings(withModules.options).open();
  withModules.assertSelected('general');
  withModules.keydown('ArrowRight');
  withModules.assertSelected('modules');
  withModules.keydown('ArrowRight');
  withModules.assertSelected('whats-new');
  withModules.keydown('ArrowLeft');
  withModules.assertSelected('modules');

  const old = settingsFixture(t, ['general', 'whats-new', 'about']);
  initSettings(old.options).open('modules');
  old.assertSelected('general');
  old.keydown('ArrowRight');
  old.assertSelected('whats-new');
  old.keydown('ArrowLeft');
  old.keydown('ArrowLeft');
  old.assertSelected('about');
  old.keydown('ArrowRight');
  old.assertSelected('general');
});
