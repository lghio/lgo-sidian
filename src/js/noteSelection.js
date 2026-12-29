import { ensureNoteSaved } from './utils.js';

export async function selectFileSafely({
  relativePath,
  isSelectionCurrent,
  isDirty,
  saveCurrent,
  readFile,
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

  if (!readFile) {
    onSelected();
    return 'selected';
  }

  let note;
  try {
    note = await readFile(relativePath);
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

export async function navigateToNoteLine({ path, line, selectNote, getSelection, moveToLine, onError }) {
  try {
    const selection = selectNote(path);
    const { token, epoch } = getSelection();
    if (await selection !== 'selected') return;
    const latest = getSelection();
    if (latest.token !== token || latest.epoch !== epoch || latest.path !== path || latest.dirty) return;
    moveToLine(Math.max(0, Math.trunc(Number(line) || 1) - 1));
  } catch (error) {
    onError(error);
  }
}
