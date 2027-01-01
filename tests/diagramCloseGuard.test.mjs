import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askUnsavedChanges, guardedClose, UNSAVED_CHOICES } from '../src/js/diagrams/closeGuard.js';
import { MESSAGES } from '../src/js/messages.js';

function harness({ dirty = false, choice = 'cancel', saveOk = true, dirtyAfterSave = false, busy = false } = {}) {
  const calls = [];
  let isDirtyNow = dirty;
  return {
    calls,
    options: {
      isBusy: () => busy,
      isDirty: async () => { calls.push('isDirty'); return isDirtyNow; },
      ask: async () => { calls.push('ask'); return choice; },
      save: async () => { calls.push('save'); isDirtyNow = dirtyAfterSave; return saveOk; },
      close: () => calls.push('close'),
    },
  };
}

test('regression: a clean diagram closes directly, without any popup', async () => {
  const { calls, options } = harness({ dirty: false });
  assert.equal(await guardedClose(options), 'closed');
  assert.deepEqual(calls, ['isDirty', 'close']);
});

test('regression: « Fermer » with unsaved changes asks Save / Don’t save / Cancel (never a silent no-op)', async () => {
  const cancel = harness({ dirty: true, choice: 'cancel' });
  assert.equal(await guardedClose(cancel.options), 'cancelled');
  assert.deepEqual(cancel.calls, ['isDirty', 'ask'], 'cancel keeps the editor open');

  const discard = harness({ dirty: true, choice: 'discard' });
  assert.equal(await guardedClose(discard.options), 'discarded');
  assert.deepEqual(discard.calls, ['isDirty', 'ask', 'close'], 'don’t save closes without writing');

  const save = harness({ dirty: true, choice: 'save' });
  assert.equal(await guardedClose(save.options), 'saved');
  assert.deepEqual(save.calls, ['isDirty', 'ask', 'save', 'isDirty', 'close']);
});

test('save failure, new edits during the save or a stale session keep the editor open', async () => {
  const failed = harness({ dirty: true, choice: 'save', saveOk: false });
  assert.equal(await guardedClose(failed.options), 'kept');
  assert.ok(!failed.calls.includes('close'));

  const edited = harness({ dirty: true, choice: 'save', dirtyAfterSave: true });
  assert.equal(await guardedClose(edited.options), 'kept');
  assert.ok(!edited.calls.includes('close'));

  const thrown = harness({ dirty: true, choice: 'save' });
  thrown.options.save = async () => { throw new Error('409'); };
  assert.equal(await guardedClose(thrown.options), 'kept');

  const stale = harness({ dirty: true, choice: 'discard' });
  let current = true;
  stale.options.ask = async () => { current = false; return 'discard'; };
  stale.options.isCurrent = () => current;
  assert.equal(await guardedClose(stale.options), 'kept');
  assert.ok(!stale.calls.includes('close'));
});

test('unreadable draft counts as unsaved; busy editor ignores the click; unknown answers cancel', async () => {
  const unreadable = harness({ choice: 'cancel' });
  unreadable.options.isDirty = async () => { throw new Error('frame'); };
  assert.equal(await guardedClose(unreadable.options), 'cancelled');
  assert.deepEqual(unreadable.calls, ['ask']);

  const busy = harness({ dirty: true, busy: true });
  assert.equal(await guardedClose(busy.options), 'busy');
  assert.deepEqual(busy.calls, []);

  const odd = harness({ dirty: true, choice: 'bogus' });
  assert.equal(await guardedClose(odd.options), 'cancelled');
});

test('popup resolves the clicked choice, Escape cancels, and a second request never stacks', async () => {
  const listeners = {};
  const buttons = Object.fromEntries(UNSAVED_CHOICES.map((choice) => [choice, {
    dataset: { unsaved: choice }, closest() { return this; }, focus() { this.focused = true; },
  }]));
  const name = { textContent: '', hidden: true };
  const dialog = {
    open: false,
    querySelector: (selector) => selector === '[data-unsaved-name]' ? name : buttons[/"(\w+)"/.exec(selector)?.[1]],
    addEventListener(type, fn, { signal }) {
      (listeners[type] ??= []).push(fn);
      signal.addEventListener('abort', () => { listeners[type] = listeners[type].filter((f) => f !== fn); });
    },
    showModal() { this.open = true; },
    close() { this.open = false; for (const fn of listeners.close ?? []) fn(); },
  };
  const first = askUnsavedChanges(dialog, { name: 'a/Draw.excalidraw' });
  assert.equal(dialog.open, true);
  assert.equal(name.textContent, 'a/Draw.excalidraw');
  assert.equal(name.hidden, false);
  assert.ok(buttons.save.focused, 'Save is the default action');
  assert.equal(await askUnsavedChanges(dialog), 'cancel', 'already open');
  for (const fn of listeners.click) fn({ target: buttons.discard });
  assert.equal(await first, 'discard');
  assert.equal(dialog.open, false);
  assert.deepEqual(listeners.click, [], 'listeners released');

  const second = askUnsavedChanges(dialog);
  let prevented = false;
  for (const fn of listeners.cancel) fn({ preventDefault: () => { prevented = true; } });
  assert.equal(await second, 'cancel');
  assert.ok(prevented);
  assert.equal(await askUnsavedChanges(null), 'cancel');
});

test('both editors use the shared popup; the old bottom « close without saving » buttons are gone', () => {
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  assert.match(html, /<dialog id="unsavedDialog"/);
  for (const choice of UNSAVED_CHOICES) assert.match(html, new RegExp(`data-unsaved="${choice}"`));
  assert.doesNotMatch(html, /diagramDiscard|data-drawio-discard/);
  for (const file of ['dialog.js', 'inlineDiagram.js']) {
    const source = readFileSync(new URL(`../src/js/diagrams/${file}`, import.meta.url), 'utf8');
    assert.match(source, /guardedClose\(/, file);
    assert.match(source, /askUnsavedChanges\(/, file);
  }
  for (const key of ['unsavedTitle', 'unsavedBody', 'unsavedSave', 'unsavedDiscard', 'unsavedCancel']) {
    assert.ok(MESSAGES[key]?.[0] && MESSAGES[key]?.[1], key);
  }
});
