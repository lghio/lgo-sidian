import { ensureNoteSaved } from './utils.js';

export { ensureNoteSaved };

export const UPDATE_CHECK_TIMEOUT_MS = 15000;

export function formatUpdateVersion(version) {
  if (typeof version !== 'string' || !version.trim()) return '';
  const trimmed = version.trim();
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

export function normalizeUpdate(update) {
  if (!update || typeof update !== 'object') return null;
  const version = formatUpdateVersion(update.version);
  if (!version) return null;
  const body = typeof update.body === 'string' ? update.body : update.notes;
  return {
    version,
    notes: typeof body === 'string' ? body.trim() : '',
    date: update.date || update.pub_date || null,
    source: update,
  };
}

export function interpolate(template, values) {
  let output = String(template);
  for (const [key, value] of Object.entries(values)) {
    output = output.split(`{${key}}`).join(String(value));
  }
  return output;
}

export function getUpdateDialogModel(update, dirty, t) {
  const normalized = normalizeUpdate(update);
  if (!normalized) return null;
  return {
    title: interpolate(t('updateAvailable'), { version: normalized.version }),
    notes: normalized.notes || t('updateNoNotes'),
    dirtyWarning: dirty ? t('updateDirtyWarning') : '',
    installLabel: t(dirty ? 'updateSaveAndInstall' : 'updateInstall'),
  };
}

export function createUpdaterController({
  isTauri,
  isDirty,
  saveCurrent,
  t,
  documentRef = globalThis.document,
  consoleRef = globalThis.console,
  loadUpdater = () => import('@tauri-apps/plugin-updater'),
  loadProcess = () => import('@tauri-apps/plugin-process'),
  isWindows = () => typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent),
}) {
  let elements = null;
  let checking = false;
  let installing = false;
  let downloadFinished = false;
  let update = null;
  let statusKey = null;
  let statusState = '';
  let errorKey = null;

  function setStatus(key, state = '') {
    statusKey = key;
    statusState = state;
    if (!elements) return;
    elements.status.hidden = !key;
    elements.status.textContent = key ? t(key) : '';
    elements.status.dataset.state = state;
  }

  function syncButtons() {
    if (!elements) return;
    elements.checkButton.disabled = checking || installing || downloadFinished;
    elements.installButton.disabled = installing || downloadFinished;
    elements.laterButton.disabled = installing;
  }

  function renderDialog() {
    if (!elements || !update) return;
    const model = getUpdateDialogModel(update, isDirty(), t);
    if (!model) return;
    elements.title.textContent = model.title;
    elements.notes.textContent = model.notes;
    elements.dirtyWarning.textContent = model.dirtyWarning;
    elements.dirtyWarning.hidden = !model.dirtyWarning;
    elements.installButton.textContent = downloadFinished
      ? t('updateInstalled')
      : installing ? t('updateInstalling') : model.installLabel;
    elements.error.textContent = errorKey ? t(errorKey) : '';
    elements.error.hidden = !errorKey;
    syncButtons();
  }

  function showUpdate(available) {
    update = available;
    downloadFinished = false;
    errorKey = null;
    setStatus(null);
    renderDialog();
    if (!elements.dialog.open) elements.dialog.showModal();
  }

  async function checkForUpdates({ startup = false } = {}) {
    if (!isTauri || !elements || checking || installing) return null;
    checking = true;
    update = null;
    downloadFinished = false;
    errorKey = null;
    syncButtons();
    if (!startup) setStatus('updateChecking', 'checking');

    try {
      // Import dynamique par défaut : aucun appel updater n'est chargé ni exécuté sur le web.
      // Timeout borné : un réseau lent/bloqué ne doit pas laisser le bouton désactivé indéfiniment.
      const { check } = await loadUpdater();
      const available = await check({ timeout: UPDATE_CHECK_TIMEOUT_MS });
      if (!normalizeUpdate(available)) {
        if (!startup) setStatus('updateNone', 'none');
        return null;
      }
      showUpdate(available);
      return available;
    } catch (error) {
      if (startup) {
        setStatus(null);
        consoleRef?.warn?.('Update check failed at startup; application continues.', error);
      } else {
        setStatus('updateCheckError', 'error');
        consoleRef?.error?.('Update check failed.', error);
      }
      return null;
    } finally {
      checking = false;
      syncButtons();
    }
  }

  async function installUpdate() {
    if (!isTauri || !elements || !update || checking || installing || downloadFinished) return false;
    installing = true;
    errorKey = null;
    renderDialog();

    try {
      // Sur Windows, downloadAndInstall termine le processus et NSIS le redémarre (/R).
      // Ailleurs, charger relaunch avant la sauvegarde ne télécharge rien.
      const windows = isWindows();
      let relaunch = null;
      if (!windows) ({ relaunch } = await loadProcess());
      const saved = await ensureNoteSaved({ isDirty, saveCurrent });
      if (!saved || isDirty()) {
        errorKey = 'updateSaveRequired';
        return false;
      }

      const selectedUpdate = update;
      if (typeof selectedUpdate.downloadAndInstall !== 'function') {
        throw new Error('Updater downloadAndInstall is unavailable.');
      }
      // Aucun await entre le dernier contrôle dirty et le début du téléchargement.
      await selectedUpdate.downloadAndInstall();
      downloadFinished = true;
      if (relaunch) await relaunch();
      return true;
    } catch (error) {
      errorKey = downloadFinished ? 'updateRelaunchError' : 'updateInstallError';
      consoleRef?.error?.('Update installation failed.', error);
      return false;
    } finally {
      installing = false;
      renderDialog();
    }
  }

  function init() {
    if (!isTauri || !documentRef) return false;
    const byId = (id) => documentRef.getElementById(id);
    elements = {
      checkButton: byId('checkUpdatesBtn'),
      status: byId('updateStatus'),
      dialog: byId('updateDialog'),
      title: byId('updateTitle'),
      notes: byId('updateNotes'),
      dirtyWarning: byId('updateDirtyWarning'),
      error: byId('updateError'),
      laterButton: byId('updateLaterBtn'),
      installButton: byId('updateInstallBtn'),
    };
    if (Object.values(elements).some((element) => !element)) {
      elements = null;
      consoleRef?.warn?.('Updater UI is incomplete; update checks are disabled.');
      return false;
    }

    elements.checkButton.hidden = false;
    elements.checkButton.addEventListener('click', () => {
      void checkForUpdates({ startup: false });
    });
    elements.laterButton.addEventListener('click', () => {
      if (!installing) elements.dialog.close('later');
    });
    elements.installButton.addEventListener('click', () => {
      void installUpdate();
    });
    elements.dialog.addEventListener('cancel', (event) => {
      if (installing) event.preventDefault();
    });
    elements.dialog.addEventListener('close', () => {
      if (installing) return;
      update = null;
      downloadFinished = false;
      errorKey = null;
      syncButtons();
    });
    return true;
  }

  function refreshLanguage() {
    if (!elements) return;
    if (statusKey) setStatus(statusKey, statusState);
    if (update && elements.dialog.open) renderDialog();
  }

  return { init, checkForUpdates, installUpdate, refreshLanguage };
}
