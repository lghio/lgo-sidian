import { ensureNoteSaved } from './utils.js';

export async function selectNoteSafely({
  relativePath,
  isSelectionCurrent,
  isDirty,
  saveCurrent,
  readNote,
  onSelected,
  onSaveError,
  onReadError,
}) {
  const saved = await ensureNoteSaved({ isDirty, saveCurrent });
  if (!isSelectionCurrent()) return 'stale';
  if (!saved || isDirty()) {
    onSaveError();
    return 'save-failed';
  }

  let note;
  try {
    note = await readNote(relativePath);
  } catch (error) {
    if (!isSelectionCurrent()) return 'stale';
    onReadError(error);
    return 'read-failed';
  }
  if (!isSelectionCurrent()) return 'stale';

  // L'utilisateur peut avoir tapé pendant le read : ne jamais écraser ce nouveau dirty.
  const savedAfterRead = await ensureNoteSaved({ isDirty, saveCurrent });
  if (!isSelectionCurrent()) return 'stale';
  // Dernier contrôle et application dans le même tour JS : aucune frappe ne peut s'intercaler.
  if (!savedAfterRead || isDirty()) {
    onSaveError();
    return 'save-failed';
  }
  onSelected(note);
  return 'selected';
}
