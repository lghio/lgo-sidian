import test from 'node:test';
import assert from 'node:assert/strict';
import { initQuickSwitcher, isSwitcherShortcut, switcherResults } from '../src/js/quickSwitcher.js';
import { MODES, modeLabelKey } from '../src/js/modes.js';

const notes = [
  { name: 'Projet', relativePath: 'Équipe/Projet.md' },
  { name: 'Plan', relativePath: 'Archive/Plan.md' },
];
const commands = [
  { id: 'mode-live', labelKey: 'modeLive' },
  { id: 'new-note', labelKey: 'newNote' },
];
const allModeCommands = MODES.map((mode) => ({ id: `mode-${mode}`, labelKey: modeLabelKey(mode) }));
const cycle = { id: 'next-mode', labelKey: 'switcherNextMode' };

test('quick switcher ranks accents, paths and subsequences, and matches both command translations', () => {
  assert.equal(switcherResults('prjt equipe', notes, commands)[0].path, 'Équipe/Projet.md');
  assert.equal(switcherResults('arch plan', notes, commands)[0].path, 'Archive/Plan.md');
  assert.equal(switcherResults('live preview', notes, commands)[0].command, 'mode-live');
  assert.equal(switcherResults('edition direct', notes, commands)[0].command, 'mode-live');
  assert.deepEqual(switcherResults('unknown', notes, commands), []);
  assert.equal(switcherResults('', notes, commands, undefined, 2).length, 2);
});

test('only Ctrl/Cmd+P opens the quick switcher', () => {
  for (const combo of [{ ctrlKey: true }, { metaKey: true }]) {
    assert.ok(isSwitcherShortcut({ ...combo, key: 'p' }));
    assert.ok(!isSwitcherShortcut({ ...combo, shiftKey: true, key: 'p' }));
    assert.ok(!isSwitcherShortcut({ ...combo, altKey: true, key: 'p' }));
    assert.ok(!isSwitcherShortcut({ ...combo, isComposing: true, key: 'p' }));
  }
  assert.ok(!isSwitcherShortcut({ key: 'p' }));
});

function fixture() {
  const doc = {
    querySelector: () => dialog.open ? dialog : null,
    createElement: () => node(),
  };
  function node() {
    const attrs = new Map();
    const listeners = new Map();
    return {
      attrs, children: [], ownerDocument: doc,
      addEventListener: (key, fn) => listeners.set(key, fn),
      emit: (key, extra) => listeners.get(key)({ preventDefault() {}, stopPropagation() {}, ...extra }),
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children.length = 0; },
      insertAdjacentHTML(position, html) { this.insertion = { position, html }; },
      setAttribute: (name, value) => attrs.set(name, value),
      removeAttribute: (name) => attrs.delete(name),
      scrollIntoView(options) { this.scrollOptions = options; },
      focus() { doc.activeElement = this; },
    };
  }
  const [dialog, input, list, status, closeButton, editor, actionFocus] = Array.from({ length: 7 }, node);
  doc.defaultView = node();
  doc.defaultView.navigator = { platform: 'Win32' };
  doc.body = node();
  dialog.open = false;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; doc.body.focus(); };
  editor.focus();
  return { dialog, input, list, status, closeButton, editor, actionFocus, doc };
}

test('opening, keyboard/click selection and Escape respect focus and run only the chosen action', () => {
  const { dialog, input, list, status, closeButton, editor, actionFocus, doc } = fixture();
  const chosen = [];
  initQuickSwitcher({
    dialog, input, list, status, closeButton, getNotes: () => notes, getCommands: () => commands,
    onChoose: (item) => {
      assert.equal(dialog.open, false);
      chosen.push(item.command || item.path);
      actionFocus.focus();
    },
  });
  const open = () => doc.defaultView.emit('keydown', { key: 'p', ctrlKey: true });
  open();
  assert.equal(doc.activeElement, input);
  const [modeOption, newNoteOption] = list.children;
  const [head] = modeOption.children;
  const [, keys, spoken] = head.children;
  assert.equal(keys.textContent, 'Ctrl+2');
  assert.equal(keys.attrs.get('aria-hidden'), 'true');
  assert.equal(spoken.textContent, ' (raccourci : Ctrl+2)');
  assert.equal(modeOption.attrs.get('aria-keyshortcuts'), 'Control+2');
  assert.equal(newNoteOption.children[0].children.length, 1, 'no shortcut shown without a binding');
  assert.equal(newNoteOption.attrs.has('aria-keyshortcuts'), false);
  assert.equal(input.attrs.get('aria-expanded'), 'true');
  input.emit('keydown', { key: 'ArrowDown' });
  assert.equal(list.children[1].attrs.get('aria-selected'), 'true');
  input.emit('keydown', { key: 'Enter' });
  assert.deepEqual(chosen, ['new-note']);
  assert.equal(doc.activeElement, actionFocus);

  editor.focus();
  open();
  input.value = 'equipe prjt';
  input.emit('input');
  assert.equal(list.children.length, 1);
  list.children[0].emit('click');
  assert.deepEqual(chosen, ['new-note', 'Équipe/Projet.md']);
  assert.equal(doc.activeElement, actionFocus);

  editor.focus();
  open();
  dialog.emit('cancel');
  assert.equal(doc.activeElement, editor);
  assert.equal(input.attrs.get('aria-expanded'), 'false');
  assert.equal(input.attrs.has('aria-activedescendant'), false);
});

test('captures the editor context before moving focus, once per palette session', () => {
  const { dialog, input, list, status, closeButton, editor, doc } = fixture();
  let captures = 0;
  const chosen = [];
  initQuickSwitcher({
    dialog, input, list, status, closeButton, getNotes: () => [], getCommands: () => commands,
    captureContext: () => {
      assert.equal(doc.activeElement, editor);
      return ++captures;
    },
    onChoose: (_item, snapshot) => chosen.push(snapshot),
  });
  const open = () => doc.defaultView.emit('keydown', { key: 'p', ctrlKey: true });
  open();
  input.emit('input');
  input.emit('keydown', { key: 'Enter' });
  open();
  dialog.emit('cancel');
  open();
  input.emit('keydown', { key: 'Enter' });
  assert.deepEqual(chosen, [1, 3]);
});

test('default palette groups only the four contiguous mode choices and navigates across the group', () => {
  const { dialog, input, list, status, closeButton, doc } = fixture();
  const chosen = [];
  let available = [commands[1], ...allModeCommands, cycle];
  const { refresh } = initQuickSwitcher({
    dialog, input, list, status, closeButton, getNotes: () => [], getCommands: () => available,
    onChoose: (item) => chosen.push(item.command),
  });
  const open = () => doc.defaultView.emit('keydown', { key: 'p', ctrlKey: true });
  const key = (key) => input.emit('keydown', { key });
  open();
  const [unrelated, group, cycleOption] = list.children;
  const [title, ...modeOptions] = group.children;
  assert.equal(group.attrs.get('role'), 'group');
  assert.equal(group.attrs.get('aria-labelledby'), title.id);
  assert.equal(title.textContent, 'Modes de l’éditeur');
  assert.equal(title.attrs.has('role'), false);
  assert.deepEqual(modeOptions.map((option) => option.children[0].children[0].textContent),
    ['Édition', 'Édition en direct', 'Édition + aperçu', 'Lecture']);

  const icons = new Set();
  modeOptions.forEach((option, i) => {
    assert.equal(option.attrs.get('role'), 'option');
    assert.equal(option.attrs.get('aria-keyshortcuts'), `Control+${i + 1}`);
    const { html } = option.children[0].children[0].insertion;
    assert.match(html, /^<svg aria-hidden="true" focusable="false"/);
    icons.add(html);
    key('ArrowDown');
    assert.equal(input.attrs.get('aria-activedescendant'), option.id);
    assert.deepEqual(option.scrollOptions, { block: 'nearest' });
    assert.equal(option.attrs.get('aria-selected'), 'true');
  });
  assert.equal(icons.size, 4);
  key('ArrowDown');
  assert.equal(cycleOption.attrs.get('aria-keyshortcuts'), 'Control+E');
  assert.equal(cycleOption.children[0].children[0].insertion, undefined);
  assert.equal(input.attrs.get('aria-activedescendant'), cycleOption.id);
  key('ArrowDown');
  assert.equal(input.attrs.get('aria-activedescendant'), unrelated.id);
  key('ArrowUp');
  key('Enter');
  assert.deepEqual(chosen, ['next-mode']);

  open();
  key('ArrowDown');
  key('ArrowDown');
  refresh();
  assert.equal(list.children[1].children[2].attrs.get('aria-selected'), 'true');
  list.children[1].children[2].emit('click');
  assert.deepEqual(chosen, ['next-mode', 'mode-live']);

  for (const choices of [
    [commands[1], cycle],
    [allModeCommands[0], cycle, ...allModeCommands.slice(1)],
  ]) {
    available = choices;
    open();
    assert.equal(list.children.length, choices.length);
    assert.ok(list.children.every((option) => option.attrs.get('role') === 'option'));
    dialog.emit('cancel');
  }
});

test('filtered results are flat, keep their ranking and retain decorative mode icons', () => {
  const { dialog, input, list, status, closeButton, doc } = fixture();
  const chosen = [];
  const previewNote = { name: 'Preview', relativePath: 'Preview.md' };
  initQuickSwitcher({
    dialog, input, list, status, closeButton, getNotes: () => [previewNote],
    getCommands: () => [...allModeCommands, cycle],
    onChoose: (item) => chosen.push(item.command),
  });
  doc.defaultView.emit('keydown', { key: 'p', ctrlKey: true });
  input.value = 'preview';
  input.emit('input');
  assert.ok(list.children.every((option) => option.attrs.get('role') === 'option'));
  const resultLabels = list.children.map((option) => option.children[0].children[0]);
  assert.deepEqual(resultLabels.map((label) => label.textContent), ['Preview', 'Édition en direct', 'Édition + aperçu']);
  assert.equal(resultLabels[0].insertion, undefined);
  for (const label of resultLabels.slice(1)) assert.match(label.insertion.html, /aria-hidden="true"/);
  input.emit('keydown', { key: 'ArrowUp' });
  assert.equal(input.attrs.get('aria-activedescendant'), list.children[2].id);
  input.emit('keydown', { key: 'Enter' });
  assert.deepEqual(chosen, ['mode-split']);
});
