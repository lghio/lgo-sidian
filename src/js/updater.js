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
  getCurrentVersion = async () => null,
  documentRef = globalThis.document,
  consoleRef = globalThis.console,
  loadUpdater = () => import('@tauri-apps/plugin-updater'),
  loadProcess = () => import('@tauri-apps/plugin-process'),
  isWindows = () => typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent),
}) {
  let elements = null;
  let checking = false;
  let checked = false;
  let installing = false;
  let downloadFinished = false;
  let update = null;
  let currentVersion = '';
  let versionPromise = null;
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

  // Cloche tout à droite : pastille + libellé accessible « Mise à jour disponible : vX ».
  function renderBell() {
    if (!elements) return;
    const available = normalizeUpdate(update);
    const label = available
      ? interpolate(t('updateBellAvailable'), { version: available.version })
      : t('updateBell');
    elements.bellButton.dataset.updateAvailable = available ? 'true' : 'false';
    elements.bellButton.title = label;
    elements.bellButton.setAttribute('aria-label', label);
  }

  function renderDialog() {
    if (!elements) return;
    const available = normalizeUpdate(update);
    const model = available ? getUpdateDialogModel(update, isDirty(), t) : null;
    elements.currentVersion.textContent = formatUpdateVersion(update?.currentVersion) || currentVersion || '—';
    elements.title.textContent = model ? model.title : t('updateBell');
    elements.newVersionRow.hidden = !model;
    elements.newVersion.textContent = available ? available.version : '';
    elements.notesSection.hidden = !model;
    elements.notes.textContent = model ? model.notes : '';
    elements.dirtyWarning.textContent = model ? model.dirtyWarning : '';
    elements.dirtyWarning.hidden = !model?.dirtyWarning;
    elements.installButton.hidden = !model;
    elements.installButton.textContent = downloadFinished
      ? t('updateInstalled')
      : installing ? t('updateInstalling') : model?.installLabel || t('updateInstall');
    elements.checkButton.hidden = Boolean(model);
    elements.checkButton.textContent = t('updateCheckNow');
    elements.laterButton.textContent = t(model ? 'updateLater' : 'updateClose');
    elements.error.textContent = errorKey ? t(errorKey) : '';
    elements.error.hidden = !errorKey;
    syncButtons();
  }

  function render() {
    renderBell();
    if (elements?.dialog.open) renderDialog();
  }

  function loadCurrentVersion() {
    if (!versionPromise) {
      versionPromise = Promise.resolve()
        .then(() => getCurrentVersion())
        .then((version) => { currentVersion = formatUpdateVersion(version); })
        .catch((error) => { consoleRef?.warn?.('Current version unavailable.', error); })
        .finally(render);
    }
    return versionPromise;
  }

  async function openDialog() {
    if (!elements) return false;
    errorKey = null;
    renderDialog();
    if (!elements.dialog.open) elements.dialog.showModal();
    // Aucun contrôle encore lancé : la popup vérifie d'elle-même, sans action en plus.
    const pending = [loadCurrentVersion()];
    if (!checked && !checking) pending.push(checkForUpdates());
    await Promise.all(pending);
    return true;
  }

  async function checkForUpdates({ startup = false } = {}) {
    if (!isTauri || !elements || checking || installing) return null;
    checking = true;
    downloadFinished = false;
    errorKey = null;
    syncButtons();
    if (!startup) setStatus('updateChecking', 'checking');

    try {
      // Import dynamique par défaut : aucun appel updater n'est chargé ni exécuté sur le web.
      // Timeout borné : un réseau lent/bloqué ne doit pas laisser le bouton désactivé indéfiniment.
      const { check } = await loadUpdater();
      const available = await check({ timeout: UPDATE_CHECK_TIMEOUT_MS });
      checked = true;
      if (!normalizeUpdate(available)) {
        update = null;
        setStatus(startup ? null : 'updateNone', startup ? '' : 'none');
        return null;
      }
      update = available;
      setStatus(null);
      // Au démarrage : pastille seulement, la popup ne s'ouvre que sur clic de la cloche.
      if (!startup && !elements.dialog.open) elements.dialog.showModal();
      return available;
    } catch (error) {
      if (startup) {
        setStatus(null);
        consoleRef?.warn?.('Update check failed at startup; application continues.', error);
      } else {
        checked = true;
        setStatus('updateCheckError', 'error');
        consoleRef?.error?.('Update check failed.', error);
      }
      return null;
    } finally {
      checking = false;
      syncButtons();
      render();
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
      bellButton: byId('updateBellBtn'),
      status: byId('updateStatus'),
      dialog: byId('updateDialog'),
      title: byId('updateTitle'),
      currentVersion: byId('updateCurrentVersion'),
      newVersionRow: byId('updateNewVersionRow'),
      newVersion: byId('updateNewVersion'),
      notesSection: byId('updateNotesSection'),
      notes: byId('updateNotes'),
      dirtyWarning: byId('updateDirtyWarning'),
      error: byId('updateError'),
      checkButton: byId('updateCheckBtn'),
      laterButton: byId('updateLaterBtn'),
      installButton: byId('updateInstallBtn'),
    };
    if (Object.values(elements).some((element) => !element)) {
      elements = null;
      consoleRef?.warn?.('Updater UI is incomplete; update checks are disabled.');
      return false;
    }

    elements.bellButton.hidden = false;
    renderBell();
    elements.bellButton.addEventListener('click', () => {
      void openDialog();
    });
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
      // « Plus tard » conserve la mise à jour connue : la pastille reste sur la cloche.
      if (installing) return;
      errorKey = null;
      syncButtons();
    });
    void loadCurrentVersion();
    return true;
  }

  function refreshLanguage() {
    if (!elements) return;
    if (statusKey) setStatus(statusKey, statusState);
    render();
  }

  return { init, openDialog, checkForUpdates, installUpdate, refreshLanguage };
}
