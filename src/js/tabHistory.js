// Per-tab navigation history (Obsidian-like Back/Forward inside one tab).
export const TAB_HISTORY_LIMIT = 50;

function entriesOf(tab) {
  return tab.history?.length ? tab.history : [{ path: tab.path, kind: tab.kind }];
}

function indexOf(tab, history) {
  const index = tab.historyIndex ?? history.length - 1;
  return Math.min(Math.max(index, 0), history.length - 1);
}

/** Entry reached by moving `step` positions from the tab's current entry, if any. */
export function historyTarget(tab, step) {
  if (!tab || !step) return null;
  const history = entriesOf(tab);
  return history[indexOf(tab, history) + step] ?? null;
}

/** History for the tab that replaces `previous` after opening `entry` (step 0) or navigating. */
export function stepTabHistory(previous, entry, step = 0) {
  const history = entriesOf(previous);
  const index = indexOf(previous, history);
  const target = history[index + step];
  if (step && target?.path === entry.path && target.kind === entry.kind) {
    return { history: [...history], historyIndex: index + step };
  }
  // A new file opened after going back drops the forward entries.
  const next = [...history.slice(0, index + 1), entry].slice(-TAB_HISTORY_LIMIT);
  return { history: next, historyIndex: next.length - 1 };
}

export function renameInHistory(tab, oldPath, newPath) {
  if (!tab.history) return;
  tab.history = tab.history.map((entry) => entry.kind === 'note' && entry.path === oldPath ? { ...entry, path: newPath } : entry);
}
