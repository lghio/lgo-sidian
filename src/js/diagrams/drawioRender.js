import { base64, children, MAX_COORD, MAX_LABEL } from './drawioModel.js';

const SVG = 'http://www.w3.org/2000/svg';
const WHITE = '#ffffff';
const INK = '#263347';
const DEFAULT_FILL = '#e8effa';
const MAX_DIMENSION = 20_000;
const MAX_POINTS = 64;
const MAX_PAGE_POINTS = 12_000;
const MAX_SVG_BYTES = 4 * 1024 * 1024;

const SHAPES = new Set(['rectangle', 'ellipse', 'rhombus', 'diamond', 'text', 'group']);
const ROUTES = new Set(['none', 'orthogonalEdgeStyle', 'elbowEdgeStyle', 'segmentEdgeStyle']);
const ARROWS = new Set(['none', 'classic', 'block', 'open']);
const STYLE_KEYS = new Set([
  'shape', 'rounded', 'html', 'whiteSpace', 'fillColor', 'strokeColor', 'fontColor',
  'strokeWidth', 'dashed', 'fontSize', 'fontStyle', 'align', 'verticalAlign',
  'edgeStyle', 'elbow', 'exitX', 'exitY', 'entryX', 'entryY', 'startArrow', 'endArrow',
  'startFill', 'endFill', 'locked', 'editable', 'movable', 'deletable', 'connectable',
]);

const attr = (node, key) => node?.getAttribute(key);
const geom = (cell, key) => attr(cell.geometry, key);
const style = (cell, key) => cell.style.get(key);
const center = ({ x, y, w, h }) => ({ x: x + w / 2, y: y + h / 2 });
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const bounded = (value, abs = MAX_COORD) => Number.isFinite(value) && Math.abs(value) <= abs;
// Restrict inputs to numeric literals, not empty strings, hex, CSS, etc.
const number = (str, missing = 0) => str == null ? missing
  : str.length <= 32 && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(str) ? Number(str) : NaN;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const BAD_XML_CHAR = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

function htmlText(value) {
  return value
    .replace(/<br\s*\/?>|<\/(?:div|p|li)\s*>/gi, '\n')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi, (_, entity) => {
      entity = entity.toLowerCase();
      if (entity[0] !== '#') return ENTITIES[entity];
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (code > 0x10FFFF) return '\uFFFD';
      const char = String.fromCodePoint(code);
      return BAD_XML_CHAR.test(char) ? '\uFFFD' : char;
    });
}

export function cellLabel(cell) {
  const raw = cell.valueOwner.getAttribute(cell.valueAttribute) ?? '';
  const html = style(cell, 'html') === '1';
  const sample = raw.slice(0, MAX_LABEL).replace(/[\uD800-\uDFFF]$/u, '\uFFFD');
  return {
    text: html ? htmlText(sample) : sample,
    long: raw.length > MAX_LABEL,
    markup: html && /<[^<>]*>/.test(sample),
  };
}

export function setLabel(cell, text) {
  const value = style(cell, 'html') === '1'
    ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
    : text;
  cell.valueOwner.setAttribute(cell.valueAttribute, value);
}

function color(value, fallback, warnings) {
  if (!value || value === 'default') return fallback;
  if (value === 'none' || /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return value;
  warnings.add('style');
  return fallback;
}

function paint(cell, warnings) {
  const get = (key, fallback) => color(style(cell, key), fallback, warnings);
  const num = (key, low, high, fallback) => {
    const value = number(style(cell, key), fallback);
    if (value >= low && value <= high) return value;
    warnings.add('style');
    return fallback;
  };
  const namedShape = [...cell.style].find(([key, value]) => value === null && SHAPES.has(key))?.[0];
  const requested = style(cell, 'shape') ?? namedShape ?? 'rectangle';
  const shape = SHAPES.has(requested) ? requested : 'rectangle';
  if (cell.styleLimited || !SHAPES.has(requested) ||
      [...cell.style.keys()].some((key) => key !== namedShape && !STYLE_KEYS.has(key))) warnings.add('style');
  const transparent = shape === 'text' || shape === 'group';
  const fontStyle = num('fontStyle', 0, 7, 0);
  const align = style(cell, 'align') ?? 'center';
  const verticalAlign = style(cell, 'verticalAlign') ?? 'middle';
  if (!['left', 'center', 'right'].includes(align) || !['top', 'middle', 'bottom'].includes(verticalAlign)) {
    warnings.add('style');
  }
  return {
    shape, rounded: style(cell, 'rounded') === '1',
    fill: get('fillColor', transparent ? 'none' : DEFAULT_FILL),
    stroke: get('strokeColor', transparent ? 'none' : INK),
    strokeWidth: num('strokeWidth', 0, 8, 1.5),
    dashed: style(cell, 'dashed') === '1',
    font: get('fontColor', INK), fontSize: num('fontSize', 6, 36, 13),
    bold: Boolean(fontStyle & 1), italic: Boolean(fontStyle & 2), underline: Boolean(fontStyle & 4),
    align, verticalAlign,
    wrap: style(cell, 'whiteSpace') === 'wrap',
  };
}

function labelLines(cell, appearance, width, warnings) {
  const label = cellLabel(cell);
  if (label.markup) warnings.add('markup');
  const chars = Array.from(label.text);
  let lines = chars.slice(0, 256).join('').split(/\r\n?|\n/);
  if (appearance.wrap && width) {
    const columns = clamp(Math.floor((width - 8) / (appearance.fontSize * 0.62)), 1, 256);
    lines = lines.flatMap((line) => {
      const units = Array.from(line);
      if (units.length <= columns) return [line];
      const parts = [];
      for (let i = 0; i < units.length; i += columns) parts.push(units.slice(i, i + columns).join(''));
      return parts;
    });
  }
  if (label.long || chars.length > 256 || lines.length > 8) {
    warnings.add('label');
    lines = lines.slice(0, 8);
    lines[lines.length - 1] += '…';
  }
  return lines;
}

function position(page, cell, memo, warnings, depth = 0) {
  if (memo.has(cell.id)) return memo.get(cell.id);
  if (depth >= 64) {
    warnings.add('geometry');
    return null;
  }
  // A temporary null detects cycles; nothing recurses through a repeated ID.
  memo.set(cell.id, null);
  if (attr(cell.cell, 'visible') === '0') return null;
  const parent = page.cells.get(cell.parent);
  let x = 0;
  let y = 0;
  if (cell.parent) {
    const origin = parent && position(page, parent, memo, warnings, depth + 1);
    if (!origin || attr(parent.cell, 'collapsed') === '1' || parent.edge) {
      if (!parent || (origin == null && attr(parent.cell, 'visible') !== '0') || parent.edge) {
        warnings.add('geometry');
      }
      return null;
    }
    ({ x, y } = origin);
  }
  let w = 0;
  let h = 0;
  if (cell.vertex) {
    x += number(geom(cell, 'x'));
    y += number(geom(cell, 'y'));
    w = number(geom(cell, 'width'));
    h = number(geom(cell, 'height'));
    if (!cell.geometry || geom(cell, 'relative') === '1' ||
        !bounded(x) || !bounded(y) || !bounded(w, MAX_DIMENSION) || !bounded(h, MAX_DIMENSION) ||
        w < 0.01 || h < 0.01) {
      warnings.add('geometry');
      return null;
    }
  }
  const box = { x, y, w, h };
  memo.set(cell.id, box);
  return box;
}

function point(element, origin) {
  if (!element) return null;
  const x = origin.x + number(attr(element, 'x'));
  const y = origin.y + number(attr(element, 'y'));
  return bounded(x, MAX_COORD + MAX_DIMENSION) && bounded(y, MAX_COORD + MAX_DIMENSION) ? { x, y } : null;
}

function anchor(edge, item, towards, prefix, warnings) {
  const { box, appearance } = item;
  const axis = prefix === 'exit' ? 'source' : 'target';
  const hasCustom = style(edge, `${prefix}X`) != null || style(edge, `${prefix}Y`) != null;
  if (hasCustom) {
    const x = number(style(edge, `${prefix}X`), 0.5);
    const y = number(style(edge, `${prefix}Y`), 0.5);
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x: box.x + x * box.w, y: box.y + y * box.h };
    warnings.add('style');
  }
  const c = center(box);
  const dx = towards.x - c.x || (towards.y === c.y ? (axis === 'source' ? 1 : -1) : 0);
  const dy = towards.y - c.y;
  const rx = Math.abs(2 * dx / box.w);
  const ry = Math.abs(2 * dy / box.h);
  const length = appearance.shape === 'ellipse' ? Math.hypot(rx, ry)
    : appearance.shape === 'rhombus' || appearance.shape === 'diamond' ? rx + ry : Math.max(rx, ry);
  return { x: c.x + dx / length, y: c.y + dy / length };
}

function route(cell, origin, vertices, budget, warnings) {
  const source = vertices.get(cell.source);
  const target = vertices.get(cell.target);
  const terminalPoints = cell.geometry ? children(cell.geometry, 'mxPoint') : [];
  const terminal = (key) => point(terminalPoints.find((el) => attr(el, 'as') === key), origin);
  const from = source ? center(source.box) : terminal('sourcePoint');
  const to = target ? center(target.box) : terminal('targetPoint');
  if (!from || !to) {
    warnings.add('geometry');
    return null;
  }
  const arrays = cell.geometry ? children(cell.geometry, 'Array') : [];
  const waypoints = arrays.find((el) => attr(el, 'as') === 'points');
  const bends = [];
  if (waypoints) {
    if (waypoints.childElementCount > Math.min(MAX_POINTS, budget.left)) warnings.add('geometry');
    else {
      for (const waypoint of children(waypoints, 'mxPoint')) {
        const next = point(waypoint, origin);
        if (next) bends.push(next);
        else warnings.add('geometry');
      }
      budget.left -= bends.length;
    }
  }
  const edgeStyle = style(cell, 'edgeStyle') ?? 'none';
  if (!ROUTES.has(edgeStyle) || style(cell, 'rounded') === '1') warnings.add('style');
  if (!bends.length && source && source === target) {
    const { x, y, w, h } = source.box;
    bends.push({ x: x + w + 24, y: from.y }, { x: x + w + 24, y: y - 24 }, { x: from.x, y: y - 24 });
  } else if (!bends.length && (edgeStyle === 'orthogonalEdgeStyle' || edgeStyle === 'elbowEdgeStyle')) {
    warnings.add('style'); // Local bends do not implement draw.io's obstacle router.
    if (style(cell, 'elbow') === 'vertical') {
      const y = (from.y + to.y) / 2;
      bends.push({ x: from.x, y }, { x: to.x, y });
    } else {
      const x = (from.x + to.x) / 2;
      bends.push({ x, y: from.y }, { x, y: to.y });
    }
  }
  const different = (a, b) => a.x !== b.x || a.y !== b.y;
  const sourceDirection = bends.find((bend) => different(bend, from)) ?? to;
  const targetDirection = bends.findLast((bend) => different(bend, to)) ?? from;
  const points = [
    source ? anchor(cell, source, sourceDirection, 'exit', warnings) : from,
    ...bends,
    target ? anchor(cell, target, targetDirection, 'entry', warnings) : to,
  ];
  return points.filter(({ x, y }, i) => !i || x !== points[i - 1].x || y !== points[i - 1].y);
}

function midpoint(points) {
  let total = 0;
  const lengths = [];
  for (let i = 1; i < points.length; i++) {
    const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    lengths.push(len);
    total += len;
  }
  let half = total / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (half <= lengths[i]) {
      const a = points[i];
      const b = points[i + 1];
      const t = half / lengths[i];
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    }
    half -= lengths[i];
  }
  return points[0];
}

function arrow(cell, key, fallback, warnings) {
  const value = style(cell, `${key}Arrow`) ?? fallback;
  if (!ARROWS.has(value)) {
    warnings.add('style');
    return { type: fallback, fill: true };
  }
  return { type: value, fill: style(cell, `${key}Fill`) !== '0' };
}

function labelPosition(item) {
  const { appearance: a, box, points } = item;
  if (!box) return { ...midpoint(points), anchor: 'middle' };
  const c = center(box);
  return {
    x: a.align === 'left' ? box.x + 5 : a.align === 'right' ? box.x + box.w - 5 : c.x,
    y: a.verticalAlign === 'top' ? box.y + a.fontSize * 0.6 + 3
      : a.verticalAlign === 'bottom' ? box.y + box.h - a.fontSize * 0.6 - 3 : c.y,
    anchor: a.align === 'left' ? 'start' : a.align === 'right' ? 'end' : 'middle',
  };
}

export function project(page) {
  const warnings = new Set();
  if (page.unknown || page.model.childElementCount > 1) warnings.add('data');
  const vertices = new Map();
  const memo = new Map();
  const items = new Map();
  const edges = [];
  const budget = { left: MAX_PAGE_POINTS };
  for (const cell of page.cells.values()) {
    if (!cell.vertex) continue;
    const box = position(page, cell, memo, warnings);
    if (!box) continue;
    if (children(cell.geometry, 'mxPoint').length) warnings.add('geometry');
    const appearance = paint(cell, warnings);
    const item = { cell, box, appearance, lines: labelLines(cell, appearance, box.w, warnings) };
    vertices.set(cell.id, item);
    items.set(cell.id, item);
  }
  for (const cell of page.cells.values()) {
    if (!cell.edge || cell.vertex) continue;
    const origin = position(page, cell, memo, warnings);
    if (!origin) continue;
    const points = route(cell, origin, vertices, budget, warnings);
    if (!points || points.length < 2) {
      warnings.add('geometry');
      continue;
    }
    const appearance = paint(cell, warnings);
    if (number(geom(cell, 'x')) !== 0 || number(geom(cell, 'y')) !== 0 ||
        (cell.geometry && children(cell.geometry, 'mxPoint').some((el) => attr(el, 'as') === 'offset'))) {
      warnings.add('geometry');
    }
    const item = {
      cell, points, appearance, lines: labelLines(cell, appearance, 0, warnings),
      start: arrow(cell, 'start', 'none', warnings), end: arrow(cell, 'end', 'classic', warnings),
    };
    edges.push(item);
    items.set(cell.id, item);
  }
  // Put connectors over group backgrounds but behind other vertices; they
  // remain selectable when a group fills the surrounding space.
  const vertexItems = [...vertices.values()];
  const order = [
    ...vertexItems.filter(({ appearance }) => appearance.shape === 'group'),
    ...edges,
    ...vertexItems.filter(({ appearance }) => appearance.shape !== 'group'),
  ];
  return { items, order, warnings, background: color(attr(page.model, 'background'), WHITE, warnings) };
}

function extents(order, workspace) {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  const include = (x, y) => {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  };
  for (const item of order) {
    if (item.box) {
      const { x, y, w, h } = item.box;
      include(x, y);
      include(x + w, y + h);
    } else {
      for (const { x, y } of item.points) include(x, y);
    }
    if (item.lines.some(Boolean)) {
      const { x, y, anchor: alignment } = labelPosition(item);
      const { fontSize } = item.appearance;
      const w = Math.max(...item.lines.map((line) => Array.from(line).length)) * fontSize * 1.15;
      const h = item.lines.length * fontSize * 1.25;
      include(x - (alignment === 'start' ? 0 : alignment === 'end' ? w : w / 2), y - h);
      include(x + (alignment === 'end' ? 0 : alignment === 'start' ? w : w / 2), y + h);
    }
  }
  if (!order.length) return { x: 0, y: 0, w: workspace ? 640 : 320, h: workspace ? 380 : 200 };
  const padding = workspace ? 56 : 20;
  const x = workspace ? Math.min(0, left - padding) : left - padding;
  const y = workspace ? Math.min(0, top - padding) : top - padding;
  return {
    x, y, w: Math.max(workspace ? 640 : 1, right + padding - x),
    h: Math.max(workspace ? 380 : 1, bottom + padding - y),
  };
}

function element(doc, name, attrs = {}) {
  // All element/attribute names come from this module. Imported colors are
  // allowlisted and imported strings only ever become text nodes.
  const node = doc.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

const coordinate = (n) => String(Math.round(n * 1000) / 1000);
const pointList = (points) => points.map(({ x, y }) => `${coordinate(x)},${coordinate(y)}`).join(' ');

function arrowElement(doc, tip, previous, arrow, appearance) {
  const dx = tip.x - previous.x;
  const dy = tip.y - previous.y;
  const length = Math.hypot(dx, dy);
  const size = 7 + appearance.strokeWidth * 0.6;
  const ux = dx / length;
  const uy = dy / length;
  const a = { x: tip.x - ux * size - uy * size / 2, y: tip.y - uy * size + ux * size / 2 };
  const b = { x: tip.x - ux * size + uy * size / 2, y: tip.y - uy * size - ux * size / 2 };
  const notch = { x: tip.x - ux * size * 0.62, y: tip.y - uy * size * 0.62 };
  const open = arrow.type === 'open';
  return element(doc, open ? 'polyline' : 'polygon', {
    points: pointList(arrow.type === 'classic' ? [a, tip, b, notch] : [a, tip, b]),
    fill: open || !arrow.fill ? 'none' : appearance.stroke,
    stroke: appearance.stroke, 'stroke-width': appearance.strokeWidth,
    'stroke-linejoin': 'round',
  });
}

function shape(doc, { x, y, w, h }, appearance, attrs) {
  if (appearance.shape === 'ellipse') {
    return element(doc, 'ellipse', { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, ...attrs });
  }
  if (appearance.shape === 'rhombus' || appearance.shape === 'diamond') {
    return element(doc, 'polygon', {
      points: pointList([{ x: x + w / 2, y }, { x: x + w, y: y + h / 2 },
        { x: x + w / 2, y: y + h }, { x, y: y + h / 2 }]), ...attrs,
    });
  }
  return element(doc, 'rect', {
    x, y, width: w, height: h, rx: appearance.rounded ? Math.min(12, w / 4, h / 4) : 0, ...attrs,
  });
}

function drawItem(doc, item, workspace) {
  const group = element(doc, 'g');
  const { appearance: a, box, points, lines, start, end } = item;
  const stroke = { stroke: a.stroke, 'stroke-width': a.strokeWidth };
  if (a.dashed) stroke['stroke-dasharray'] = '5 4';
  if (box) {
    group.append(shape(doc, box, a, { fill: a.fill, ...stroke, ...(workspace && { 'pointer-events': 'all' }) }));
  } else {
    const coordinates = pointList(points);
    if (workspace) group.append(element(doc, 'polyline', {
      points: coordinates, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(12, a.strokeWidth),
    }));
    group.append(element(doc, 'polyline', {
      points: coordinates, fill: 'none', ...stroke, 'stroke-linejoin': 'round',
    }));
    if (start.type !== 'none') group.append(arrowElement(doc, points[0], points[1], start, a));
    if (end.type !== 'none') group.append(arrowElement(doc, points.at(-1), points.at(-2), end, a));
  }

  if (lines.some(Boolean)) {
    const { x, y, anchor: alignment } = labelPosition(item);
    const text = element(doc, 'text', {
      fill: a.font, 'font-family': 'sans-serif', 'font-size': a.fontSize,
      'font-weight': a.bold ? 'bold' : 'normal', 'font-style': a.italic ? 'italic' : 'normal',
      'text-decoration': a.underline ? 'underline' : 'none', 'text-anchor': alignment,
      'pointer-events': 'none',
    });
    text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    for (let i = 0; i < lines.length; i++) {
      const offset = !box || a.verticalAlign === 'middle' ? i - (lines.length - 1) / 2
        : a.verticalAlign === 'bottom' ? i - lines.length + 1 : i;
      const line = element(doc, 'tspan', { x, y: y + (offset * 1.25 + 0.35) * a.fontSize });
      line.textContent = lines[i];
      text.append(line);
    }
    group.append(text);
  }
  return group;
}

export function draw(doc, projection, { workspace = false, pixels = 2048 } = {}) {
  const { x, y, w, h } = extents(projection.order, workspace);
  const scale = Math.min(1, pixels / Math.max(w, h));
  const width = Math.max(1, Math.ceil(w * scale));
  const height = Math.max(1, Math.ceil(h * scale));
  const svg = element(doc, 'svg', { width, height, viewBox: [x, y, w, h].map(coordinate).join(' ') });
  svg.append(element(doc, 'rect', { x, y, width: w, height: h, fill: projection.background }));
  const byId = new Map();
  const byElement = new WeakMap();
  for (const item of projection.order) {
    const group = drawItem(doc, item, workspace);
    svg.append(group);
    if (workspace) {
      group.setAttribute('data-drawio-cell', item.box ? 'vertex' : 'edge');
      byId.set(item.cell.id, group);
      byElement.set(group, item.cell.id);
    }
  }
  return { svg, byId, byElement, width, height };
}

export function highlight(doc, item, group) {
  const attrs = {
    stroke: '#2357c8', 'stroke-width': 2, 'stroke-dasharray': '4 3', fill: 'none', 'pointer-events': 'none',
  };
  const outline = item.box ? shape(doc, item.box, item.appearance, attrs)
    : element(doc, 'polyline', { points: pointList(item.points), ...attrs });
  group.append(outline);
  return outline;
}

export async function imageBlob(doc, projection, format, pixels) {
  if (format !== 'png' && format !== 'svg') throw new Error('invalid');
  const { svg, width, height } = draw(doc, projection, { pixels });
  const source = new XMLSerializer().serializeToString(svg);
  const bytes = new TextEncoder().encode(source);
  if (bytes.length > MAX_SVG_BYTES) throw new Error('limit');
  if (format === 'svg') return new Blob([source], { type: 'image/svg+xml' });
  const image = doc.createElement('img');
  // The project's CSP permits data: images, not blob: images. Only the static
  // primitives above enter this URI; no imported XML is ever decoded as SVG.
  image.src = `data:image/svg+xml;base64,${base64(bytes)}`;
  await image.decode();
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('unsupported');
  ctx.drawImage(image, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('invalid')), 'image/png');
  });
}
