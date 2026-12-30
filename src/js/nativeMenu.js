import { ensureNoteSaved } from './utils.js';

/**
 * Commande de l'application déclenchée par une action du menu natif (hors « quit »).
 * « Préférences » ouvre le dialogue Paramètres ; les actions inconnues sont ignorées.
 */
export function nativeActionCommand(action, modes = []) {
  if (action === 'preferences') return 'settings';
  if (action === 'new-note' || action === 'open-vault') return action;
  if (typeof action === 'string' && action.startsWith('mode-') && modes.includes(action.slice(5))) return action;
  return null;
}

/** Serialize IPC so a slow mode update cannot overwrite the latest checkmarks. */
export function createMenuStateSync(send) {
  let pending;
  let running = false;
  return async (language, mode) => {
    pending = { language, mode };
    if (running) return;
    running = true;
    try {
      while (pending) {
        const next = pending;
        pending = null;
        try { await send(next.language, next.mode); }
        catch {
          // The DOM controls remain usable if the native menu is unavailable.
          console.warn('Could not synchronize the native menu.');
        }
      }
    } finally {
      running = false;
    }
  };
}

export async function quitSafely({ isBusy, setLocked, isDirty, saveCurrent, quit, onSaveError, onQuitError }) {
  if (isBusy()) return;
  setLocked(true);
  try {
    const saved = await ensureNoteSaved({ isDirty, saveCurrent });
    if (!saved || isDirty()) {
      onSaveError();
      return;
    }
    // No intervening await between the final check and invoking quit; input
    // stays locked through IPC so a new edit can't be lost during app.exit().
    await quit();
  } catch {
    onQuitError();
  } finally {
    setLocked(false);
  }
}
