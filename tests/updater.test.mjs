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
    'updateBellBtn', 'updateStatus', 'updateDialog', 'updateTitle', 'updateCurrentVersion',
    'updateNewVersionRow', 'updateNewVersion', 'updateNotesSection', 'updateNotes',
    'updateDirtyWarning', 'updateError', 'updateCheckBtn', 'updateLaterBtn', 'updateInstallBtn',
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, {
    hidden: id === 'updateBellBtn',
    disabled: false,
    open: false,
    textContent: '',
    title: '',
    dataset: {},
    attributes: {},
    listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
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

function createTestController({
  dom, isDirty, saveCurrent, loadUpdater, loadProcess, isWindows, consoleRef = null,
  t = (key) => key, getCurrentVersion = async () => '0.9.3',
}) {
  const controller = createUpdaterController({
    isTauri: true,
    isDirty,
    saveCurrent,
    t,
    getCurrentVersion,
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
    installLabel: 'Mettre à jour',
  });
  const dirtyEn = getUpdateDialogModel(update, true, en);
  assert.equal(dirtyEn.title, 'Update v1.2.3 available');
  assert.equal(dirtyEn.installLabel, 'Save and update');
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

test('web/Docker mode keeps the bell hidden and never loads the updater', async () => {
  const dom = createFakeUpdaterDom();
  const controller = createUpdaterController({
    isTauri: false,
    isDirty: () => false,
    saveCurrent: async () => true,
    t: (key) => key,
    documentRef: dom.documentRef,
    consoleRef: null,
    getCurrentVersion: async () => assert.fail('web mode must not query the version for the bell'),
    loadUpdater: async () => assert.fail('web mode must not import the updater'),
    loadProcess: async () => assert.fail('web mode must not import process'),
  });
  assert.equal(controller.init(), false);
  assert.equal(await controller.checkForUpdates({ startup: true }), null);
  assert.equal(await controller.openDialog(), false);
  assert.equal(dom.elements.updateBellBtn.hidden, true);
  assert.equal(dom.elements.updateDialog.open, false);
});

test('startup check with an update sets the bell badge without opening the dialog', async () => {
  const dom = createFakeUpdaterDom();
  const en = (key) => MESSAGES[key][1];
  const controller = createTestController({
    dom,
    t: en,
    isDirty: () => false,
    saveCurrent: async () => true,
    loadUpdater: async () => ({ check: async () => ({ version: '1.0.0', currentVersion: '0.9.3', body: 'Notes' }) }),
    loadProcess: async () => ({ relaunch: async () => {} }),
  });
  assert.equal(dom.elements.updateBellBtn.hidden, false);
  assert.equal(dom.elements.updateBellBtn.dataset.updateAvailable, 'false');
  assert.equal(dom.elements.updateBellBtn.getAttribute('aria-label'), 'Updates');

  assert.ok(await controller.checkForUpdates({ startup: true }));
  assert.equal(dom.elements.updateDialog.open, false);
  assert.equal(dom.elements.updateBellBtn.dataset.updateAvailable, 'true');
  assert.equal(dom.elements.updateBellBtn.getAttribute('aria-label'), 'Update available: v1.0.0');
  assert.equal(dom.elements.updateBellBtn.title, 'Update available: v1.0.0');
});

test('bell click opens the dialog with current and new versions; Later keeps the badge', async () => {
  const dom = createFakeUpdaterDom();
  let checks = 0;
  const fr = (key) => MESSAGES[key][0];
  const controller = createTestController({
    dom,
    t: fr,
    isDirty: () => false,
    saveCurrent: async () => true,
    getCurrentVersion: async () => '0.9.3',
    loadUpdater: async () => ({ check: async () => { checks += 1; return { version: '1.0.0', body: 'Correctifs' }; } }),
    loadProcess: async () => ({ relaunch: async () => {} }),
  });
  await controller.checkForUpdates({ startup: true });
  dom.elements.updateBellBtn.listeners.click();
  assert.equal(dom.elements.updateDialog.open, true);
  await controller.openDialog();
  assert.equal(checks, 1, 'a known result must not trigger another check');
  assert.equal(dom.elements.updateTitle.textContent, 'Mise à jour v1.0.0 disponible');
  assert.equal(dom.elements.updateCurrentVersion.textContent, 'v0.9.3');
  assert.equal(dom.elements.updateNewVersionRow.hidden, false);
  assert.equal(dom.elements.updateNewVersion.textContent, 'v1.0.0');
  assert.equal(dom.elements.updateNotesSection.hidden, false);
  assert.equal(dom.elements.updateNotes.textContent, 'Correctifs');
  assert.equal(dom.elements.updateInstallBtn.hidden, false);
  assert.equal(dom.elements.updateInstallBtn.textContent, 'Mettre à jour');
  assert.equal(dom.elements.updateCheckBtn.hidden, true);
  assert.equal(dom.elements.updateLaterBtn.textContent, 'Plus tard');

  dom.elements.updateLaterBtn.listeners.click();
  assert.equal(dom.elements.updateDialog.open, false);
  assert.equal(dom.elements.updateBellBtn.dataset.updateAvailable, 'true');
});

test('no update shows the up-to-date state with a Check now button that re-renders in place', async () => {
  const dom = createFakeUpdaterDom();
  const en = (key) => MESSAGES[key][1];
  let next = null;
  const controller = createTestController({
    dom,
    t: en,
    isDirty: () => false,
    saveCurrent: async () => true,
    getCurrentVersion: async () => 'v0.9.3',
    loadUpdater: async () => ({ check: async () => next }),
    loadProcess: async () => ({ relaunch: async () => {} }),
  });
  await controller.checkForUpdates({ startup: true });
  await controller.openDialog();
  assert.equal(dom.elements.updateDialog.open, true);
  assert.equal(dom.elements.updateTitle.textContent, 'Updates');
  assert.equal(dom.elements.updateCurrentVersion.textContent, 'v0.9.3');
  assert.equal(dom.elements.updateNewVersionRow.hidden, true);
  assert.equal(dom.elements.updateNotesSection.hidden, true);
  assert.equal(dom.elements.updateInstallBtn.hidden, true);
  assert.equal(dom.elements.updateCheckBtn.hidden, false);
  assert.equal(dom.elements.updateCheckBtn.textContent, 'Check now');
  assert.equal(dom.elements.updateLaterBtn.textContent, 'Close');

  dom.elements.updateCheckBtn.listeners.click();
  assert.equal(dom.elements.updateStatus.textContent, 'Checking for updates…');
  assert.equal(dom.elements.updateCheckBtn.disabled, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dom.elements.updateStatus.textContent, 'Up to date');
  assert.equal(dom.elements.updateStatus.hidden, false);
  assert.equal(dom.elements.updateCheckBtn.disabled, false);

  next = { version: '1.0.0', body: '' };
  dom.elements.updateCheckBtn.listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dom.elements.updateDialog.open, true);
  assert.equal(dom.elements.updateStatus.hidden, true);
  assert.equal(dom.elements.updateNewVersion.textContent, 'v1.0.0');
  assert.equal(dom.elements.updateNewVersionRow.hidden, false);
  assert.equal(dom.elements.updateInstallBtn.hidden, false);
  assert.equal(dom.elements.updateCheckBtn.hidden, true);
  assert.equal(dom.elements.updateNotes.textContent, 'No release notes provided.');
  assert.equal(dom.elements.updateBellBtn.dataset.updateAvailable, 'true');
});

test('first bell click before any check runs a check automatically', async () => {
  const dom = createFakeUpdaterDom();
  let checks = 0;
  const controller = createTestController({
    dom,
    isDirty: () => false,
    saveCurrent: async () => true,
    loadUpdater: async () => ({ check: async () => { checks += 1; return null; } }),
    loadProcess: async () => ({ relaunch: async () => {} }),
  });
  await controller.openDialog();
  assert.equal(checks, 1);
  assert.equal(dom.elements.updateStatus.textContent, 'updateNone');
  await controller.openDialog();
  assert.equal(checks, 1);
});

test('language refresh updates the bell label and the open dialog', async () => {
  const dom = createFakeUpdaterDom();
  let lang = 0;
  const controller = createTestController({
    dom,
    t: (key) => MESSAGES[key][lang],
    isDirty: () => false,
    saveCurrent: async () => true,
    loadUpdater: async () => ({ check: async () => ({ version: '2.0.0' }) }),
    loadProcess: async () => ({ relaunch: async () => {} }),
  });
  await controller.checkForUpdates({ startup: true });
  assert.equal(dom.elements.updateBellBtn.getAttribute('aria-label'), 'Mise à jour disponible : v2.0.0');
  await controller.openDialog();
  assert.equal(dom.elements.updateLaterBtn.textContent, 'Plus tard');
  lang = 1;
  controller.refreshLanguage();
  assert.equal(dom.elements.updateBellBtn.getAttribute('aria-label'), 'Update available: v2.0.0');
  assert.equal(dom.elements.updateBellBtn.title, 'Update available: v2.0.0');
  assert.equal(dom.elements.updateLaterBtn.textContent, 'Later');
  assert.equal(dom.elements.updateInstallBtn.textContent, 'Update');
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
    assert.equal(dom.elements.updateCheckBtn.disabled, false);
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
    assert.equal(dom.elements.updateCheckBtn.disabled, false);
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
    assert.equal(dom.elements.updateCheckBtn.disabled, false);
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
        assert.equal(dom.elements.updateCheckBtn.disabled, true);
        throw new Error('timeout');
      },
    }),
    loadProcess: async () => ({ relaunch: async () => {} }),
    consoleRef: { warn: () => {}, error: () => {} },
  });

  assert.equal(UPDATE_CHECK_TIMEOUT_MS, 15000);
  assert.equal(await controller.checkForUpdates({ startup: true }), null);
  assert.deepEqual(calls, [{ timeout: UPDATE_CHECK_TIMEOUT_MS }]);
  assert.equal(dom.elements.updateCheckBtn.disabled, false);
  assert.equal(dom.elements.updateDialog.open, false);
});

test('all updater labels and manual states exist in French and English', () => {
  const keys = Object.keys(MESSAGES).filter((key) => key.startsWith('update'));
  assert.ok(keys.length >= 20);
  for (const key of [
    'updateBell', 'updateBellAvailable', 'updateCurrentVersion', 'updateNewVersion',
    'updateCheckNow', 'updateClose',
  ]) assert.ok(keys.includes(key), key);
  for (const key of keys) {
    assert.equal(MESSAGES[key].length, 2, key);
    assert.ok(MESSAGES[key][0].length > 0, key);
    assert.ok(MESSAGES[key][1].length > 0, key);
  }
  assert.deepEqual(MESSAGES.updateLater, ['Plus tard', 'Later']);
  assert.deepEqual(MESSAGES.updateInstall, ['Mettre à jour', 'Update']);
  assert.deepEqual(MESSAGES.updateCurrentVersion, ['Version actuelle', 'Current version']);
  assert.deepEqual(MESSAGES.updateNewVersion, ['Nouvelle version', 'New version']);
  assert.deepEqual(MESSAGES.updateChecking, ['Recherche de mises à jour…', 'Checking for updates…']);
  assert.deepEqual(MESSAGES.updateNone, ['À jour', 'Up to date']);
  assert.ok(MESSAGES.updateCheckError[0].length > 0);
  assert.ok(MESSAGES.updateCheckError[1].length > 0);
  assert.match(MESSAGES.updateAvailable[0], /\{version\}/);
  assert.match(MESSAGES.updateAvailable[1], /\{version\}/);
  assert.match(MESSAGES.updateBellAvailable[0], /\{version\}/);
  assert.match(MESSAGES.updateBellAvailable[1], /\{version\}/);
});
