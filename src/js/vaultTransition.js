import { ensureNoteSaved } from './utils.js';

/** Verrouille l'éditeur pendant la sauvegarde et l'ouverture, puis applique le vault. */
export async function changeVaultSafely({
  isTransitioning,
  setTransitioning,
  isDirty,
  saveCurrent,
  openVault,
  rollback,
  onOpened,
  onSaveError,
  onOpenError,
}) {
  if (isTransitioning()) return 'busy';
  setTransitioning(true);

  async function restorePreviousVault() {
    if (!rollback) return;
    try {
      await rollback();
    } catch (error) {
      onOpenError(error);
    }
  }

  try {
    const saved = await ensureNoteSaved({ isDirty, saveCurrent });
    if (!saved || isDirty()) {
      onSaveError();
      return 'save-failed';
    }

    let info;
    try {
      info = await openVault();
    } catch (error) {
      await restorePreviousVault();
      onOpenError(error);
      return 'open-failed';
    }

    // Defense in depth si une modification programmatique échappe au verrouillage.
    if (isDirty()) {
      await restorePreviousVault();
      onSaveError();
      return 'save-failed';
    }

    try {
      onOpened(info);
      return 'opened';
    } catch (error) {
      await restorePreviousVault();
      onOpenError(error);
      return 'open-failed';
    }
  } finally {
    setTransitioning(false);
  }
}
