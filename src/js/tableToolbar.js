// Format bar table strip: the table icon expands a second toolbar row with direct
// table actions (rows, columns, alignment, sort, CSV). Re-click or Escape folds it.
// Pure data + a tiny controller; the actions themselves stay in tableEditing.js.

/** Direct table actions, grouped (a separator is drawn between groups). */
export const TABLE_TOOL_GROUPS = Object.freeze([
  [['insert', 'Grid2x2Plus', 'tableInsert'], ['format', 'WandSparkles', 'tableFormat']],
  [['add-row', 'Rows2PlusBottom', 'tableAddRow'], ['delete-row', 'TableRowsSplit', 'tableDeleteRow'],
    ['move-row-up', 'ArrowUp', 'tableMoveRowUp'], ['move-row-down', 'ArrowDown', 'tableMoveRowDown']],
  [['add-column', 'Columns2PlusRight', 'tableAddColumn'], ['delete-column', 'TableColumnsSplit', 'tableDeleteColumn'],
    ['move-column-left', 'ArrowLeft', 'tableMoveColumnLeft'], ['move-column-right', 'ArrowRight', 'tableMoveColumnRight']],
  [['align-left', 'TextAlignStart', 'tableAlignLeft'], ['align-center', 'TextAlignCenter', 'tableAlignCenter'],
    ['align-right', 'TextAlignEnd', 'tableAlignRight'], ['align-none', 'RemoveFormatting', 'tableAlignNone']],
  [['sort-asc', 'ArrowDownAZ', 'tableSortAsc'], ['sort-desc', 'ArrowDownZA', 'tableSortDesc'],
    ['export-csv', 'FileSpreadsheet', 'tableExport']],
].map((group) => Object.freeze(group.map(([action, icon, labelKey]) => Object.freeze({ action, icon, labelKey })))));

export const TABLE_TOOLS = Object.freeze(TABLE_TOOL_GROUPS.flat());

/** Button markup data for the strip: `{ sep: true }` between groups. */
export function tableToolItems() {
  return TABLE_TOOL_GROUPS.flatMap((group, i) => [...(i ? [{ sep: true }] : []), ...group]);
}

/**
 * Wires the strip. `toggle` is the table icon of the format bar; `run(action)`
 * applies a table action; `more()` opens the full table dialog (navigation…).
 * Returns `{ expanded, setExpanded }`.
 */
export function setupTableToolbar({ strip, toggle, run, more, icon = () => '', label = (key) => key, onLayout = () => {} }) {
  const doc = strip.ownerDocument;
  for (const item of tableToolItems()) {
    if (item.sep) {
      const sep = doc.createElement('span');
      sep.className = 'format-sep';
      sep.setAttribute('aria-hidden', 'true');
      strip.append(sep);
      continue;
    }
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.tableAction = item.action;
    button.dataset.i18nTitle = button.dataset.i18nAriaLabel = item.labelKey;
    button.title = label(item.labelKey);
    button.setAttribute('aria-label', button.title);
    button.insertAdjacentHTML('afterbegin', icon(item.icon));
    strip.append(button);
  }
  if (more) {
    const sep = doc.createElement('span');
    sep.className = 'format-sep';
    sep.setAttribute('aria-hidden', 'true');
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.tableMore = '';
    button.dataset.i18nTitle = button.dataset.i18nAriaLabel = 'tableMoreActions';
    button.title = label('tableMoreActions');
    button.setAttribute('aria-label', button.title);
    button.insertAdjacentHTML('afterbegin', icon('Ellipsis'));
    strip.append(sep, button);
  }

  let expanded = false;
  function setExpanded(on, { focus = false } = {}) {
    expanded = Boolean(on) && !toggle.hidden && !toggle.disabled;
    strip.hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.classList.toggle('active', expanded);
    if (expanded && focus) strip.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    onLayout();
  }

  toggle.setAttribute('aria-controls', strip.id);
  toggle.setAttribute('aria-expanded', 'false');
  strip.hidden = true;
  strip.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
  strip.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if ('tableMore' in button.dataset) more?.();
    else if (button.dataset.tableAction) run(button.dataset.tableAction);
  });
  strip.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setExpanded(false);
    toggle.focus();
  });
  return { get expanded() { return expanded; }, setExpanded, toggle: (options) => setExpanded(!expanded, options) };
}
