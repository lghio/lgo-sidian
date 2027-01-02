import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createUtilityTabs, UTILITY_TABS } from '../src/js/utilityTabs.js';
import { selectFileSafely } from '../src/js/noteSelection.js';
import { switcherResults } from '../src/js/quickSwitcher.js';
import { refreshHelpShortcuts } from '../src/js/help.js';
import { MESSAGES } from '../src/js/messages.js';

const [dashboard, gallery, help, index] = UTILITY_TABS;

test('utility tabs are singletons; inactive close does not affect the active view or navigation', () => {
  const tabs = createUtilityTabs();
  tabs.activate(help);
  tabs.activate(index);
  tabs.activate(help);
  assert.deepEqual(tabs.entries(), [help, index]);
  assert.equal(tabs.active, help);
  const activation = tabs.generation;
  tabs.close(index);
  assert.equal(tabs.generation, activation);
  assert.equal(tabs.active, help);
  assert.deepEqual(tabs.entries(), [help]);
  tabs.close(help);
  assert.equal(tabs.active, null);
  assert.notEqual(tabs.generation, activation);
});

test('vault reset discards only Dashboard; lightweight tabs remain available without a vault', () => {
  const tabs = createUtilityTabs();
  tabs.activate(dashboard);
  tabs.activate(gallery);
  tabs.activate(help);
  tabs.activate(index);
  tabs.resetVault();
  assert.deepEqual(tabs.entries(), [gallery, help, index]);
  assert.equal(tabs.active, index);
  tabs.activate(dashboard);
  tabs.resetVault();
  assert.equal(tabs.active, null);
  assert.deepEqual(tabs.entries(), [gallery, help, index]);

  const commands = UTILITY_TABS.filter((tab) => !tab.needsVault);
  for (const [query, expected] of [['Aide', 'help'], ['Help', 'help'], ['Indexation', 'index'], ['Indexing', 'index'],
    ['Galerie', 'gallery'], ['Gallery', 'gallery'], ['Paramètres', 'settings'], ['Settings', 'settings'],
    ['Nouveautés', 'whats-new'], ['propos', 'about'], ['About', 'about']]) {
    assert.equal(switcherResults(query, [], commands)[0].command, expected);
  }
});

test('an activation interrupts a pending note read even if the utility is closed before it returns', async () => {
  const tabs = createUtilityTabs();
  const generation = tabs.generation;
  let finishRead;
  let selected = false;
  const selection = selectFileSafely({
    relativePath: 'B.md',
    isSelectionCurrent: () => generation === tabs.generation,
    isDirty: () => false,
    saveCurrent: () => assert.fail('navigation must not save a clean note'),
    readFile: () => new Promise((resolve) => { finishRead = resolve; }),
    onSelected: () => { selected = true; },
  });
  await Promise.resolve();
  assert.equal(typeof finishRead, 'function');
  tabs.activate(index);
  tabs.close(index);
  finishRead({ content: 'obsolete selection' });
  assert.equal(await selection, 'stale');
  assert.equal(selected, false);
});

test('offline help links to local topics, localizes them and displays the real editor/search shortcuts', () => {
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  const section = html.slice(html.indexOf('<section id="help-panel"'), html.indexOf('<section id="index-panel"'));
  const links = [...section.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(links, ['#helpNavigation', '#helpSearch', '#helpModes', '#helpShortcuts']);
  for (const href of links) assert.ok(section.includes(`id="${href.slice(1)}"`));
  for (const [, key] of section.matchAll(/data-i18n(?:-aria-label)?="([^"]+)"/g)) {
    assert.ok(MESSAGES[key]?.every(Boolean), key);
  }
  const keys = [...section.matchAll(/data-help-shortcut="([^"]+)"(?: data-shortcut-alias="([^"]+)")?/g)]
    .map(([, helpShortcut, shortcutAlias]) => ({
      dataset: { helpShortcut, shortcutAlias }, setAttribute(_, value) { this.spoken = value; },
    }));
  const navigator = { platform: 'Win32' };
  const panel = { ownerDocument: { defaultView: { navigator } }, querySelectorAll: () => keys };
  refreshHelpShortcuts(panel, 'fr');
  assert.deepEqual(keys.map(({ textContent }) => textContent),
    ['Ctrl+1', 'Ctrl+2', 'Ctrl+3', 'Ctrl+4', 'Ctrl+P', 'Ctrl+Maj+F', 'Ctrl+K', 'Ctrl+F', 'Ctrl+S', 'Ctrl+E']);
  navigator.platform = 'MacIntel';
  refreshHelpShortcuts(panel, 'en');
  assert.equal(keys[5].textContent, '⇧⌘F');
  assert.equal(keys[5].spoken, 'Cmd+Shift+F');
});
