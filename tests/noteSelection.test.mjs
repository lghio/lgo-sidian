import test from 'node:test';
import assert from 'node:assert/strict';
import { navigateToNoteLine, selectFileSafely } from '../src/js/noteSelection.js';

test('note selection stops before read when saving fails or dirty remains true', async (t) => {
  for (const scenario of [
    { name: 'save returns false', saved: false, dirtyAfterSave: true },
    { name: 'save throws', throws: true, dirtyAfterSave: true },
    { name: 'modifications remain dirty', saved: true, dirtyAfterSave: true },
  ]) {
    await t.test(scenario.name, async () => {
      let dirty = true;
      let reads = 0;
      let selections = 0;
      let saveErrors = 0;
      const result = await selectFileSafely({
        relativePath: 'next.md',
        isSelectionCurrent: () => true,
        isDirty: () => dirty,
        saveCurrent: async () => {
          if (scenario.throws) throw new Error('disk full');
          dirty = scenario.dirtyAfterSave;
          return scenario.saved;
        },
        readFile: async () => { reads += 1; return { relativePath: 'next.md' }; },
        onSelected: () => { selections += 1; },
        onSaveError: () => { saveErrors += 1; },
        onReadError: () => assert.fail('read error callback must not run'),
      });
      assert.equal(result, 'save-failed');
      assert.equal(reads, 0);
      assert.equal(selections, 0);
      assert.equal(saveErrors, 1);
    });
  }
});

test('note selection saves then reads then applies the note', async () => {
  const order = [];
  let dirty = true;
  const result = await selectFileSafely({
    relativePath: 'next.md',
    isSelectionCurrent: () => true,
    isDirty: () => dirty,
    saveCurrent: async () => { order.push('save'); dirty = false; return true; },
    readFile: async (path) => { order.push(`read:${path}`); return { relativePath: path, content: '# Next' }; },
    onSelected: (note) => { order.push(`selected:${note.content}`); },
    onSaveError: () => assert.fail('save error callback must not run'),
    onReadError: () => assert.fail('read error callback must not run'),
  });
  assert.equal(result, 'selected');
  assert.deepEqual(order, ['save', 'read:next.md', 'selected:# Next']);
});

test('stale selection token after save prevents the next note read', async () => {
  let current = true;
  let dirty = true;
  let reads = 0;
  const result = await selectFileSafely({
    relativePath: 'next.md',
    isSelectionCurrent: () => current,
    isDirty: () => dirty,
    saveCurrent: async () => { current = false; dirty = false; return true; },
    readFile: async () => { reads += 1; },
    onSelected: () => assert.fail('stale note must not be selected'),
    onSaveError: () => assert.fail('stale selection must not show a save error'),
    onReadError: () => assert.fail('stale selection must not show a read error'),
  });
  assert.equal(result, 'stale');
  assert.equal(reads, 0);
});

test('stale selection token after read prevents applying the note', async () => {
  let current = true;
  let resolveRead;
  let markReadStarted;
  const readStarted = new Promise((resolve) => { markReadStarted = resolve; });
  let selections = 0;
  const pending = selectFileSafely({
    relativePath: 'next.md',
    isSelectionCurrent: () => current,
    isDirty: () => false,
    saveCurrent: async () => assert.fail('clean note must not be saved'),
    readFile: () => {
      markReadStarted();
      return new Promise((resolve) => { resolveRead = resolve; });
    },
    onSelected: () => { selections += 1; },
    onSaveError: () => assert.fail('save error callback must not run'),
    onReadError: () => assert.fail('read error callback must not run'),
  });
  await readStarted;
  current = false;
  resolveRead({ relativePath: 'next.md' });
  assert.equal(await pending, 'stale');
  assert.equal(selections, 0);
});

test('read failure is reported without rejecting or selecting another note', async () => {
  let selections = 0;
  let reported = null;
  const result = await selectFileSafely({
    relativePath: 'missing.md',
    isSelectionCurrent: () => true,
    isDirty: () => false,
    saveCurrent: async () => true,
    readFile: async () => { throw new Error('not found'); },
    onSelected: () => { selections += 1; },
    onSaveError: () => assert.fail('save error callback must not run'),
    onReadError: (error) => { reported = error; },
  });
  assert.equal(result, 'read-failed');
  assert.equal(selections, 0);
  assert.equal(reported.message, 'not found');
});

test('edits made during read are saved again or block selection', async (t) => {
  await t.test('a failed second save preserves the current note', async () => {
    let dirty = false;
    let saves = 0;
    let selections = 0;
    let saveErrors = 0;
    const result = await selectFileSafely({
      relativePath: 'next.md',
      isSelectionCurrent: () => true,
      isDirty: () => dirty,
      saveCurrent: async () => { saves += 1; return false; },
      readFile: async () => {
        dirty = true; // Nouvelle frappe pendant l'attente réseau.
        return { relativePath: 'next.md', content: '# Next' };
      },
      onSelected: () => { selections += 1; },
      onSaveError: () => { saveErrors += 1; },
      onReadError: () => assert.fail('read error callback must not run'),
    });
    assert.equal(result, 'save-failed');
    assert.equal(saves, 1);
    assert.equal(selections, 0);
    assert.equal(saveErrors, 1);
    assert.equal(dirty, true);
  });

  await t.test('a successful second save happens before selection', async () => {
    let dirty = false;
    const order = [];
    const result = await selectFileSafely({
      relativePath: 'next.md',
      isSelectionCurrent: () => true,
      isDirty: () => dirty,
      saveCurrent: async () => { order.push('save'); dirty = false; return true; },
      readFile: async () => {
        order.push('read');
        dirty = true;
        return { relativePath: 'next.md', content: '# Next' };
      },
      onSelected: () => order.push('selected'),
      onSaveError: () => assert.fail('save error callback must not run'),
      onReadError: () => assert.fail('read error callback must not run'),
    });
    assert.equal(result, 'selected');
    assert.deepEqual(order, ['read', 'save', 'selected']);
  });
});

test('opening an inline attachment saves the note before replacing it and honors a newer selection', async () => {
  for (const [saved, current, expected] of [
    [true, true, 'selected'],
    [false, true, 'save-failed'],
    [true, false, 'stale'],
  ]) {
    let dirty = true;
    const calls = [];
    const result = await selectFileSafely({
      relativePath: 'next.pdf',
      isSelectionCurrent: () => current,
      isDirty: () => dirty,
      saveCurrent: async () => { calls.push('save'); dirty = !saved; return saved; },
      onSelected: () => calls.push('preview'),
      onSaveError: () => calls.push('save-error'),
    });
    assert.equal(result, expected);
    assert.deepEqual(calls, ['save', ...(saved && current ? ['preview'] : !saved ? ['save-error'] : [])]);
  }
});

test('line navigation requires a successful selection AND the same path, token and epoch', async () => {
  const path = 'nested/Source.md';
  for (const [status, changes, expected] of [
    ['selected', {}, [4]],
    ['save-failed', {}, []],
    ['read-failed', {}, []],
    ['selected', { token: 2 }, []],
    ['selected', { epoch: 2 }, []],
    ['selected', { path: 'Wrong.md' }, []],
    ['selected', { dirty: true }, []],
  ]) {
    let selection = { token: 1, epoch: 1, path, dirty: false };
    const jumps = [];
    await navigateToNoteLine({
      path, line: 5,
      selectNote: async () => {
        await Promise.resolve();
        selection = { ...selection, ...changes };
        return status;
      },
      getSelection: () => selection,
      moveToLine: (line) => jumps.push(line),
      onError: (error) => assert.fail(String(error)),
    });
    assert.deepEqual(jumps, expected);
  }
});
