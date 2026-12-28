import { children, deflate, read } from './drawioModel.js';
import { MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';

const xml = (node) => new XMLSerializer().serializeToString(node);
const runtimeLimit = 10 * 1024 * 1024; // expanded XML only, never written to the vault

function elements(node) {
  const counts = new Map();
  return new Map([...node.children].map((child) => {
    const identity = child.getAttribute('id') || child.getAttribute('as');
    const prefix = JSON.stringify([child.nodeName, identity]);
    const index = counts.get(prefix) ?? 0;
    counts.set(prefix, index + 1);
    return [`${prefix}:${index}`, child];
  }));
}

function applyAttributes(target, before, after) {
  for (const key of new Set([...before.getAttributeNames(), ...after.getAttributeNames()])) {
    if (before.nodeName === 'mxGraphModel' && (key === 'dx' || key === 'dy')) continue;
    const value = after.getAttribute(key);
    if (value === before.getAttribute(key)) continue;
    if (value === null) target.removeAttribute(key);
    else target.setAttribute(key, value);
  }
}

// Apply only the edits observable between two serializations by the same
// runtime. The original is the base, not the vendor's normalized export.
// In particular, comments, custom metadata and unknown children omitted by
// the vendor survive even on a modified page.
function applyDelta(target, before, after) {
  applyAttributes(target, before, after);
  const directText = (node) => [...node.childNodes].filter((n) => n.nodeType === 3 || n.nodeType === 4);
  const text = (node) => directText(node).map((n) => n.data).join('').trim();
  if (text(before) !== text(after)) {
    for (const node of directText(target)) node.remove();
    for (const node of directText(after)) target.append(node.cloneNode(true));
  }
  const base = elements(before), edited = elements(after), current = elements(target);
  for (const [key, old] of base) {
    const node = current.get(key), next = edited.get(key);
    if (!next) node?.remove();
    else if (node) applyDelta(node, old, next);
    else if (xml(old) !== xml(next)) current.set(key, next.cloneNode(true));
  }
  for (const [key, node] of edited) {
    if (!base.has(key)) current.set(key, node.cloneNode(true));
  }
  const oldOrder = [...base.keys()].filter((key) => edited.has(key));
  const newOrder = [...edited.keys()].filter((key) => base.has(key));
  const reordered = oldOrder.join('\0') !== newOrder.join('\0');
  let following = null;
  for (const key of [...edited.keys()].reverse()) {
    const child = current.get(key);
    if (!child) continue;
    if (!child.parentNode || reordered) target.insertBefore(child, following);
    following = child;
  }
}

export const readSnapshot = (data) => read(data, { maxBytes: runtimeLimit });

export async function mergeDrawioSnapshot(original, baseline, snapshot) {
  const next = await readSnapshot(snapshot);
  const doc = original.doc.cloneNode(true);
  const root = doc.documentElement;
  const beforeRoot = baseline.doc.documentElement;
  const afterRoot = next.doc.documentElement;
  if (root.nodeName === 'mxGraphModel' && afterRoot.nodeName === 'mxfile') {
    const id = original.pages[0].id;
    const page = next.pages.find(({ diagram }) => diagram.getAttribute('id') === id);
    if (page) applyDelta(root, baseline.pages[0].model, page.model);
    if (next.pages.length !== 1 || !page ||
        page.diagram.getAttribute('name') !== baseline.pages[0].diagram.getAttribute('name')) {
      const file = afterRoot.cloneNode(false);
      root.replaceWith(file);
      for (const item of next.pages) {
        const node = item.diagram.cloneNode(false);
        node.append(item === page ? root : item.model.cloneNode(true));
        file.append(node);
      }
    }
  } else if (root.nodeName === 'mxfile' && beforeRoot.nodeName === 'mxfile' && afterRoot.nodeName === 'mxfile') {
    const id = (page) => page.diagram.getAttribute('id');
    const byId = new Map(baseline.pages.map((page) => [id(page), page]));
    const diagrams = children(root, 'diagram');
    const saved = new Map(original.pages.map((page, i) => [page.id, { page, node: diagrams[i] }]));
    const compressed = original.pages.some((page) => page.mode === 'compressed');
    applyAttributes(root, beforeRoot, afterRoot);
    const remaining = new Set(next.pages.map(id));
    if (remaining.has(null) || remaining.size !== next.pages.length) throw new Error('invalid');
    for (const [key, { node }] of saved) {
      if (!remaining.has(key)) node.remove();
    }
    const orderChanged = original.pages.map((page) => page.id).filter((key) => remaining.has(key)).join('\0') !==
      next.pages.map(id).filter((key) => saved.has(key)).join('\0');
    let following = null;
    for (const current of [...next.pages].reverse()) {
      const key = id(current);
      const prior = saved.get(key);
      let node = prior?.node;
      if (prior) {
        const before = byId.get(key);
        if (!before) throw new Error('invalid');
        applyAttributes(node, before.diagram, current.diagram);
        const merged = prior.page.model.cloneNode(true);
        applyDelta(merged, before.model, current.model);
        if (xml(merged) !== xml(prior.page.model)) {
          if (prior.page.mode === 'inline') children(node, 'mxGraphModel')[0].replaceWith(merged);
          else {
            const payload = prior.page.mode === 'compressed' ? await deflate(xml(merged)) : xml(merged);
            const text = [...node.childNodes].filter((n) => (n.nodeType === 3 || n.nodeType === 4) && n.data.trim());
            text[0].replaceWith(doc.createTextNode(payload));
            for (const part of text.slice(1)) part.remove();
          }
        }
      } else {
        node = current.diagram.cloneNode(false);
        if (compressed) {
          node.textContent = await deflate(xml(current.model));
        } else node.append(current.model.cloneNode(true));
      }
      if (orderChanged || !node.parentNode) root.insertBefore(node, following);
      following = node;
    }
  } else throw new Error('invalid');
  const serialized = xml(doc);
  if (serialized === xml(original.doc)) return original.content;
  if (utf8Length(serialized) > MAX_DIAGRAM_BYTES) throw new Error('limit');
  await read(serialized);
  return serialized;
}
