import test from 'node:test';
import assert from 'node:assert/strict';
import { batchVaultEvents, reconcileWatchedNote } from '../src/js/vaultWatcher.js';

test('watch batches coalesce paths, reject other roots and serialize resync', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const calls = [];
  let finish;
  const receive = batchVaultEvents({
    rootPath: 'A', signal: controller.signal, delay: 20,
    reconcile: async (batch) => {
      calls.push(batch);
      await new Promise((resolve) => { finish = resolve; });
    },
  });
  receive({ events: [
    { kind: 'create', path: 'n\\one.md', rootPath: 'A' },
    { kind: 'update', path: 'n/one.md', rootPath: 'A' },
    { kind: 'delete', path: 'other.md', rootPath: 'B' },
    { kind: 'unknown', path: 'ignored.md', rootPath: 'A' },
  ] });
  t.mock.timers.tick(20);
  assert.deepEqual(calls, [{ paths: new Set(['n/one.md']), resync: false }]);
  receive({ resync: true, events: [{ kind: 'delete', path: 'two.md', rootPath: 'A' }] });
  t.mock.timers.tick(20);
  assert.equal(calls.length, 1);
  finish();
  await new Promise(setImmediate);
  t.mock.timers.tick(20);
  assert.deepEqual(calls[1], { paths: new Set(['two.md']), resync: true });
  controller.abort();
  finish();
  receive({ resync: true });
  t.mock.timers.tick(100);
  assert.equal(calls.length, 2);
});

test('reconciliation retries a failed batch as resync with a delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const controller = new AbortController();
  const calls = [];
  const receive = batchVaultEvents({
    rootPath: 'root', signal: controller.signal,
    reconcile: async (batch) => { calls.push(batch); if (calls.length === 1) throw new Error('offline'); },
  });
  receive({ events: [{ kind: 'update', path: 'changed.md', rootPath: 'root' }] });
  t.mock.timers.tick(150);
  await Promise.resolve();
  assert.equal(warn.mock.callCount(), 1);
  t.mock.timers.tick(999);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(calls[1], { paths: new Set(), resync: true });
  controller.abort();
});

test('watch does not reload unchanged notes or notes that become dirty/stale during read', async () => {
  const note = { relativePath: 'A.md', content: 'original', modifiedAt: 'before' };
  let dirty = false;
  let current = true;
  let disk = { ...note };
  let finish;
  const reloaded = [];
  const options = {
    note, present: true, affected: true, isCurrent: () => current, canReload: () => !dirty,
    readNote: () => new Promise((resolve) => { finish = () => resolve(disk); }),
    onReload: (value) => reloaded.push(value),
    onMissing: () => assert.fail('not missing'),
  };
  let read = reconcileWatchedNote(options);
  finish();
  await read;
  disk = { ...disk, content: 'new' }; // An mtime collision must not hide an actual change.
  read = reconcileWatchedNote(options);
  dirty = true;
  finish();
  await read;
  dirty = false;
  read = reconcileWatchedNote(options);
  current = false;
  finish();
  await read;
  assert.deepEqual(reloaded, []);
  assert.equal(note.modifiedAt, 'before');
  current = true;
  read = reconcileWatchedNote(options);
  finish();
  await read;
  assert.deepEqual(reloaded, [disk]);
});

test('a missing active file is reported even when the dirty editor cannot be read over', async () => {
  let missing = 0;
  await reconcileWatchedNote({
    note: { relativePath: 'Deleted.md' }, present: false, affected: true,
    isCurrent: () => true, canReload: () => false,
    readNote: () => assert.fail('do not read'),
    onReload: () => assert.fail('do not replace'),
    onMissing: () => missing++,
  });
  assert.equal(missing, 1);
});
