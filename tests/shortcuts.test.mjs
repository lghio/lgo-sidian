import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMAND_SHORTCUTS, commandForEvent, commandShortcutLabel, formatShortcut, isMacPlatform, matchesCommand,
} from '../src/js/shortcuts.js';
import { isSearchShortcut } from '../src/js/search.js';
import { isMoveShortcut } from '../src/js/moveNote.js';
import { isSwitcherShortcut } from '../src/js/quickSwitcher.js';

test('platform detection prefers userAgentData and recognises macOS', () => {
  assert.equal(isMacPlatform({ platform: 'MacIntel' }), true);
  assert.equal(isMacPlatform({ userAgentData: { platform: 'macOS' }, platform: 'Win32' }), true);
  assert.equal(isMacPlatform({ platform: 'Win32' }), false);
  assert.equal(isMacPlatform({}), false);
  assert.equal(isMacPlatform(null), false);
});

test('shortcut labels follow platform and language', () => {
  const search = COMMAND_SHORTCUTS.search[0];
  assert.deepEqual(formatShortcut(search, { mac: false, lang: 'fr' }),
    { text: 'Ctrl+Maj+F', spoken: 'Ctrl+Maj+F', aria: 'Control+Shift+F' });
  assert.deepEqual(formatShortcut(search, { mac: false, lang: 'en' }),
    { text: 'Ctrl+Shift+F', spoken: 'Ctrl+Shift+F', aria: 'Control+Shift+F' });
  assert.deepEqual(formatShortcut(search, { mac: true, lang: 'en' }),
    { text: '⇧⌘F', spoken: 'Cmd+Shift+F', aria: 'Meta+Shift+F' });
  assert.equal(formatShortcut(COMMAND_SHORTCUTS['mode-live'][0], { mac: true }).text, '⌘2');
  assert.equal(commandShortcutLabel('next-mode', { mac: false }).text, 'Ctrl+E');
  assert.equal(commandShortcutLabel('search', { mac: false }).aria, 'Control+Shift+F Control+K');
  assert.equal(commandShortcutLabel('new-note', { mac: false }), null);
  assert.equal(commandShortcutLabel('view-files', { mac: true }), null);
});

test('Ctrl/Cmd+Shift+F and Ctrl/Cmd+K open vault search; Ctrl/Cmd+F stays in-note', () => {
  for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
    assert.ok(isSearchShortcut({ ...mod, shiftKey: true, key: 'F' }));
    assert.ok(isSearchShortcut({ ...mod, shiftKey: true, key: 'f' }));
    assert.ok(isSearchShortcut({ ...mod, key: 'k' }));
    assert.ok(!isSearchShortcut({ ...mod, key: 'f' }), 'Ctrl+F reste la recherche dans la note');
    assert.ok(!isSearchShortcut({ ...mod, shiftKey: true, key: 'K' }), 'Ctrl+Maj+K reste à CodeMirror');
    assert.ok(!isSearchShortcut({ ...mod, shiftKey: true, altKey: true, key: 'F' }));
    assert.ok(!isSearchShortcut({ ...mod, shiftKey: true, key: 'F', isComposing: true }));
  }
  assert.ok(!isSearchShortcut({ shiftKey: true, key: 'F' }));
});

test('mode shortcuts match the digit row on QWERTY and AZERTY but never AltGr', () => {
  assert.equal(commandForEvent({ ctrlKey: true, key: '1', code: 'Digit1' }), 'mode-edit');
  assert.equal(commandForEvent({ ctrlKey: true, key: '&', code: 'Digit1' }), 'mode-edit');
  assert.equal(commandForEvent({ metaKey: true, key: 'é', code: 'Digit2' }), 'mode-live');
  assert.equal(commandForEvent({ ctrlKey: true, key: '"', code: 'Digit3' }), 'mode-split');
  assert.equal(commandForEvent({ ctrlKey: true, key: "'", code: 'Digit4' }), 'mode-view');
  assert.equal(commandForEvent({ ctrlKey: true, key: 'E', code: 'KeyE' }), 'next-mode');
  // Ancien comportement conservé : Ctrl/Cmd+Maj+chiffre (AZERTY) bascule toujours, sans être affiché.
  assert.equal(commandForEvent({ ctrlKey: true, shiftKey: true, key: '1', code: 'Digit1' }), 'mode-edit');
  assert.equal(commandForEvent({ metaKey: true, shiftKey: true, key: '$', code: 'Digit4' }), 'mode-view');
  assert.equal(commandShortcutLabel('mode-edit', { mac: false }).text, 'Ctrl+1');
  assert.equal(commandShortcutLabel('mode-edit', { mac: false }).aria, 'Control+1');
  assert.equal(commandForEvent({ ctrlKey: true, altKey: true, key: '#', code: 'Digit3' }), null);
  assert.equal(commandForEvent({ key: '1', code: 'Digit1' }), null);
  assert.equal(commandForEvent({ ctrlKey: true, shiftKey: true, key: 'X' }), null);
  assert.ok(!matchesCommand({ ctrlKey: true, key: '1' }, 'new-note'));
});

test('declared shortcuts do not collide with other global or editor bindings', () => {
  const taken = [
    { ctrlKey: true, shiftKey: true, key: 'M' }, // déplacer la note
    { ctrlKey: true, shiftKey: true, key: 'X' }, // barré (CodeMirror)
    { ctrlKey: true, key: 'f' }, { ctrlKey: true, key: 's' }, { ctrlKey: true, key: 'b' },
    { ctrlKey: true, key: 'i' }, { ctrlKey: true, key: '`' },
  ];
  for (const event of taken) assert.equal(commandForEvent(event), null, JSON.stringify(event));
  for (const [id, shortcuts] of Object.entries(COMMAND_SHORTCUTS)) {
    for (const shortcut of shortcuts) {
      const event = { ctrlKey: true, shiftKey: Boolean(shortcut.shift), key: shortcut.key, code: shortcut.code };
      assert.equal(commandForEvent(event), id);
      assert.equal(isSwitcherShortcut(event), id === 'switcher');
      assert.equal(isMoveShortcut(event), false);
    }
  }
});
