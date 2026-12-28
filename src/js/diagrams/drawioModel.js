// The detached XML documents are the source of truth. The cell index does not
// round-trip through a graph library, or rebuild imported cells on save.
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_EXPANDED = 4 * MAX_BYTES;
const MAX_NODES = 60_000;
const MAX_PAGES = 64;
const MAX_CELLS = 2_000;
export const MAX_COORD = 100_000;
export const MAX_LABEL = 2_048;
const MAX_STYLE = 16_384;

const encoder = new TextEncoder();
const size = (text) => encoder.encode(text).byteLength;
const invalid = () => new Error('invalid');
const limit = () => new Error('limit');
const is = (el, name) => el?.nodeName === name && el.namespaceURI == null;
export const children = (el, name) => Array.from(el.children).filter((child) => is(child, name));

export const EMPTY = '<mxfile compressed="false"><diagram id="page-1" name="Page 1"><mxGraphModel grid="1" gridSize="10" page="1" pageScale="1" pageWidth="850" pageHeight="1100"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

function parseXml(xml) {
  // Do not let the XML parser see any markup declarations (including external
  // or internal DTDs). Comments, CDATA and PIs are not declarations.
  let tokens = 0;
  for (let at = xml.indexOf('<'); at !== -1; at = xml.indexOf('<', at + 1)) {
    if (++tokens > MAX_NODES * 2) throw limit();
    const end = xml.startsWith('<!--', at) ? '-->'
      : xml.startsWith('<![CDATA[', at) ? ']]>'
        : xml.startsWith('<?', at) ? '?>' : null;
    if (end) {
      const next = xml.indexOf(end, at + (end === '-->' ? 4 : end === ']]>' ? 9 : 2));
      if (next === -1) throw invalid();
      at = next + end.length - 1;
    } else if (xml.startsWith('<!', at)) {
      throw invalid();
    }
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (!doc.documentElement || doc.doctype ||
      doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length) {
    throw invalid();
  }
  return doc;
}

function countTree(node, depth = 0) {
  if (depth > 64) throw limit();
  let count = 1 + (node.attributes?.length ?? 0);
  for (let child = node.firstChild; child; child = child.nextSibling) {
    count += countTree(child, depth + 1);
    if (count > MAX_NODES) throw limit();
  }
  return count;
}

// Feed small pieces so a highly compressed input cannot hand the native
// transform megabytes of compressed data ahead of the read-side quota.
async function transformBytes(bytes, transform, max) {
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) {
        controller.close();
        return;
      }
      const end = Math.min(offset + 1024, bytes.length);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
  const reader = stream.pipeThrough(transform).getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) {
      void reader.cancel().catch(() => {});
      throw limit();
    }
    chunks.push(value);
  }
  const result = new Uint8Array(length);
  offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function rawStream(Type) {
  // Older engines may support gzip/deflate but not raw DEFLATE. Do not try
  // zlib-wrapped DEFLATE or send the data elsewhere as a fallback.
  try { return new Type('deflate-raw'); } catch { throw new Error('unsupported'); }
}

async function inflate(payload, max) {
  const stream = rawStream(globalThis.DecompressionStream);
  try {
    const binary = atob(payload.replace(/[ \t\r\n]/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const data = await transformBytes(bytes, stream, max * 3);
    // diagrams.net applies encodeURIComponent before raw DEFLATE.
    return decodeURIComponent(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch (error) {
    if (error.message === 'limit') throw error;
    throw invalid();
  }
}

export function base64(bytes) {
  const pieces = [];
  for (let i = 0; i < bytes.length; i += 16_384) {
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 16_384)));
  }
  return btoa(pieces.join(''));
}

export async function deflate(xml) {
  const stream = rawStream(globalThis.CompressionStream);
  const bytes = encoder.encode(encodeURIComponent(xml));
  return base64(await transformBytes(bytes, stream, MAX_BYTES));
}

function styleOf(raw) {
  const result = new Map();
  for (const part of raw.slice(0, MAX_STYLE).split(';')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq === -1) result.set(part, null);
    else result.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return result;
}

function index(model) {
  if (!is(model, 'mxGraphModel')) throw invalid();
  const roots = children(model, 'root');
  if (roots.length !== 1) throw invalid();
  const [root] = roots;
  const cells = new Map();
  const referenced = new Set();
  const parents = new Set();
  let unknown = false;
  for (const owner of root.children) {
    const candidates = is(owner, 'mxCell') ? [owner] : children(owner, 'mxCell');
    if (!candidates.length) {
      unknown = true;
      continue;
    }
    if (candidates.length > 1) throw invalid();
    const [cell] = candidates;
    const id = owner.getAttribute('id') || cell.getAttribute('id');
    if (!id || cells.has(id)) throw invalid();
    if (cells.size >= MAX_CELLS) throw limit();
    const parent = cell.getAttribute('parent');
    const source = cell.getAttribute('source');
    const target = cell.getAttribute('target');
    const geometry = children(cell, 'mxGeometry').find((el) => el.getAttribute('as') === 'geometry');
    const rawStyle = cell.getAttribute('style') ?? '';
    const vertex = cell.getAttribute('vertex') === '1';
    const edge = cell.getAttribute('edge') === '1';
    if (vertex && edge) throw invalid();
    if (parent) parents.add(parent);
    for (const ref of [parent, source, target]) if (ref) referenced.add(ref);
    cells.set(id, {
      id, owner, cell, valueOwner: is(owner, 'mxCell') ? cell : owner,
      valueAttribute: is(owner, 'mxCell') ? 'value' : 'label',
      geometry, parent, source, target, style: styleOf(rawStyle),
      styleLimited: rawStyle.length > MAX_STYLE, vertex, edge,
    });
  }
  const graphRoots = [...cells.values()].filter((cell) => !cell.parent && !cell.vertex && !cell.edge);
  if (graphRoots.length !== 1) throw invalid();
  const layers = [...cells.values()].filter((cell) => cell.parent === graphRoots[0].id && !cell.vertex && !cell.edge);
  if (!layers.length) throw invalid();
  const containerIsEditable = ({ cell, style, styleLimited }) =>
    !styleLimited && cell.getAttribute('visible') !== '0' && cell.getAttribute('collapsed') !== '1' &&
    cell.getAttribute('locked') !== '1' && style.get('locked') !== '1';
  return {
    model, root, cells, referenced, parents, unknown,
    layers: new Set(layers.map(({ id }) => id)),
    layer: containerIsEditable(graphRoots[0]) ? layers.find(containerIsEditable)?.id : undefined,
  };
}

function payloadText(diagram) {
  return Array.from(diagram.childNodes)
    .filter((node) => (node.nodeType === 3 || node.nodeType === 4) && node.data.trim());
}

export async function read(content, { maxBytes = MAX_BYTES } = {}) {
  if (typeof content !== 'string') throw invalid();
  if (content.length > maxBytes || size(content) > maxBytes) throw limit();
  if (!content.trim()) throw invalid();
  const doc = parseXml(content);
  let nodes = countTree(doc);
  const root = doc.documentElement;
  if (is(root, 'mxGraphModel')) {
    return { doc, nodes, expanded: 0, content, pages: [{ ...index(root), mode: 'raw', modelNodes: countTree(root) }] };
  }
  if (!is(root, 'mxfile')) throw invalid();
  const diagrams = children(root, 'diagram');
  if (!diagrams.length) throw invalid();
  if (diagrams.length > MAX_PAGES) throw limit();

  const pages = [];
  let expanded = 0;
  for (const diagram of diagrams) {
    const models = children(diagram, 'mxGraphModel');
    if (models.length > 1) throw invalid();
    let model = models[0];
    let mode = 'inline';
    let bytes = 0;
    if (!model) {
      const payload = payloadText(diagram).map((node) => node.data).join('').trim();
      if (!payload) throw invalid();
      const max = Math.min(MAX_BYTES, MAX_EXPANDED - expanded);
      if (max <= 0) throw limit();
      mode = payload.startsWith('<') ? 'escaped' : 'compressed';
      const xml = mode === 'escaped' ? payload : await inflate(payload, max);
      bytes = size(xml);
      expanded += bytes;
      if (bytes > max) throw limit();
      model = parseXml(xml).documentElement;
    }
    const modelNodes = countTree(mode === 'inline' ? model : model.ownerDocument);
    if (mode !== 'inline') nodes += modelNodes;
    if (nodes > MAX_NODES) throw limit();
    pages.push({ ...index(model), diagram, mode, modelNodes, bytes });
  }
  return { doc, nodes, expanded, content, pages };
}

// Stage changes on a page clone. Nothing becomes serializable (or notifies the
// parent) until both its graph and the final file fit the same import budgets.
export async function update(state, page, mutate, isActive) {
  const detached = page.mode === 'compressed' || page.mode === 'escaped';
  const clone = detached ? page.model.ownerDocument.cloneNode(true) : page.model.cloneNode(true);
  const model = detached ? clone.documentElement : clone;
  if (!mutate(index(model))) return false;
  const next = index(model);
  const modelNodes = countTree(clone, page.mode === 'inline' ? 3 : detached ? 0 : 1);
  const nodes = state.nodes - page.modelNodes + modelNodes;
  if (nodes > MAX_NODES) throw limit();
  const serialize = (node) => new XMLSerializer().serializeToString(node);
  const xml = detached ? serialize(clone) : '';
  const bytes = detached ? size(xml) : 0;
  const expanded = state.expanded - (page.bytes ?? 0) + bytes;
  if (bytes > MAX_BYTES || expanded > MAX_EXPANDED) throw limit();
  const payload = page.mode === 'compressed' ? await deflate(xml) : xml;
  if (!isActive()) return false;

  let undo;
  if (detached) {
    const old = payloadText(page.diagram);
    const original = old.map((node) => node.data);
    // Use a normal text node even if the old payload used CDATA. The new
    // escaped XML may contain a CDATA terminator of its own.
    const replacement = state.doc.createTextNode(payload);
    old[0].replaceWith(replacement);
    for (const node of old.slice(1)) node.data = '';
    undo = () => {
      replacement.replaceWith(old[0]);
      old.forEach((node, i) => { node.data = original[i]; });
    };
  } else {
    page.model.replaceWith(next.model);
    undo = () => next.model.replaceWith(page.model);
  }
  try {
    const content = serialize(state.doc);
    if (size(content) > MAX_BYTES) throw limit();
    Object.assign(page, next, { modelNodes, bytes });
    Object.assign(state, { nodes, expanded, content });
    return true;
  } catch (error) {
    undo();
    throw error;
  }
}

export function newCell(page, attributes, geometry) {
  let i = page.cells.size;
  // Also avoid IDs mentioned by orphan references; a new cell should not
  // silently attach to previously dangling connectors.
  while (page.cells.has(`lgo-${i}`) || page.referenced.has(`lgo-${i}`)) i++;
  const doc = page.root.ownerDocument;
  const cell = doc.createElement('mxCell');
  cell.setAttribute('id', `lgo-${i}`);
  for (const [key, value] of Object.entries(attributes)) cell.setAttribute(key, value);
  const geo = doc.createElement('mxGeometry');
  for (const [key, value] of Object.entries(geometry)) geo.setAttribute(key, value);
  geo.setAttribute('as', 'geometry');
  cell.append(geo);
  page.root.append(cell);
  return cell.getAttribute('id');
}
