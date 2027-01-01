// Closing a diagram editor with unsaved changes: Save / Don't save / Cancel.
// The decision flow is pure (tests/diagramCloseGuard.test.mjs); the popup is a
// plain <dialog> shared by the Diagrams window and the inline canvas.

export const UNSAVED_CHOICES = Object.freeze(['save', 'discard', 'cancel']);

/**
 * Runs the close flow. `isDirty()` may be async (draw.io reads its frame) and may
 * throw: an unreadable draft counts as unsaved, so the user still decides.
 * `save()` resolves to true when the content was written.
 * Returns 'closed' | 'saved' | 'discarded' | 'cancelled' | 'kept' (save failed,
 * new edits arrived while saving, or the session changed) | 'busy'.
 */
export async function guardedClose({ isBusy = () => false, isDirty, ask, save, close, isCurrent = () => true }) {
  if (isBusy()) return 'busy';
  const dirty = async () => {
    try { return Boolean(await isDirty()); }
    catch { return true; }
  };
  if (!await dirty()) {
    if (!isCurrent()) return 'kept';
    close();
    return 'closed';
  }
  if (!isCurrent()) return 'kept';
  let choice;
  try { choice = await ask(); }
  catch { choice = 'cancel'; }
  if (!isCurrent()) return 'kept';
  if (choice === 'discard') {
    close();
    return 'discarded';
  }
  if (choice !== 'save') return 'cancelled';
  let saved;
  try { saved = await save(); }
  catch { saved = false; }
  if (!saved || !isCurrent() || await dirty() || !isCurrent()) return 'kept';
  close();
  return 'saved';
}

/**
 * Shows the shared « unsaved changes » popup above any open dialog and resolves
 * to 'save' | 'discard' | 'cancel'. Escape and a second request resolve to 'cancel'.
 */
export function askUnsavedChanges(dialog, { name = '' } = {}) {
  if (!dialog || dialog.open) return Promise.resolve('cancel');
  const target = dialog.querySelector('[data-unsaved-name]');
  if (target) {
    target.textContent = name;
    target.hidden = !name;
  }
  return new Promise((resolve) => {
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (choice) => {
      controller.abort();
      if (dialog.open) dialog.close();
      resolve(UNSAVED_CHOICES.includes(choice) ? choice : 'cancel');
    };
    dialog.addEventListener('click', (event) => {
      const button = event.target.closest?.('[data-unsaved]');
      if (button) finish(button.dataset.unsaved);
    }, { signal });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish('cancel');
    }, { signal });
    dialog.addEventListener('close', () => finish('cancel'), { signal });
    dialog.showModal();
    dialog.querySelector('[data-unsaved="save"]')?.focus();
  });
}
