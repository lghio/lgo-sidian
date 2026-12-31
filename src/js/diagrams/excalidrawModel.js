import { MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';

const MAX_COORD = 100_000;
const MAX_ELEMENTS = 1600;
const TYPES = new Set(['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'image', 'frame']);
const FILES = new Set(['image/png', 'image/jpeg']);
const RASTER_PREFIX = /^data:image\/(?:png|jpeg);base64,[a-z0-9+/]+={0,2}$/i;
const record = (val) => val && typeof val === 'object' && !Array.isArray(val);
const id = (val) => typeof val === 'string' && /^[\w-]{1,96}$/.test(val) && !(val in Object.prototype);
const num = (val, fallback = 0, min = -MAX_COORD, max = MAX_COORD) =>
  Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;
const text = (val, max = 4096) => typeof val === 'string' ? val.slice(0, max) : '';
const choice = (val, choices, fallback) => choices.includes(val) ? val : fallback;
export const color = (val, fallback) => typeof val === 'string' &&
  /^(?:#[a-f\d]{3,8}|transparent)$/i.test(val) ? val : fallback;
// Only vault wiki links are kept on elements: never URLs or scripts.
export const wikiLink = (val) => typeof val === 'string' && /^\[\[[^\[\]\r\n]{1,1000}\]\]$/.test(val.trim())
  ? val.trim() : null;

function pair(value, fallback = [0, 0], min, max) {
  return Array.isArray(value) && value.length === 2 ? value.map((v) => num(v, 0, min, max)) : fallback;
}

function dimensions(data, mime) {
  try {
    if (mime === 'image/png') {
      const bytes = Uint8Array.from(atob(data.slice(0, 32)), (c) => c.charCodeAt(0));
      if (bytes.length < 24) return null;
      const view = new DataView(bytes.buffer);
      if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
          view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
      return [view.getUint32(16), view.getUint32(20)];
    }
    const raw = atob(data);
    if (raw.charCodeAt(0) !== 0xff || raw.charCodeAt(1) !== 0xd8) return null;
    const u16 = (i) => raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1);
    for (let i = 2; i + 8 < raw.length;) {
      if (raw.charCodeAt(i++) !== 0xff) return null;
      while (raw.charCodeAt(i) === 0xff) i++;
      const marker = raw.charCodeAt(i++);
      if ([0xc0, 0xc1, 0xc2].includes(marker)) return [u16(i + 5), u16(i + 3)];
      const length = u16(i);
      if (!Number.isFinite(length) || length < 2 || marker === 0xda) return null;
      i += length;
    }
  } catch { /* Bad base64. */ }
  return null;
}

export function localRaster(val, mime) {
  if (!FILES.has(mime) || typeof val !== 'string' || val.length > MAX_DIAGRAM_BYTES ||
      !val.startsWith(`data:${mime};base64,`) || !RASTER_PREFIX.test(val)) return null;
  const [w, h] = dimensions(val.slice(val.indexOf(',') + 1), mime) || [];
  return w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= 8_000_000 ? [w, h] : null;
}

function rasterFiles(raw) {
  const files = Object.create(null);
  let pixels = 0;
  if (record(raw)) for (const [key, val] of Object.entries(raw).slice(0, 64)) {
    if (!id(key) || !record(val)) continue;
    const dims = localRaster(val.dataURL, val.mimeType);
    if (!dims || pixels + dims[0] * dims[1] > 16_000_000) continue;
    pixels += dims[0] * dims[1];
    files[key] = { id: key, mimeType: val.mimeType, dataURL: val.dataURL, created: num(val.created, 0, 0, 1e15) };
  }
  return files;
}

function binding(value) {
  if (!record(value) || !id(value.elementId)) return null;
  const result = { elementId: value.elementId, focus: num(value.focus, 0, -1, 1), gap: num(value.gap, 0, 0, 2000) };
  if (Array.isArray(value.fixedPoint)) result.fixedPoint = pair(value.fixedPoint, [0.5, 0.5], -2, 2);
  return result;
}

const arrowheads = [null, 'arrow', 'bar', 'circle', 'circle_outline', 'triangle', 'triangle_outline',
  'diamond', 'diamond_outline', 'crowfoot_one', 'crowfoot_many', 'crowfoot_one_or_many'];

function toElement(raw, files, budget, wikiLinks = false) {
  if (!record(raw) || !id(raw.id) || !TYPES.has(raw.type)) return null;
  const { type } = raw;
  if (type === 'image' && (!id(raw.fileId) || !files[raw.fileId])) return null;
  if (Array.isArray(raw.points)) {
    budget.points += raw.points.length;
    if (budget.points > 50_000) throw new Error('limit');
  }
  const el = {
    id: raw.id, type, x: num(raw.x), y: num(raw.y),
    width: num(raw.width), height: num(raw.height), angle: num(raw.angle, 0, -1000, 1000),
    strokeColor: color(raw.strokeColor, '#1e1e1e'), backgroundColor: color(raw.backgroundColor, 'transparent'),
    fillStyle: choice(raw.fillStyle, ['solid', 'hachure', 'cross-hatch', 'zigzag'], 'hachure'),
    strokeWidth: num(raw.strokeWidth, 1, 0, 64),
    strokeStyle: choice(raw.strokeStyle, ['solid', 'dashed', 'dotted'], 'solid'),
    roughness: num(raw.roughness, 1, 0, 5), opacity: num(raw.opacity, 100, 0, 100),
    roundness: record(raw.roundness) && [1, 2, 3].includes(raw.roundness.type)
      ? { type: raw.roundness.type, value: num(raw.roundness.value, 32, 0, 1000) } : null,
    seed: num(raw.seed, 1, 0, 0x7fffffff), version: num(raw.version, 1, 1, 0x7fffffff),
    versionNonce: num(raw.versionNonce, 1, 0, 0x7fffffff),
    updated: num(raw.updated, 0, 0, 1e15), isDeleted: raw.isDeleted === true, locked: raw.locked === true,
    index: typeof raw.index === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(raw.index) ? raw.index : null,
    groupIds: Array.isArray(raw.groupIds) ? raw.groupIds.slice(0, 32).filter(id) : [],
    frameId: id(raw.frameId) ? raw.frameId : null,
    boundElements: Array.isArray(raw.boundElements)
      ? raw.boundElements.slice(0, MAX_ELEMENTS).filter((entry) => record(entry) &&
        id(entry.id) && ['arrow', 'text'].includes(entry.type)).map(({ id, type }) => ({ id, type })) : null,
    link: wikiLinks ? wikiLink(raw.link) : null,
  };
  if (type === 'text') Object.assign(el, {
    text: text(raw.text), originalText: text(raw.originalText ?? raw.text),
    fontFamily: Number.isInteger(raw.fontFamily) && raw.fontFamily >= 1 && raw.fontFamily <= 10 ? raw.fontFamily : 1,
    fontSize: num(raw.fontSize, 20, 1, 512), lineHeight: num(raw.lineHeight, 1.25, 0.25, 8),
    textAlign: choice(raw.textAlign, ['left', 'center', 'right'], 'left'),
    verticalAlign: choice(raw.verticalAlign, ['top', 'middle', 'bottom'], 'top'),
    containerId: id(raw.containerId) ? raw.containerId : null,
    autoResize: raw.autoResize !== false,
  });
  if (['line', 'arrow', 'freedraw'].includes(type)) {
    el.points = Array.isArray(raw.points) && raw.points.length ? raw.points.map((p) => pair(p)) : [[0, 0]];
  }
  if (type === 'line' || type === 'arrow') Object.assign(el, {
    startBinding: binding(raw.startBinding), endBinding: binding(raw.endBinding),
    startArrowhead: choice(raw.startArrowhead, arrowheads, null),
    endArrowhead: choice(raw.endArrowhead, arrowheads, type === 'arrow' ? 'arrow' : null),
    elbowed: raw.elbowed === true,
    fixedSegments: Array.isArray(raw.fixedSegments) ? raw.fixedSegments.slice(0, 128)
      .filter((s) => record(s) && Number.isInteger(s.index) && s.index > 0 && s.index < el.points.length)
      .map((s) => ({ index: s.index, start: pair(s.start), end: pair(s.end) })) : null,
  });
  if (type === 'freedraw') Object.assign(el, {
    pressures: Array.isArray(raw.pressures) ? raw.pressures.slice(0, el.points.length).map((n) => num(n, 0.5, 0, 1)) : [],
    simulatePressure: raw.simulatePressure !== false,
  });
  if (type === 'frame') el.name = text(raw.name, 120);
  if (type === 'image') Object.assign(el, {
    fileId: raw.fileId, status: 'saved',
    scale: pair(raw.scale, [1, 1]).map((n) => n < 0 ? -1 : 1),
    crop: record(raw.crop) ? Object.fromEntries(['x', 'y', 'width', 'height', 'naturalWidth', 'naturalHeight']
      .map((key) => [key, num(raw.crop[key], 0, 0, 4096)])) : null,
  });
  return el;
}

export function safeAppState(raw) {
  return {
    viewBackgroundColor: color(raw?.viewBackgroundColor, '#ffffff'),
    gridSize: Number.isInteger(raw?.gridSize) ? num(raw.gridSize, 20, 1, 128) : 20,
    gridModeEnabled: raw?.gridModeEnabled === true,
  };
}

/**
 * `options.files`: extra scene files (vault images of a Markdown drawing) that are
 * not part of `content`; `options.wikiLinks`: keep `[[...]]` element links.
 */
export function readScene(content, options = {}) {
  if (typeof content !== 'string') throw new Error('invalid');
  if (utf8Length(content) > MAX_DIAGRAM_BYTES) throw new Error('limit');
  let raw;
  try { raw = JSON.parse(content); }
  catch { throw new Error('invalid'); }
  if (raw?.type !== 'excalidraw' || !Array.isArray(raw.elements) ||
      !raw.elements.every((element) => record(element) && typeof element.type === 'string')) throw new Error('invalid');
  if (raw.elements.length > MAX_ELEMENTS) throw new Error('limit');
  const files = rasterFiles(options.files ? { ...(record(raw.files) ? raw.files : {}), ...options.files } : raw.files);
  const wikiLinks = options.wikiLinks === true;
  const budget = { points: 0 };
  const seen = new Set();
  const originals = new Map();
  const omitted = [];
  const elements = [];
  for (const original of raw.elements) {
    // Check the complete scene, not only the types supported by this SDK.
    if (typeof original.id === 'string') {
      if (seen.has(original.id)) throw new Error('invalid');
      seen.add(original.id);
    }
    const el = toElement(original, files, budget, wikiLinks);
    if (el) { originals.set(el.id, original); elements.push(el); }
    else omitted.push(original);
  }
  return { raw, originals, omitted, elements, files, wikiLinks, appState: safeAppState(raw.appState) };
}

export const elementRevision = (el) => JSON.stringify([el.id, el.version, el.versionNonce, el.isDeleted, el.index]);

export function mergeScene(scene, serialized, baseline = new Map()) {
  const buckets = new Map();
  let anchor;
  for (const original of scene.raw.elements.slice().reverse()) {
    if (scene.originals.has(original.id)) anchor = original.id;
    else {
      if (!buckets.has(anchor)) buckets.set(anchor, []);
      buckets.get(anchor).unshift(original);
    }
  }
  const elements = [];
  for (const element of serialized.elements) {
    if (buckets.has(element.id)) {
      elements.push(...buckets.get(element.id));
      buckets.delete(element.id);
    }
    const original = scene.originals.get(element.id);
    // An unrelated edit must not persist the render-safety projection
    // (clamped coordinates, labels, etc.) over untouched native data.
    if (original && baseline.get(element.id) === elementRevision(element)) {
      elements.push(original);
      continue;
    }
    const merged = { ...original, ...element,
      link: scene.wikiLinks ? wikiLink(element.link) : original?.link ?? null };
    // The Obsidian plugin rebuilds text from `rawText`: keep it in sync with an edit.
    if (typeof original?.rawText === 'string' && element.type === 'text') merged.rawText = element.originalText ?? element.text;
    elements.push(merged);
  }
  for (const bucket of buckets.values()) elements.push(...bucket);
  return JSON.stringify({
    ...scene.raw, ...serialized, source: scene.raw.source || 'lgo-sidian', elements,
    appState: { ...scene.raw.appState, ...safeAppState(serialized.appState) },
    files: { ...scene.raw.files, ...serialized.files },
  });
}
