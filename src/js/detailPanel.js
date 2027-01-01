// Panneau de détails (3e colonne à droite de l'éditeur) : blocs empilés
// (Plan, Liens entrants, Liens sortants, Mentions non liées…) déclarés dans un
// registre. Ordre (haut/bas) et activation par bloc + ouverture du panneau
// sont persistés dans localStorage. Écran étroit : panneau en superposition,
// fermé à chaque chargement (aucune préférence bureau écrasée).

export const DETAIL_OPEN_KEY = 'detailPanelOpen';
export const DETAIL_LAYOUT_KEY = 'detailPanelLayout';
/** Au-dessous : superposition à droite, fermée par défaut. */
export const DETAIL_OVERLAY_BREAKPOINT = 1000;

/** Registre des blocs par défaut, dans l'ordre initial. */
export const DETAIL_BLOCKS = Object.freeze([
  Object.freeze({ id: 'outline', labelKey: 'detailOutline' }),
  Object.freeze({ id: 'backlinks', labelKey: 'backlinksTitle' }),
  Object.freeze({ id: 'outgoing', labelKey: 'outgoingTitle' }),
  Object.freeze({ id: 'mentions', labelKey: 'mentionsTitle' }),
]);

const blockIds = (blocks) => blocks.map((block) => block.id);

/** Ordre complet et sans doublon + blocs désactivés connus ; ignore tout le reste. */
export function normalizeDetailLayout(raw, ids = blockIds(DETAIL_BLOCKS)) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const known = (list) => (Array.isArray(list) ? list : [])
    .filter((id, i, all) => typeof id === 'string' && ids.includes(id) && all.indexOf(id) === i);
  const order = known(source.order);
  for (const id of ids) if (!order.includes(id)) order.push(id);
  return { order, hidden: known(source.hidden) };
}

/** Déplace un bloc d'un cran (delta -1 = monter, +1 = descendre) ; inchangé aux bornes. */
export function moveDetailBlock(layout, id, delta) {
  const order = [...layout.order];
  const from = order.indexOf(id);
  const to = from + Math.sign(delta);
  if (from < 0 || to < 0 || to >= order.length) return { order, hidden: [...layout.hidden] };
  [order[from], order[to]] = [order[to], order[from]];
  return { order, hidden: [...layout.hidden] };
}

export function setDetailBlockEnabled(layout, id, enabled) {
  const hidden = layout.hidden.filter((item) => item !== id);
  if (!enabled && layout.order.includes(id)) hidden.push(id);
  return { order: [...layout.order], hidden };
}

function readJson(storage, key) {
  try { return JSON.parse(storage?.getItem(key) ?? 'null'); } catch { return null; }
}

/** Préférences persistées : ouvert par défaut ; `narrow` → fermé sans lire la préférence. */
export function readDetailPrefs(storage, { narrow = false, ids } = {}) {
  let open = !narrow;
  if (!narrow) {
    try { open = storage?.getItem(DETAIL_OPEN_KEY) !== '0'; } catch { open = true; }
  }
  return { open, layout: normalizeDetailLayout(readJson(storage, DETAIL_LAYOUT_KEY), ids) };
}

function write(storage, key, value) {
  try { storage?.setItem(key, value); } catch { /* stockage indisponible : préférence de session */ }
}

/** La vue latérale « Plan » a rejoint le panneau de détails : `sidebarView=outline` → `files`. */
export function migrateSidebarView(storage) {
  let view = null;
  try { view = storage?.getItem('sidebarView') ?? null; } catch { return null; }
  if (view !== 'outline') return view;
  write(storage, 'sidebarView', 'files');
  return 'files';
}

/**
 * Contrôleur DOM. `blocks` : [{ id, labelKey, element }]. `onChange({ open, visible })`
 * est appelé quand un bloc devient visible (le Plan se recalcule alors).
 */
export function createDetailPanel({
  panel, container, toggleButton, closeButton, settingsButton, settings,
  blocks, storage = globalThis.localStorage, t = (key) => key,
  media = globalThis.matchMedia?.(`(max-width: ${DETAIL_OVERLAY_BREAKPOINT}px)`),
  onChange = () => {},
}) {
  const ids = blockIds(blocks);
  const narrow = () => Boolean(media?.matches);
  let { open, layout } = readDetailPrefs(storage, { narrow: narrow(), ids });

  function visibleBlocks() {
    return open ? layout.order.filter((id) => !layout.hidden.includes(id)) : [];
  }

  function apply() {
    for (const id of layout.order) {
      const block = blocks.find((item) => item.id === id);
      container.append(block.element);
      block.element.classList.toggle('is-disabled', layout.hidden.includes(id));
    }
    panel.hidden = !open;
    panel.classList.toggle('is-overlay', narrow());
    toggleButton.setAttribute('aria-pressed', String(open));
    toggleButton.setAttribute('aria-expanded', String(open));
    if (!settings.hidden) renderSettings();
    onChange({ open, visible: visibleBlocks() });
  }

  function setOpen(next, { persist = true } = {}) {
    open = Boolean(next);
    if (!open) closeSettings();
    if (persist && !narrow()) write(storage, DETAIL_OPEN_KEY, open ? '1' : '0');
    apply();
  }

  function saveLayout(next, focus) {
    layout = normalizeDetailLayout(next, ids);
    write(storage, DETAIL_LAYOUT_KEY, JSON.stringify(layout));
    apply();
    if (focus) settings.querySelector(focus)?.focus();
  }

  function renderSettings() {
    const doc = settings.ownerDocument;
    settings.replaceChildren();
    const title = doc.createElement('p');
    title.className = 'detail-settings-title';
    title.textContent = t('detailBlocksTitle');
    const list = doc.createElement('ul');
    list.className = 'detail-settings-list';
    layout.order.forEach((id, index) => {
      const block = blocks.find((item) => item.id === id);
      const row = doc.createElement('li');
      const label = doc.createElement('label');
      const input = doc.createElement('input');
      input.type = 'checkbox';
      input.checked = !layout.hidden.includes(id);
      input.dataset.detailToggle = id;
      input.addEventListener('change', () =>
        saveLayout(setDetailBlockEnabled(layout, id, input.checked), `[data-detail-toggle="${id}"]`));
      const text = doc.createElement('span');
      text.textContent = t(block.labelKey);
      label.append(input, text);
      const move = (delta, key, symbol, disabled) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'view-tool detail-move';
        button.dataset.detailMove = `${id}:${delta}`;
        button.textContent = symbol;
        button.title = `${t(key)} — ${t(block.labelKey)}`;
        button.setAttribute('aria-label', button.title);
        button.disabled = disabled;
        button.addEventListener('click', () => {
          const next = moveDetailBlock(layout, id, delta);
          const moved = next.order.indexOf(id);
          // Garde le focus sur un bouton utilisable après déplacement.
          const keep = moved === 0 || moved === next.order.length - 1 ? -delta : delta;
          saveLayout(next, `[data-detail-move="${id}:${keep}"]`);
        });
        return button;
      };
      row.append(label, move(-1, 'detailMoveUp', '↑', index === 0),
        move(1, 'detailMoveDown', '↓', index === layout.order.length - 1));
      list.append(row);
    });
    settings.append(title, list);
  }

  function closeSettings() {
    if (settings.hidden) return;
    settings.hidden = true;
    settingsButton.setAttribute('aria-expanded', 'false');
  }

  function toggleSettings() {
    if (!settings.hidden) { closeSettings(); return; }
    renderSettings();
    settings.hidden = false;
    settingsButton.setAttribute('aria-expanded', 'true');
    settings.querySelector('input')?.focus();
  }

  toggleButton.addEventListener('click', () => setOpen(!open));
  closeButton.addEventListener('click', () => { setOpen(false); toggleButton.focus(); });
  settingsButton.addEventListener('click', toggleSettings);
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!settings.hidden) { event.stopPropagation(); closeSettings(); settingsButton.focus(); return; }
    if (narrow()) { event.stopPropagation(); setOpen(false); toggleButton.focus(); }
  });
  // Changement de largeur : l'état bureau persistant est relu, l'étroit repart fermé.
  media?.addEventListener?.('change', () => { ({ open } = readDetailPrefs(storage, { narrow: narrow(), ids })); apply(); });
  apply();

  return {
    get open() { return open; },
    get layout() { return layout; },
    isBlockVisible: (id) => visibleBlocks().includes(id),
    setOpen,
    /** Ouvre le panneau (et réactive le bloc) puis y place le focus. */
    reveal(id) {
      if (layout.hidden.includes(id)) saveLayout(setDetailBlockEnabled(layout, id, true));
      if (!open) setOpen(true);
      blocks.find((item) => item.id === id)?.element.querySelector('button, summary, [tabindex]')?.focus();
    },
    refreshLanguage: () => { if (!settings.hidden) renderSettings(); },
  };
}
