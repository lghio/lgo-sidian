const NOTE_EVENTS = new Set(['create', 'update', 'delete']);

/** Coalesce bursts per vault, and never overlap reconciliations for that vault. */
export function batchVaultEvents({ rootPath, signal, reconcile, onChange, delay = 150 }) {
  const paths = new Set();
  let resync = false;
  let running = false;
  let retryDelay = delay;
  let timer;

  function schedule() {
    if (!signal.aborted && !running && timer === undefined && (resync || paths.size)) {
      timer = setTimeout(flush, retryDelay);
    }
  }

  async function flush() {
    timer = undefined;
    if (signal.aborted) return;
    running = true;
    const batch = { paths: new Set(paths), resync };
    paths.clear();
    resync = false;
    try {
      await reconcile(batch);
      retryDelay = delay;
    } catch {
      // The next listing can reconcile events consumed by a failed request.
      if (!signal.aborted && retryDelay === delay) console.warn('Vault refresh failed; retrying.');
      resync = true;
      retryDelay = Math.min(Math.max(1000, retryDelay * 2), 30_000);
    } finally {
      running = false;
      schedule();
    }
  }

  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    paths.clear();
  }, { once: true });

  return (batch, { notify = true } = {}) => {
    if (signal.aborted) return;
    let changed = Boolean(batch.resync);
    resync ||= Boolean(batch.resync);
    for (const event of batch.events || []) {
      if (event?.rootPath === rootPath && NOTE_EVENTS.has(event.kind) && typeof event.path === 'string') {
        paths.add(event.path.replaceAll('\\', '/'));
        changed = true;
      }
    }
    // Mark consumers stale now, even if an earlier async reconciliation is still running.
    // Retrying reconciliation of known events need not notify consumers again.
    if (changed && notify) onChange?.({ resync: Boolean(batch.resync) });
    schedule();
  };
}

/** An event is a hint: verify disk content, and recheck the UI at commit time. */
export async function reconcileWatchedNote({
  note, present, affected, isCurrent, canReload, readNote, onMissing, onReload,
}) {
  if (!note || !isCurrent()) return;
  if (!present) {
    onMissing();
    return;
  }
  if (!affected || !canReload()) return;
  const disk = await readNote(note.relativePath);
  if (!isCurrent() || !canReload() || disk.relativePath !== note.relativePath) return;
  if (disk.content !== note.content || disk.modifiedAt !== note.modifiedAt || disk.revision !== note.revision) onReload(disk);
}
