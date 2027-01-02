import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinModules } from '../src/js/builtinModules.js';
import { initSettings, matchSettings, SETTINGS_SECTIONS } from '../src/js/settings.js';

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
      tabs,
      panels,
      sidecarToggle: new EventTarget(),
      isSidecarShown: () => false,
      onSidecarChange() {},
      whatsNew: { replaceChildren() {}, appendChild() {} },
      about: { version: {}, buildDate: {}, runtimeLabel: {}, runtimeVersion: {}, links: [] },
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
  const { options } = settingsFixture(t, SETTINGS_SECTIONS);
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

test('settings section menu: vertical or horizontal arrows, Home/End, last section kept, missing sections skipped', (t) => {
  const all = settingsFixture(t, SETTINGS_SECTIONS);
  const settings = initSettings(all.options);
  settings.open();
  all.keydown('Home');
  all.assertSelected('appearance');
  all.keydown('ArrowDown');
  all.assertSelected('files');
  all.keydown('ArrowRight');
  all.assertSelected('spellcheck');
  all.keydown('ArrowUp');
  all.keydown('ArrowLeft');
  all.assertSelected('appearance');
  all.keydown('ArrowUp');
  all.assertSelected('server-connection');
  all.keydown('ArrowLeft');
  all.assertSelected('modules');
  all.keydown('ArrowRight');
  all.assertSelected('server-connection');
  all.keydown('ArrowDown');
  all.assertSelected('appearance');
  all.keydown('End');
  all.assertSelected('server-connection');
  settings.open();
  assert.equal(settings.section, 'server-connection', 'reopening without a section keeps the last one');
  settings.open('attachments');
  assert.equal(settings.section, 'attachments');

  const desktop = settingsFixture(t, SETTINGS_SECTIONS.filter((id) => id !== 'server-connection'));
  const desktopSettings = initSettings(desktop.options);
  desktopSettings.open('server-connection');
  assert.equal(desktopSettings.section, 'appearance');
  desktop.keydown('End');
  desktop.assertSelected('modules');
  desktop.keydown('ArrowRight');
  desktop.assertSelected('appearance');

  const old = settingsFixture(t, ['appearance', 'files', 'search']);
  const partial = initSettings(old.options);
  partial.open('modules');
  assert.equal(partial.section, 'appearance');
  old.keydown('ArrowUp');
  old.assertSelected('search');
  old.keydown('ArrowDown');
  old.assertSelected('appearance');
});

test('settings search ignores case and accents, needs every word and keeps whole matching sections', () => {
  const sections = [
    { id: 'appearance', label: 'Apparence', items: ['Thème Système Clair Sombre', 'Apparence des fichiers et dossiers'] },
    { id: 'files', label: 'Fichiers', items: ['Afficher les fichiers sidecar', 'Corbeille : supprimer la note'] },
    { id: 'modules', label: 'Modules intégrés', items: ['Tableaux Tâches Diagrammes'] },
  ];
  assert.deepEqual([...matchSettings('THEME', sections)], [['appearance', [0]]]);
  assert.deepEqual([...matchSettings('fichiers', sections)], [['appearance', [1]], ['files', [0, 1]]]);
  assert.deepEqual([...matchSettings('modules taches', sections)], [['modules', [0]]]);
  assert.deepEqual([...matchSettings('corbeille sidecar', sections)], []);
  assert.equal(matchSettings('   ', sections).size, 0);
});
