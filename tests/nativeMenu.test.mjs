import test from 'node:test';
import assert from 'node:assert/strict';
import { createMenuStateSync, quitSafely } from '../src/js/nativeMenu.js';

test('native menu synchronization serializes writes and skips redundant intermediate states', async () => {
  const calls = [];
  let finishFirst;
  const sync = createMenuStateSync((language, mode) => {
    calls.push([language, mode]);
    if (calls.length === 1) return new Promise((resolve) => { finishFirst = resolve; });
  });
  const work = sync('fr', 'live');
  void sync('en', 'live');
  void sync('en', 'view');
  assert.deepEqual(calls, [['fr', 'live']]);
  finishFirst();
  await work;
  assert.deepEqual(calls, [['fr', 'live'], ['en', 'view']]);
});

test('quit remains locked through save and quit IPC, and dirty/failed saves block quit', async () => {
  for (const [saved, stillDirty, expected] of [
    [true, false, 'quit'],
    [true, true, 'save-error'],
    [false, false, 'save-error'],
  ]) {
    let locked = false;
    let dirty = true;
    const calls = [];
    await quitSafely({
      isBusy: () => locked,
      setLocked: (value) => { locked = value; calls.push(value); },
      isDirty: () => dirty,
      saveCurrent: async () => {
        assert.equal(locked, true);
        dirty = stillDirty;
        calls.push('save');
        return saved;
      },
      quit: async () => {
        await Promise.resolve();
        assert.equal(locked, true);
        assert.equal(dirty, false);
        calls.push('quit');
      },
      onSaveError: () => calls.push('save-error'),
      onQuitError: () => assert.fail('unexpected quit error'),
    });
    assert.deepEqual(calls, [true, 'save', expected, false]);
  }
});
