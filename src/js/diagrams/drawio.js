import { EMPTY, MAX_COORD, MAX_LABEL, newCell, read, update } from './drawioModel.js';
import { BAD_XML_CHAR, cellLabel, draw, highlight, imageBlob, project, setLabel } from './drawioRender.js';

const TEXT = {
  en: {
    page: 'Page', rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond',
    connect: 'Connect', delete: 'Delete selection', selection: 'Selection', none: 'None',
    node: 'Shape', edge: 'Connector', label: 'Label', apply: 'Apply label',
    board: 'Diagram. Drag a shape to move it.',
    source: 'Select the first shape.', target: 'Select a different shape to connect.',
    blocked: 'Delete the dependent shapes or connectors first.',
    limit: 'The change exceeds an editor limit.', invalid: 'The change could not be saved.',
    unsupported: 'This browser cannot edit compressed pages.',
    style: 'Some shapes, styles or routes are approximated; the source is kept.',
    geometry: 'Some geometry is approximated or not shown; the source is kept.',
    markup: 'Formatted labels are displayed as plain text.',
    data: 'Unrecognized graph elements are kept but not shown.',
    shortened: 'Some labels are shortened for display.',
  },
  fr: {
    page: 'Page', rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Losange',
    connect: 'Relier', delete: 'Supprimer la sélection', selection: 'Sélection', none: 'Aucune',
    node: 'Forme', edge: 'Connecteur', label: 'Libellé', apply: 'Appliquer le libellé',
    board: 'Diagramme. Faites glisser une forme pour la déplacer.',
    source: 'Sélectionnez la première forme.', target: 'Sélectionnez une autre forme à relier.',
    blocked: 'Supprimez d’abord les formes ou connecteurs dépendants.',
    limit: 'La modification dépasse une limite de l’éditeur.', invalid: 'Impossible d’enregistrer la modification.',
    unsupported: 'Ce navigateur ne peut pas modifier les pages compressées.',
    style: 'Certaines formes, certains styles ou tracés sont approximatifs ; les données sont conservées.',
    geometry: 'Certaines géométries sont approximatives ou masquées ; les données sont conservées.',
    markup: 'Les libellés mis en forme sont affichés en texte simple.',
    data: 'Les éléments non reconnus sont conservés mais non affichés.',
    shortened: 'Certains libellés sont raccourcis à l’affichage.',
  },
};

const W = 120;
const H = 64;
const clamp = (n) => Math.max(-MAX_COORD, Math.min(MAX_COORD, Math.round(n * 100) / 100));

export function empty() {
  return EMPTY;
}

export async function validate(content) {
  await read(content);
}

export async function preview(content) {
  const { pages } = await read(content);
  return imageBlob(document, project(pages[0]), 'png', 960);
}

function locked(page, cell) {
  // Locks are inherited. Stop at an unknown/cyclic ancestor rather than
  // editing a dependency that the local projection doesn't understand.
  let entry = cell;
  for (let depth = 0; entry && depth < 64; depth++) {
    if (entry.styleLimited || entry.style.get('locked') === '1' || entry.cell.getAttribute('locked') === '1') return true;
    if (!entry.parent) return false;
    entry = page.cells.get(entry.parent);
  }
  return true;
}

function graphPoint(svg, x, y) {
  try {
    const inverse = svg.getScreenCTM()?.inverse();
    if (!inverse) return null;
    const point = svg.createSVGPoint();
    point.x = x;
    point.y = y;
    const result = point.matrixTransform(inverse);
    return Number.isFinite(result.x) && Number.isFinite(result.y) ? result : null;
  } catch {
    return null;
  }
}

export async function mount(host, { content, lang = 'fr', onChange } = {}) {
  const state = await read(content);
  const doc = host.ownerDocument;
  const t = /^en(?:-|$)/i.test(lang) ? TEXT.en : TEXT.fr;
  let pageIndex = 0;
  let projection;
  let drawing;
  let selection = null;
  let outline = null;
  let connecting = false;
  let source = null;
  let drag = null;
  let pending = false;
  let work;
  let destroyed = false;
  let choices = [];
  let canStartConnect = false;
  const current = () => state.pages[pageIndex];

  const create = (name, parent, text) => {
    const node = doc.createElement(name);
    if (text != null) node.textContent = text;
    parent?.append(node);
    return node;
  };
  const button = (parent, action, text, run) => {
    const node = create('button', parent, text);
    node.type = 'button';
    node.dataset.drawioAction = action;
    node.addEventListener('click', run);
    return node;
  };
  const field = (parent, name, type) => {
    const caption = create('label', parent, `${t[name]} `);
    const input = create(type, caption);
    input.dataset.drawioField = name;
    return input;
  };
  const row = (parent) => {
    const node = create('div', parent);
    Object.assign(node.style, { display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' });
    return node;
  };
  const root = create('div');
  root.dataset.drawioEditor = '';
  Object.assign(root.style, { display: 'grid', gap: '0.5rem', minWidth: '0', color: 'var(--text, #263347)' });
  const toolbar = row(root);
  const pages = field(toolbar, 'page', 'select');
  state.pages.forEach(({ diagram }, i) => {
    const name = diagram?.getAttribute('name')?.slice(0, 160) || `${t.page} ${i + 1}`;
    create('option', pages, name).value = String(i);
  });
  const shapeButtons = ['rectangle', 'ellipse', 'diamond'].map((shape) =>
    button(toolbar, `add-${shape}`, t[shape], () => void addShape(shape)));
  const connectButton = button(toolbar, 'connect', t.connect, toggleConnect);
  const deleteButton = button(toolbar, 'delete', t.delete, () => void removeSelection());
  const fields = row(root);
  const select = field(fields, 'selection', 'select');
  select.style.maxWidth = 'min(15rem, 65vw)';
  const label = field(fields, 'label', 'textarea');
  label.rows = 2;
  label.maxLength = MAX_LABEL;
  label.style.resize = 'vertical';
  label.style.maxWidth = '60vw';
  const applyButton = button(fields, 'apply-label', t.apply, () => void applyLabel());
  const board = create('div', root);
  board.tabIndex = 0;
  board.setAttribute('role', 'region');
  board.setAttribute('aria-label', t.board);
  Object.assign(board.style, {
    overflow: 'auto', maxHeight: 'min(60vh, 40rem)', background: 'var(--bg-alt, #f6f7fb)',
    border: '1px solid var(--border, #c6ccd9)', borderRadius: '4px',
  });
  const warnings = create('div', root);
  const status = create('div', root);
  status.setAttribute('role', 'status');

  const selected = () => projection.items.get(selection)?.cell;
  const canConnect = (cell) => cell?.vertex && !locked(current(), cell) &&
    cell.cell.getAttribute('connectable') !== '0' && cell.style.get('connectable') !== '0';
  const canMove = (cell) => cell?.vertex && current().layers.has(cell.parent) && !locked(current(), cell) &&
    cell.cell.getAttribute('movable') !== '0' && cell.style.get('movable') !== '0' &&
    !current().parents.has(cell.id);
  const canLabel = (cell) => cell && !locked(current(), cell) && cell.style.get('editable') !== '0' &&
    cell.cell.getAttribute('editable') !== '0' && !cellLabel(cell).long;
  const editorLabel = (cell) => cell ? cellLabel(cell).text.replace(/\r\n?/g, '\n') : '';

  function controls() {
    const cell = selected();
    pages.disabled = pending || state.pages.length === 1;
    for (const node of shapeButtons) node.disabled = pending || !current().layer;
    connectButton.disabled = pending || !canStartConnect;
    connectButton.setAttribute('aria-pressed', String(connecting));
    deleteButton.disabled = pending || !cell || locked(current(), cell) ||
      cell.style.get('deletable') === '0' || cell.cell.getAttribute('deletable') === '0';
    select.disabled = pending || choices.length === 0;
    label.disabled = pending || !canLabel(cell);
    applyButton.disabled = label.disabled || label.value === editorLabel(cell);
  }

  function choose(id) {
    selection = projection.items.has(id) ? id : null;
    outline?.remove();
    const item = projection.items.get(selection);
    outline = item ? highlight(doc, item, drawing.byId.get(selection)) : null;
    select.value = String(choices.indexOf(selection));
    label.value = editorLabel(item?.cell);
    controls();
  }

  function redraw() {
    projection = project(current());
    canStartConnect = Boolean(current().layer && [...projection.items.values()].some((item) => canConnect(item.cell)));
    drawing = draw(doc, projection, { workspace: true, pixels: 2048 });
    Object.assign(drawing.svg.style, { display: 'block', maxWidth: '100%', height: 'auto', touchAction: 'none' });
    drawing.svg.setAttribute('aria-hidden', 'true');
    board.replaceChildren(drawing.svg);
    choices = [];
    select.replaceChildren();
    create('option', select, t.none).value = '-1';
    for (const [id, item] of projection.items) {
      const text = cellLabel(item.cell).text.replace(/\s+/g, ' ').trim().slice(0, 70);
      create('option', select, `${choices.length + 1}. ${text || (item.cell.vertex ? t.node : t.edge)}`).value = String(choices.length);
      choices.push(id);
      drawing.byId.get(id).style.cursor = canMove(item.cell) ? 'move' : 'pointer';
    }
    warnings.textContent = [...projection.warnings].map((kind) => t[kind === 'label' ? 'shortened' : kind]).join(' ');
    choose(selection);
  }

  function cancelDrag() {
    if (!drag) return;
    const { id, pointer, svg, group } = drag;
    drag = null;
    group.removeAttribute('transform');
    if (svg.hasPointerCapture(pointer)) svg.releasePointerCapture(pointer);
    if (selection !== id) choose(id);
  }

  function stopConnecting() {
    connecting = false;
    source = null;
    status.textContent = '';
  }

  function commit(mutate, nextSelection = () => selection) {
    if (pending || destroyed) return;
    cancelDrag();
    stopConnecting();
    pending = true;
    controls();
    work = update(state, current(), mutate, () => !destroyed).catch((error) => {
      if (!destroyed) status.textContent = t[error.message] ?? t.invalid;
      return false;
    }).then((changed) => {
      pending = false;
      work = null;
      if (destroyed) return;
      if (changed) {
        selection = nextSelection();
        redraw();
        onChange?.();
      } else controls();
    });
    return work;
  }

  async function addShape(kind) {
    if (!current().layer) return;
    const rect = board.getBoundingClientRect();
    const point = graphPoint(drawing.svg, rect.left + 32, rect.top + 32) ?? { x: 32, y: 32 };
    const boxes = [...projection.items.values()].map((item) => item.box).filter(Boolean);
    let x;
    let y;
    for (let i = 0; i < 48; i++) {
      x = clamp(point.x + (i % 3) * (W + 30));
      y = clamp(point.y + Math.floor(i / 3) * (H + 26));
      if (!boxes.some((box) => x < box.x + box.w + 6 && x + W + 6 > box.x &&
        y < box.y + box.h + 6 && y + H + 6 > box.y)) break;
    }
    let id;
    await commit((page) => {
      const style = `shape=${kind === 'diamond' ? 'rhombus' : kind};whiteSpace=wrap;html=1;`;
      id = newCell(page, { vertex: '1', value: '', style, parent: page.layer }, { x, y, width: W, height: H });
      return true;
    }, () => id);
  }

  function toggleConnect() {
    if (connecting) stopConnecting();
    else {
      connecting = true;
      source = canConnect(selected()) ? selection : null;
      status.textContent = source ? t.target : t.source;
    }
    controls();
  }

  function activateItem(id) {
    choose(id);
    if (!connecting || !canConnect(selected())) return;
    if (!source) {
      source = id;
      status.textContent = t.target;
      return;
    }
    if (source === id) return;
    const from = source;
    let newId;
    void commit((page) => {
      newId = newCell(page, {
        edge: '1', value: '', style: 'endArrow=classic;html=1;', source: from, target: id, parent: page.layer,
      }, { relative: '1' });
      return true;
    }, () => newId);
  }

  async function removeSelection() {
    if (deleteButton.disabled) return;
    const id = selection;
    if (current().referenced.has(id)) {
      status.textContent = t.blocked;
      return;
    }
    await commit((page) => {
      page.cells.get(id).owner.remove();
      return true;
    }, () => null);
  }

  async function applyLabel() {
    if (applyButton.disabled) return;
    const id = selection;
    const value = label.value;
    if (value.length > MAX_LABEL || BAD_XML_CHAR.test(value)) {
      status.textContent = value.length > MAX_LABEL ? t.limit : t.invalid;
      return;
    }
    await commit((page) => {
      setLabel(page.cells.get(id), value);
      return true;
    });
  }

  pages.addEventListener('change', () => {
    if (pending || !state.pages[Number(pages.value)]) return;
    cancelDrag();
    stopConnecting();
    pageIndex = Number(pages.value);
    selection = null;
    redraw();
    board.scrollTop = 0;
  });
  select.addEventListener('change', () => {
    if (!pending) activateItem(choices[Number(select.value)]);
  });
  label.addEventListener('input', controls);
  label.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void applyLabel();
    }
  });
  board.addEventListener('keydown', (event) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void removeSelection();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelDrag();
      stopConnecting();
      controls();
    }
  });
  board.addEventListener('pointerdown', (event) => {
    if (pending || drag || event.button !== 0) return;
    const group = event.target.closest?.('[data-drawio-cell]');
    const id = group && drawing.byElement.get(group);
    board.focus({ preventScroll: true });
    activateItem(id);
    if (!id || connecting || pending || !canMove(selected())) return;
    const { svg } = drawing;
    const point = graphPoint(svg, event.clientX, event.clientY);
    if (!point) return;
    const { x, y } = projection.items.get(id).box;
    try { svg.setPointerCapture(event.pointerId); } catch { return; }
    drag = { id, pointer: event.pointerId, group, svg, point, x, y, clientX: event.clientX, clientY: event.clientY };
    event.preventDefault();
  });
  board.addEventListener('pointermove', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    const point = graphPoint(drag.svg, event.clientX, event.clientY);
    if (point) {
      const dx = clamp(drag.x + point.x - drag.point.x) - drag.x;
      const dy = clamp(drag.y + point.y - drag.point.y) - drag.y;
      drag.group.setAttribute('transform', `translate(${dx} ${dy})`);
    }
  });
  board.addEventListener('pointerup', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    const { id, svg, point: start, x, y, clientX, clientY } = drag;
    const point = graphPoint(svg, event.clientX, event.clientY);
    cancelDrag();
    if (!point || Math.hypot(event.clientX - clientX, event.clientY - clientY) < 3) return;
    const nx = clamp(x + point.x - start.x);
    const ny = clamp(y + point.y - start.y);
    if (nx === x && ny === y) return;
    void commit((page) => {
      const { geometry } = page.cells.get(id);
      geometry.setAttribute('x', nx);
      geometry.setAttribute('y', ny);
      return true;
    });
  });
  for (const eventName of ['pointercancel', 'lostpointercapture']) {
    board.addEventListener(eventName, (event) => {
      if (drag?.pointer === event.pointerId) cancelDrag();
    });
  }

  redraw();
  host.append(root);
  return {
    serialize: () => work ? work.then(() => state.content) : state.content,
    async export(format) {
      if (work) await work;
      return imageBlob(doc, projection, format);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelDrag();
      root.remove();
    },
  };
}
