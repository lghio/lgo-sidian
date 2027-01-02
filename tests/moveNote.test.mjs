import test from 'node:test';
import assert from 'node:assert/strict';
import { filterFolders, initFolderCombobox, initMovePicker, isMoveShortcut, moveErrorKey, moveNoteSafely, normalizeRenameInput, planFolderCreation } from '../src/js/moveNote.js';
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

test('move request never asks the backend to rewrite links inline', async () => {
  const sent = [];
  await moveNoteSafely({
    current: { relativePath: 'A.md', revision: 'r' }, folder: '', name: 'B.md',
    isCurrent: () => true, isDirty: () => false, save: async () => true,
    move: (request) => { sent.push(request); return {}; },
  });
  assert.deepEqual(sent, [{ relativePath: 'A.md', folder: '', expectedRevision: 'r', name: 'B.md' }]);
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

function pickerFixture(overrides = {}) {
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
  const [input, list, status, source, closeButton, submitButton, title, createButton] = Array.from({ length: 8 }, element);
  const emitKey = (target, key, props) => target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...props }));
  const cancel = () => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  const click = (node) => node.dispatchEvent(new Event('click'));
  const type = (value) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const picker = initMovePicker({
    dialog, input, list, status, source, closeButton, submitButton, title, createButton,
    begin: (copyPath, imagePath) => {
      const path = copyPath ?? imagePath ?? 'Notes/A.md';
      return {
        copy: copyPath != null, image: imagePath != null, path,
        sourceFolder: path.slice(0, Math.max(0, path.lastIndexOf('/'))), rootPath: 'test-root',
      };
    },
    end: () => {},
    getFolders: async () => ['', 'Notes', 'Notes/Été', 'Vide'],
    onCopy: () => assert.fail('unexpected copy'),
    openCopy: () => assert.fail('unexpected open'),
    onMove: () => assert.fail('unexpected move'),
    focusNote: () => assert.fail('trigger was still available'),
    notify: () => assert.equal(dialog.open, false),
    ...overrides,
  });
  trigger.focus();
  return { picker, doc, trigger, dialog, input, list, status, source, title, submitButton, createButton, emitKey, cancel, click, type };
}

test('modal keyboard navigation, cancellation while loading, and focus restoration', async () => {
  const firstListing = Promise.withResolvers();
  const pendingMove = Promise.withResolvers();
  let calls = 0;
  let unlocked = 0;
  const selections = [];
  const { picker, dialog, doc, trigger, input, list, status, emitKey, cancel } = pickerFixture({
    end: () => { unlocked++; },
    getFolders: () => ++calls === 1 ? firstListing.promise : Promise.resolve(['', 'Notes', 'Vide']),
    onMove: async (_, path) => { selections.push(path); return pendingMove.promise; },
  });
  emitKey(doc.defaultView, 'M', { ctrlKey: true, shiftKey: true });
  assert.equal(doc.activeElement, input);
  assert.equal(status.textContent, MESSAGES.moveLoading[0]);
  cancel();
  assert.equal(doc.activeElement, trigger);
  await picker.open();
  firstListing.resolve(['obsolete']);
  await Promise.resolve();
  assert.deepEqual(list.children.map((option) => option.textContent), [MESSAGES.moveRootPath[0], 'Vide']);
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

test('image move reuses the physical-folder picker and submits only after a destination is selected', async () => {
  const moves = [];
  const { picker, title, list, submitButton, click, dialog } = pickerFixture({
    getFolders: async () => ['', 'Images', 'Dest'],
    onMove: (context, folder) => {
      moves.push([context.image, context.path, folder]);
      return { notice: 'moveDone' };
    },
  });
  await picker.open(undefined, 'Images/pic.png');
  assert.equal(title.textContent, MESSAGES.moveImageTitle[0]);
  assert.deepEqual(list.children.map((option) => option.textContent), [MESSAGES.moveRootPath[0], 'Dest']);
  assert.deepEqual(moves, []);
  click(list.children[1]);
  click(submitButton);
  await new Promise(setImmediate);
  assert.deepEqual(moves, [[true, 'Images/pic.png', 'Dest']]);
  assert.equal(dialog.open, false);
});

test('copy defaults to the source folder including root; cancel never commits and a click only selects', async () => {
  const copies = [];
  const { picker, dialog, input, list, title, submitButton, cancel, type, click, status } = pickerFixture({
    onCopy: (context, folder) => {
      copies.push([context.path, folder]);
      return { copiedPath: 'Notes/Été/A 1.md' };
    },
    openCopy: (_, path) => {
      assert.equal(dialog.open, false);
      copies.push(path);
    },
  });
  await picker.open('A.md');
  assert.equal(list.children[0].textContent, MESSAGES.moveRootPath[0]);
  assert.equal(list.children[0].attrs.get('aria-selected'), 'true');
  cancel();
  assert.deepEqual(copies, []);
  await picker.open('Notes/A.md');
  assert.equal(title.textContent, MESSAGES.copyFile[0]);
  assert.equal(list.children.find((option) => option.textContent === 'Notes').attrs.get('aria-selected'), 'true');
  type('aucun dossier');
  assert.equal(status.textContent, MESSAGES.copyFolderEmpty[0]);
  assert.equal(submitButton.disabled, true);
  type('NOTES\\ETE');
  assert.deepEqual(list.children.map((option) => option.textContent), ['Notes/Été']);
  type('notes');
  click(list.children[1]);
  assert.equal(input.attrs.get('aria-activedescendant'), list.children[1].id);
  assert.deepEqual(copies, []);
  click(submitButton);
  await new Promise(setImmediate);
  assert.deepEqual(copies, [['Notes/A.md', 'Notes/Été'], 'Notes/Été/A 1.md']);
});

test('plans only missing segments and rejects invalid paths before any request', () => {
  const folders = ['', 'Notes', 'Notes/Été'];
  assert.deepEqual(planFolderCreation(folders, 'Notes/Été/Projet/Lot'), { parent: 'Notes/Été', names: ['Projet', 'Lot'] });
  assert.deepEqual(planFolderCreation(folders, 'Vide'), { parent: '', names: ['Vide'] });
  for (const bad of ['', '/', 'Notes', '/Absolu', 'X//Y', 'X/..', 'X/Y/', 'X/ début', 'X/fin ', 'X/CON.txt',
    'X/Y?.md', 'X/z.tmp.md', 'X/node_modules', 'X/\u0081', `X/${'é'.repeat(128)}`]) {
    assert.equal(planFolderCreation(folders, bad), null, bad);
  }
});

test('Shift+Enter creates missing segments with expectedRoot, locks concurrent actions and requires confirmation', async () => {
  const first = Promise.withResolvers();
  const requests = [];
  const added = [];
  const moves = [];
  const { picker, dialog, input, list, status, createButton, submitButton, emitKey, cancel, type, click } = pickerFixture({
    createFolder: (...args) => {
      requests.push(args);
      return requests.length === 1 ? first.promise : `${args[0]}/${args[1]}`;
    },
    onFolderCreated: (path) => added.push(path),
    onMove: (_, path) => { moves.push(path); return { notice: 'moveDone' }; },
  });
  await picker.open();
  type('Notes/Été/Projet/Lot');
  assert.equal(createButton.disabled, false);
  emitKey(input, 'Enter', { shiftKey: true });
  assert.equal(status.textContent, MESSAGES.moveCreatingFolder[0]);
  assert.equal(createButton.disabled, true);
  assert.equal(submitButton.disabled, true);
  click(createButton);
  click(submitButton);
  emitKey(input, 'Enter', { shiftKey: true });
  cancel();
  await picker.open('Other.md');
  assert.equal(dialog.open, true);
  assert.deepEqual(requests, [['Notes/Été', 'Projet', 'test-root']]);
  first.resolve('Notes/Été/Projet');
  await new Promise(setImmediate);
  assert.deepEqual(requests[1], ['Notes/Été/Projet', 'Lot', 'test-root']);
  assert.deepEqual(added, ['Notes/Été/Projet', 'Notes/Été/Projet/Lot']);
  assert.equal(status.textContent, MESSAGES.moveFolderCreated[0]);
  assert.equal(list.children[0].textContent, 'Notes/Été/Projet/Lot');
  assert.equal(list.children[0].attrs.get('aria-selected'), 'true');
  assert.deepEqual(moves, []);
  emitKey(input, 'Enter');
  await new Promise(setImmediate);
  assert.deepEqual(moves, ['Notes/Été/Projet/Lot']);
});

test('folder creation errors stay in the dialog without a copy; stale vault replies stop the chain', async () => {
  for (const stale of [false, true]) {
    const first = Promise.withResolvers();
    const calls = [];
    const added = [];
    let current = true;
    const { picker, dialog, status, createButton, submitButton, click, type } = pickerFixture({
      createFolder: (...args) => {
        calls.push(args);
        if (calls.length === 1) return first.promise;
        throw Object.assign(new Error('occupied'), { code: 'folder_exists' });
      },
      onFolderCreated: (path) => added.push(path),
      isCurrent: () => current,
    });
    await picker.open('A.md');
    type('Top/Sub');
    click(createButton);
    current = !stale;
    first.resolve('Top');
    await new Promise(setImmediate);
    assert.equal(dialog.open, true);
    assert.equal(submitButton.disabled, true);
    assert.equal(status.textContent, MESSAGES[stale ? 'moveConflict' : 'newFolderExists'][0]);
    assert.equal(calls.length, stale ? 1 : 2);
    assert.deepEqual(added, stale ? [] : ['Top']);
  }
});

test('new-note folder chooser: preselects, filters, creates a typed path, then keeps it selected', async () => {
  const doc = { createElement: () => null };
  const element = () => Object.assign(new EventTarget(), {
    ownerDocument: doc, children: [], attrs: new Map(), value: '',
    setAttribute(name, value) { this.attrs.set(name, value); },
    removeAttribute(name) { this.attrs.delete(name); },
    replaceChildren(...children) { this.children = children; },
    append(child) { this.children.push(child); },
    focus() {}, scrollIntoView() {},
  });
  doc.createElement = element;
  const [input, list, status, createButton] = Array.from({ length: 4 }, element);
  const requests = [];
  let current = true;
  const combo = initFolderCombobox({
    input, list, status, createButton, isCurrent: () => current,
    createFolder: async (parent, name, root) => {
      requests.push([parent, name, root]);
      return parent ? `${parent}/${name}` : name;
    },
  });
  const type = (value) => { input.value = value; input.dispatchEvent(new Event('input')); };
  const key = (k, props) => input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: k, ...props }));
  const listing = Promise.withResolvers();
  const loading = combo.load({ rootPath: 'root' }, () => listing.promise, 'Notes/Été');
  assert.equal(combo.selected(), null);
  assert.equal(status.textContent, MESSAGES.moveLoading[0]);
  listing.resolve(['', 'Notes', 'Notes/Été']);
  await loading;
  assert.equal(combo.selected(), 'Notes/Été');
  type('ETE');
  assert.deepEqual(list.children.map((o) => o.textContent), ['Notes/Été']);
  type('Projet/Lot');
  assert.equal(combo.selected(), null);
  assert.equal(status.textContent, MESSAGES.newNoteFolderEmpty[0]);
  assert.equal(createButton.disabled, false);
  key('Enter', { shiftKey: true });
  await new Promise(setImmediate);
  assert.deepEqual(requests, [['', 'Projet', 'root'], ['Projet', 'Lot', 'root']]);
  assert.equal(combo.selected(), 'Projet/Lot');
  assert.equal(status.textContent, MESSAGES.newNoteFolderCreated[0]);
  type('');
  key('ArrowUp');
  assert.equal(combo.selected(), 'Projet/Lot');
  current = false;
  assert.equal(combo.selected(), null);
  type('Autre');
  assert.equal(createButton.disabled, true);
  combo.reset();
  assert.equal(combo.selected(), null);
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