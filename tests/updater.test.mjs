import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUpdaterController,
  ensureNoteSaved,
  formatUpdateVersion,
  getUpdateDialogModel,
  interpolate,
  normalizeUpdate,
  UPDATE_CHECK_TIMEOUT_MS,
} from '../src/js/updater.js';
import { MESSAGES } from '../src/js/messages.js';

function createFakeUpdaterDom() {
  const ids = [
    'checkUpdatesBtn', 'updateStatus', 'updateDialog', 'updateTitle', 'updateNotes',
    'updateDirtyWarning', 'updateError', 'updateLaterBtn', 'updateInstallBtn',
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, {
    hidden: false,
    disabled: false,
    open: false,
    textContent: '',
    dataset: {},
    listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
    showModal() { this.open = true; },
    close() {
      this.open = false;
      this.listeners.close?.();
    },
  }]));
  return {
    elements,
    documentRef: { getElementById: (id) => elements[id] || null },
  };
}

function createTestController({ dom, isDirty, saveCurrent, loadUpdater, loadProcess, isWindows, consoleRef = null }) {
  const controller = createUpdaterController({
    isTauri: true,
    isDirty,
    saveCurrent,
    t: (key) => key,
    documentRef: dom.documentRef,
    consoleRef,
    loadUpdater,
    loadProcess,
    isWindows,
  });
  assert.equal(controller.init(), true);
  return controller;
}

test('update versions and release notes are normalized without network', () => {
  assert.equal(formatUpdateVersion('1.2.3'), 'v1.2.3');
  assert.equal(formatUpdateVersion(' v1.2.3 '), 'v1.2.3');
  assert.equal(formatUpdateVersion(''), '');
  assert.equal(formatUpdateVersion(null), '');
  assert.equal(normalizeUpdate(null), null);
  assert.equal(normalizeUpdate({}), null);

  const source = { version: '1.2.3', body: '  Correctifs\n\n- Un point  ', pub_date: '2026-12-26' };
  assert.deepEqual(normalizeUpdate(source), {
    version: 'v1.2.3',
    notes: 'Correctifs\n\n- Un point',
    date: '2026-12-26',
    source,
  });
  assert.equal(normalizeUpdate({ version: '2.0.0', notes: 'Notes' }).notes, 'Notes');
});

test('update dialog model interpolates FR/EN version, notes and dirty save choice', () => {
  const update = { version: '1.2.3', body: 'Ligne 1\nLigne 2' };
  const fr = (key) => MESSAGES[key][0];
  const en = (key) => MESSAGES[key][1];

  assert.deepEqual(getUpdateDialogModel(update, false, fr), {
    title: 'Mise à jour v1.2.3 disponible',
    notes: 'Ligne 1\nLigne 2',
    dirtyWarning: '',
    installLabel: 'Installer',
  });
  const dirtyEn = getUpdateDialogModel(update, true, en);
  assert.equal(dirtyEn.title, 'Update v1.2.3 available');
  assert.equal(dirtyEn.installLabel, 'Save and install');
  assert.match(dirtyEn.dirtyWarning, /unsaved changes/);
  assert.equal(getUpdateDialogModel({ version: '2.0.0' }, false, en).notes, 'No release notes provided.');
  assert.equal(getUpdateDialogModel(null, false, en), null);
  assert.equal(interpolate('{version} / {version}', { version: 'v1.0.0' }), 'v1.0.0 / v1.0.0');
});

test('ensureNoteSaved does not save an already clean note', async () => {
  let saves = 0;
  const result = await ensureNoteSaved({
    isDirty: () => false,
    saveCurrent: async () => { saves += 1; return true; },
  });
  assert.equal(result, true);
  assert.equal(saves, 0);
});

test('ensureNoteSaved requires a successful save and a clean final state', async (t) => {
  await t.test('successful save clears dirty', async () => {
    let dirty = true;
    let saves = 0;
    const result = await ensureNoteSaved({
      isDirty: () => dirty,
      saveCurrent: async () => { saves += 1; dirty = false; return true; },
    });
    assert.equal(result, true);
    assert.equal(saves, 1);
  });

  await t.test('save returning false blocks installation', async () => {
    const result = await ensureNoteSaved({ isDirty: () => true, saveCurrent: async () => false });
    assert.equal(result, false);
  });

  await t.test('save exception blocks installation', async () => {
    const result = await ensureNoteSaved({
      isDirty: () => true,
      saveCurrent: async () => { throw new Error('disk full'); },
    });
    assert.equal(result, false);
  });

  await t.test('dirty remaining true after save blocks installation', async () => {
    const result = await ensureNoteSaved({ isDirty: () => true, saveCurrent: async () => true });
    assert.equal(result, false);
  });
});

test('updater controller is inert outside Tauri and performs no import or save', async () => {
  let saves = 0;
  const controller = createUpdaterController({
    isTauri: false,
    isDirty: () => true,
    saveCurrent: async () => { saves += 1; return true; },
    t: (key) => key,
    documentRef: null,
    consoleRef: null,
  });
  assert.equal(controller.init(), false);
  assert.equal(await controller.checkForUpdates(), null);
  assert.equal(await controller.installUpdate(), false);
  assert.equal(saves, 0);
});

test('controller blocks download and relaunch when the dirty-note save fails', async () => {
  const dom = createFakeUpdaterDom();
  let dirty = true;
  let saves = 0;
  let downloads = 0;
  let relaunches = 0;
  const available = {
    version: '1.1.0',
    body: 'Notes',
    downloadAndInstall: async () => { downloads += 1; },
  };
  const controller = createTestController({
    dom,
    isDirty: () => dirty,
    saveCurrent: async () => { saves += 1; return false; },
    loadUpdater: async () => ({ check: async () => available }),
    loadProcess: async () => ({ relaunch: async () => { relaunches += 1; } }),
  });

  await controller.checkForUpdates();
  assert.equal(dom.elements.updateDialog.open, true);
  assert.equal(dom.elements.updateInstallBtn.textContent, 'updateSaveAndInstall');
  assert.equal(await controller.installUpdate(), false);
  assert.equal(saves, 1);
  assert.equal(downloads, 0);
  assert.equal(relaunches, 0);
  assert.equal(dom.elements.updateError.textContent, 'updateSaveRequired');
  assert.equal(dom.elements.updateError.hidden, false);
  assert.equal(dirty, true);
});

test('controller saves before download and relaunches on platforms that remain running', async () => {
  const dom = createFakeUpdaterDom();
  const order = [];
  let dirty = true;
  const available = {
    version: '1.1.0',
    downloadAndInstall: async () => { order.push('download'); },
  };
  const controller = createTestController({
    dom,
    isDirty: () => dirty,
    saveCurrent: async () => { order.push('save'); dirty = false; return true; },
    loadUpdater: async () => ({ check: async () => available }),
    loadProcess: async () => ({ relaunch: async () => { order.push('relaunch'); } }),
  });

  await controller.checkForUpdates();
  assert.equal(await controller.installUpdate(), true);
  assert.deepEqual(order, ['save', 'download', 'relaunch']);
  assert.equal(dom.elements.updateInstallBtn.textContent, 'updateInstalled');
  assert.equal(dom.elements.updateInstallBtn.disabled, true);
});

test('Windows relies on the NSIS restart and does not call the JS relaunch', async () => {
  const dom = createFakeUpdaterDom();
  let downloads = 0;
  let processLoads = 0;
  const available = {
    version: '1.1.0',
    downloadAndInstall: async () => { downloads += 1; },
  };
  const controller = createTestController({
    dom,
    isDirty: () => false,
    saveCurrent: async () => true,
    isWindows: () => true,
    loadUpdater: async () => ({ check: async () => available }),
    loadProcess: async () => {
      processLoads += 1;
      return { relaunch: async () => assert.fail('Windows must not call JS relaunch') };
    },
  });

  await controller.checkForUpdates();
  assert.equal(await controller.installUpdate(), true);
  assert.equal(downloads, 1);
  assert.equal(processLoads, 0);
  assert.equal(dom.elements.updateInstallBtn.textContent, 'updateInstalled');
});

test('manual check exposes no-update and error states; startup errors stay non-blocking', async (t) => {
  await t.test('no update', async () => {
    const dom = createFakeUpdaterDom();
    const controller = createTestController({
      dom,
      isDirty: () => false,
      saveCurrent: async () => true,
      loadUpdater: async () => ({ check: async () => null }),
      loadProcess: async () => ({ relaunch: async () => {} }),
    });
    assert.equal(await controller.checkForUpdates(), null);
    assert.equal(dom.elements.updateStatus.textContent, 'updateNone');
    assert.equal(dom.elements.updateStatus.dataset.state, 'none');
    assert.equal(dom.elements.updateStatus.hidden, false);
    assert.equal(dom.elements.checkUpdatesBtn.disabled, false);
  });

  await t.test('manual error', async () => {
    const dom = createFakeUpdaterDom();
    const controller = createTestController({
      dom,
      isDirty: () => false,
      saveCurrent: async () => true,
      loadUpdater: async () => { throw new Error('offline'); },
      loadProcess: async () => ({ relaunch: async () => {} }),
    });
    assert.equal(await controller.checkForUpdates(), null);
    assert.equal(dom.elements.updateStatus.textContent, 'updateCheckError');
    assert.equal(dom.elements.updateStatus.dataset.state, 'error');
    assert.equal(dom.elements.checkUpdatesBtn.disabled, false);
  });

  await t.test('startup error is caught and leaves no blocking dialog', async () => {
    const dom = createFakeUpdaterDom();
    let warnings = 0;
    const controller = createTestController({
      dom,
      isDirty: () => false,
      saveCurrent: async () => true,
      loadUpdater: async () => { throw new Error('offline'); },
      loadProcess: async () => ({ relaunch: async () => {} }),
      consoleRef: { warn: () => { warnings += 1; } },
    });
    assert.equal(await controller.checkForUpdates({ startup: true }), null);
    assert.equal(warnings, 1);
    assert.equal(dom.elements.updateDialog.open, false);
    assert.equal(dom.elements.updateStatus.hidden, true);
    assert.equal(dom.elements.checkUpdatesBtn.disabled, false);
  });
});

test('update check is bounded by a timeout so a stalled network re-enables the button', async () => {
  const dom = createFakeUpdaterDom();
  const calls = [];
  const controller = createTestController({
    dom,
    isDirty: () => false,
    saveCurrent: async () => true,
    loadUpdater: async () => ({
      check: async (options) => {
        calls.push(options);
        assert.equal(dom.elements.checkUpdatesBtn.disabled, true);
        throw new Error('timeout');
      },
    }),
    loadProcess: async () => ({ relaunch: async () => {} }),
    consoleRef: { warn: () => {}, error: () => {} },
  });

  assert.equal(UPDATE_CHECK_TIMEOUT_MS, 15000);
  assert.equal(await controller.checkForUpdates({ startup: true }), null);
  assert.deepEqual(calls, [{ timeout: UPDATE_CHECK_TIMEOUT_MS }]);
  assert.equal(dom.elements.checkUpdatesBtn.disabled, false);
  assert.equal(dom.elements.updateDialog.open, false);
});

test('all updater labels and manual states exist in French and English', () => {
  const keys = Object.keys(MESSAGES).filter((key) => key === 'checkUpdates' || key.startsWith('update'));
  assert.ok(keys.length >= 15);
  for (const key of keys) {
    assert.equal(MESSAGES[key].length, 2, key);
    assert.ok(MESSAGES[key][0].length > 0, key);
    assert.ok(MESSAGES[key][1].length > 0, key);
  }
  assert.deepEqual(MESSAGES.updateLater, ['Plus tard', 'Later']);
  assert.deepEqual(MESSAGES.updateInstall, ['Installer', 'Install']);
  assert.deepEqual(MESSAGES.updateChecking, ['Recherche de mises à jour…', 'Checking for updates…']);
  assert.deepEqual(MESSAGES.updateNone, ['Aucune mise à jour disponible', 'No update available']);
  assert.ok(MESSAGES.updateCheckError[0].length > 0);
  assert.ok(MESSAGES.updateCheckError[1].length > 0);
  assert.match(MESSAGES.updateAvailable[0], /\{version\}/);
  assert.match(MESSAGES.updateAvailable[1], /\{version\}/);
});
