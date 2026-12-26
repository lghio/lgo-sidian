import test from 'node:test';
import assert from 'node:assert/strict';
import { changeVaultSafely } from '../src/js/vaultTransition.js';

function createHarness(overrides = {}) {
  const state = {
    transitioning: false,
    dirty: true,
    saves: 0,
    opens: 0,
    opened: 0,
    saveErrors: 0,
    openErrors: 0,
    order: [],
  };
  const harness = {
    state,
    options: {
      isTransitioning: () => state.transitioning,
      setTransitioning: (value) => {
        state.transitioning = value;
        state.order.push(`lock:${value}`);
      },
      isDirty: () => state.dirty,
      saveCurrent: async () => {
        state.saves += 1;
        state.order.push('save');
        state.dirty = false;
        return true;
      },
      openVault: async () => {
        state.opens += 1;
        state.order.push('open');
        assert.equal(state.transitioning, true, 'editor must remain locked during open');
        return { rootPath: '/fixture', notes: [] };
      },
      onOpened: () => { state.opened += 1; state.order.push('opened'); },
      onSaveError: () => { state.saveErrors += 1; },
      onOpenError: () => { state.openErrors += 1; },
      ...overrides,
    },
  };
  return harness;
}

test('vault change saves and keeps the transition locked until the vault is applied', async () => {
  const { state, options } = createHarness();
  const result = await changeVaultSafely(options);
  assert.equal(result, 'opened');
  assert.equal(state.saves, 1);
  assert.equal(state.opens, 1);
  assert.equal(state.opened, 1);
  assert.equal(state.transitioning, false);
  assert.deepEqual(state.order, ['lock:true', 'save', 'open', 'opened', 'lock:false']);
});

test('a failed save blocks vault opening and unlocks the editor', async () => {
  const { state, options } = createHarness({
    saveCurrent: async () => false,
  });
  const result = await changeVaultSafely(options);
  assert.equal(result, 'save-failed');
  assert.equal(state.opens, 0);
  assert.equal(state.opened, 0);
  assert.equal(state.saveErrors, 1);
  assert.equal(state.transitioning, false);
});

test('a programmatic dirty change during open prevents applying the vault', async () => {
  const { state, options } = createHarness({
    openVault: async () => {
      state.opens += 1;
      state.dirty = true;
      return { rootPath: '/fixture', notes: [] };
    },
  });
  const result = await changeVaultSafely(options);
  assert.equal(result, 'save-failed');
  assert.equal(state.opened, 0);
  assert.equal(state.saveErrors, 1);
  assert.equal(state.transitioning, false);
});

test('open errors are reported and always unlock the editor', async () => {
  const { state, options } = createHarness({
    openVault: async () => { throw new Error(' unavailable '); },
  });
  const result = await changeVaultSafely(options);
  assert.equal(result, 'open-failed');
  assert.equal(state.opened, 0);
  assert.equal(state.openErrors, 1);
  assert.equal(state.transitioning, false);
});

test('a concurrent vault transition is ignored without saving or opening', async () => {
  const { state, options } = createHarness();
  state.transitioning = true;
  const result = await changeVaultSafely(options);
  assert.equal(result, 'busy');
  assert.equal(state.saves, 0);
  assert.equal(state.opens, 0);
  assert.equal(state.transitioning, true);
});

test('a dirty transition after open restores the previous backend root', async () => {
  const state = {
    root: 'old-vault',
    dirty: false,
    transitioning: false,
    opened: 0,
    saveErrors: 0,
  };
  const result = await changeVaultSafely({
    isTransitioning: () => state.transitioning,
    setTransitioning: (value) => { state.transitioning = value; },
    isDirty: () => state.dirty,
    saveCurrent: async () => true,
    openVault: async () => {
      state.root = 'new-vault';
      state.dirty = true; // Modification programmatique pendant l'ouverture.
      return { rootPath: 'new-vault', notes: [] };
    },
    rollback: async () => {
      state.root = 'old-vault';
      state.dirty = false;
    },
    onOpened: () => { state.opened += 1; },
    onSaveError: () => { state.saveErrors += 1; },
    onOpenError: (error) => assert.fail(error),
  });

  assert.equal(result, 'save-failed');
  assert.equal(state.root, 'old-vault');
  assert.equal(state.opened, 0);
  assert.equal(state.saveErrors, 1);
  assert.equal(state.transitioning, false);
});
