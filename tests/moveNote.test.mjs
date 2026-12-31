import test from 'node:test';
import assert from 'node:assert/strict';
import { countLinkSources, filterFolders, initMovePicker, isMoveShortcut, moveErrorKey, moveNoteSafely, normalizeRenameInput } from '../src/js/moveNote.js';
import { MESSAGES } from '../src/js/messages.js';

test('destination filters handle physical paths, accents, translated root and current folder', () => {
  const folders = ['', 'Notes', 'Notes/Été', 'Vide'];
  assert.deepEqual(filterFolders(folders, 'ete notes', 'Racine du vault', 'Notes'), [
    { path: 'Notes/Été', label: 'Notes/Été' },
  ]);
  assert.deepEqual(filterFolders(folders, 'vault root', 'Vault root', 'Notes'), [{ path: '', label: 'Vault root' }]);
  assert.deepEqual(filterFolders(folders, 'vault root', 'Vault root', ''), []);
  assert.deepEqual(filterFolders(folders, 'vide', 'Vault root', ''), [{ path: 'Vide', label: 'Vide' }]);
  const key = { ctrlKey: true, shiftKey: true, key: 'M' };
  assert.ok(isMoveShortcut(key));
  for (const alternate of [{ shiftKey: false }, { ctrlKey: false }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
    assert.ok(!isMoveShortcut({ ...key, ...alternate }));
  }
  for (const [fr, en] of Object.entries(MESSAGES).filter(([key]) => key.startsWith('move')).map(([, pair]) => pair)) {
    assert.ok(fr && en);
  }
});

test('waits for the pre-save and passes its new revision, not the opened revision', async () => {
  const current = { relativePath: 'Notes/A.md', revision: 'opened' };
  const { promise, resolve } = Promise.withResolvers();
  let sent;
  let dirty = true;
  const activity = moveNoteSafely({
    current, folder: '', isCurrent: () => true, isDirty: () => dirty, save: () => promise,
    move: (request) => { sent = request; return { note: { relativePath: 'A.md' } }; },
  });
  assert.equal(sent, undefined);
  current.revision = 'saved';
  dirty = false;
  resolve(true);
  assert.deepEqual(await activity, { moved: { note: { relativePath: 'A.md' } } });
  assert.deepEqual(sent, { relativePath: 'Notes/A.md', folder: '', expectedRevision: 'saved' });
});

test('link update: counts distinct other sources and only sends updateLinks when chosen', async () => {
  const links = [{ source: 'B.md' }, { source: 'B.md' }, { source: 'A.md' }, { source: 'C/D.md' }];
  assert.equal(countLinkSources(links, 'A.md'), 2);
  assert.equal(countLinkSources(null, 'A.md'), 0);
  const sent = [];
  for (const updateLinks of [true, false]) {
    await moveNoteSafely({
      current: { relativePath: 'A.md', revision: 'r' }, folder: '', name: 'B.md', updateLinks,
      isCurrent: () => true, isDirty: () => false, save: async () => true,
      move: (request) => { sent.push(request); return {}; },
    });
  }
  assert.equal(sent[0].updateLinks, true);
  assert.equal('updateLinks' in sent[1], false);
});

test('does not send a move after save failure, a late dirty edit, or a stale navigation', async () => {
  const common = {
    current: { relativePath: 'A.md', revision: 'old' }, folder: 'Empty',
    isCurrent: () => true, isDirty: () => false, save: () => true,
    move: () => assert.fail('move must not run'),
  };
  for (const extra of [{ save: () => false }, { save: () => Promise.reject(new Error('save error')) }, { isDirty: () => true }]) {
    assert.deepEqual(await moveNoteSafely({ ...common, ...extra }), { message: 'moveSaveRequired' });
  }
  let live = true;
  assert.deepEqual(await moveNoteSafely({
    ...common, isCurrent: () => live, save: async () => { live = false; return true; },
  }), { message: 'moveConflict' });
  assert.deepEqual(await moveNoteSafely({
    ...common, move: () => Promise.reject(new Error('MOVE_EXISTS: occupied')),
  }), { message: 'moveExists' });
  assert.deepEqual(await moveNoteSafely({
    ...common, move: () => Promise.reject(new Error('MOVE_PARTIAL: source not trashed')),
  }), { message: 'movePartial' });
});

test('modal keyboard navigation, cancellation while loading, and focus restoration', async () => {
  const doc = { defaultView: new EventTarget(), querySelector: () => dialog.open ? dialog : null };
  const element = () => Object.assign(new EventTarget(), {
    ownerDocument: doc, children: [],
    attrs: new Map(),
    setAttribute(name, value) { this.attrs.set(name, value); },
    removeAttribute(name) { this.attrs.delete(name); },
    replaceChildren(...children) { this.children = children; },
    append(child) { this.children.push(child); },
    focus() { doc.activeElement = this; },
    scrollIntoView() {},
  });
  const dialog = Object.assign(element(), {
    open: false, showModal() { this.open = true; }, close() { this.open = false; },
  });
  doc.body = element();
  doc.createElement = element;
  const trigger = element();
  const [input, list, status, source, closeButton, submitButton] = Array.from({ length: 6 }, element);
  const emitKey = (target, key, props) => target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...props }));
  const cancel = () => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  const firstListing = Promise.withResolvers();
  const pendingMove = Promise.withResolvers();
  let calls = 0;
  let unlocked = 0;
  const selections = [];
  const picker = initMovePicker({
    dialog, input, list, status, source, closeButton, submitButton,
    begin: () => ({ current: { relativePath: 'Notes/A.md' }, sourceFolder: 'Notes' }),
    end: () => { unlocked++; },
    getFolders: () => ++calls === 1 ? firstListing.promise : Promise.resolve(['', 'Notes', 'Vide']),
    onMove: async (_, path) => { selections.push(path); return pendingMove.promise; },
    focusNote: () => assert.fail('trigger was still available'),
    notify: () => assert.equal(dialog.open, false),
  });
  trigger.focus();
  emitKey(doc.defaultView, 'M', { ctrlKey: true, shiftKey: true });
  assert.equal(doc.activeElement, input);
  assert.equal(status.textContent, MESSAGES.moveLoading[0]);
  cancel();
  assert.equal(doc.activeElement, trigger);
  await picker.open();
  firstListing.resolve(['obsolete']);
  await Promise.resolve();
  assert.deepEqual(list.children.map((option) => option.textContent), [MESSAGES.moveRoot[0], 'Vide']);
  emitKey(input, 'ArrowUp');
  assert.equal(input.attrs.get('aria-activedescendant'), list.children[1].id);
  assert.equal(list.children[1].attrs.get('aria-selected'), 'true');
  emitKey(input, 'Enter');
  emitKey(input, 'Enter');
  cancel();
  assert.deepEqual(selections, ['Vide']);
  assert.equal(dialog.open, true);
  pendingMove.resolve({ notice: 'moveDone' });
  await new Promise(setImmediate);
  assert.equal(unlocked, 2);
  assert.equal(doc.activeElement, trigger);
  assert.equal(input.attrs.get('aria-expanded'), 'false');
});

test('rename input keeps .md implicit and rejects names the core would refuse', async () => {
  assert.deepEqual(normalizeRenameInput('  Nouveau  ', 'A.md'), { name: 'Nouveau.md' });
  assert.deepEqual(normalizeRenameInput('B.md', 'A.md'), { name: 'B.md' });
  assert.deepEqual(normalizeRenameInput('A', 'A.md'), { unchanged: true });
  assert.deepEqual(normalizeRenameInput('a', 'A.md'), { name: 'a.md' });
  for (const bad of ['', '  ', 'x/y', 'x\\y', '.cache', 'CON', 'com1.md', 'a:b', 'x.tmp', 'a'.repeat(253)]) {
    assert.deepEqual(normalizeRenameInput(bad, 'A.md'), { error: 'renameInvalid' }, bad);
  }
  assert.equal(moveErrorKey(new Error('MOVE_NAME: bad')), 'renameInvalid');
  assert.equal(moveErrorKey('MOVE_SAME_NAME: same'), 'renameSameName');
  let sent;
  await moveNoteSafely({
    current: { relativePath: 'Notes/A.md', revision: 'r1' }, folder: 'Notes', name: 'B.md',
    isCurrent: () => true, isDirty: () => false, save: async () => true,
    move: (request) => { sent = request; return {}; },
  });
  assert.deepEqual(sent, { relativePath: 'Notes/A.md', folder: 'Notes', expectedRevision: 'r1', name: 'B.md' });
});