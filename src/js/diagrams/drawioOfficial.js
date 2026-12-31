import { EMPTY, read } from './drawioModel.js';
import { imageBlob, project } from './drawioRender.js';
import { mergeDrawioSnapshot, readSnapshot } from './drawioRoundTrip.js';
import { isDarkTheme } from '../theme.js';

export const empty = () => EMPTY;
export async function validate(content) { await prepare(content); }
export async function preview(content) {
  const { pages } = await read(content);
  return imageBlob(document, project(pages[0]), 'png');
}

const ENTRY = '/drawio/v33.0.9/frame.html';
const TIMEOUT = 15_000;
const MAX_MESSAGE = 13 * 1024 * 1024;

function checkParents(cells) {
  const depth = new Map();
  for (const cell of cells.values()) {
    const chain = new Set();
    let next = cell;
    for (; next && !depth.has(next.id); next = cells.get(next.parent)) {
      if (chain.has(next.id) || chain.size >= 64) throw new Error('invalid');
      chain.add(next.id);
    }
    let count = depth.get(next?.id) ?? 0;
    for (const id of [...chain].reverse()) {
      if (++count > 64) throw new Error('invalid');
      depth.set(id, count);
    }
  }
}

// The vendor gets a bounded, DTD-free XML model, never a URL, document
// descriptor or compressed input it would independently have to inflate.
async function prepare(content) {
  const original = await read(content);
  for (const page of original.pages) checkParents(page.cells);
  let data = original.doc.documentElement.cloneNode(true);
  if (data.nodeName === 'mxGraphModel') {
    const file = data.ownerDocument.createElement('mxfile');
    const diagram = data.ownerDocument.createElement('diagram');
    diagram.setAttribute('id', 'lgo-original');
    diagram.append(data);
    file.append(diagram);
    data = file;
  }
  if (data.nodeName === 'mxfile') {
    const pages = [...data.children].filter((node) => node.nodeName === 'diagram');
    const ids = new Set(pages.map((page) => page.getAttribute('id')).filter(Boolean));
    if (ids.size !== pages.filter((page) => page.getAttribute('id')).length) throw new Error('invalid');
    pages.forEach((diagram, i) => {
      if (!diagram.getAttribute('id')) {
        let id = String(i);
        while (ids.has(id)) id = `lgo-${id}`;
        ids.add(id);
        diagram.setAttribute('id', id);
      }
      original.pages[i].id = diagram.getAttribute('id');
      diagram.replaceChildren(original.pages[i].model.cloneNode(true));
    });
    data.setAttribute('compressed', 'false');
  }
  return { original, xml: new XMLSerializer().serializeToString(data) };
}

export function isEditorPort(event, source, id) {
  return event.source === source && event.origin === 'null' &&
    event.data?.type === 'lgo-drawio-port' && event.data.id === id && event.ports.length === 1;
}

export async function mount(host, { content, lang, dark = isDarkTheme(), onChange, onSave, signal }) {
  const prepared = await prepare(content);
  signal?.throwIfAborted();
  const frame = host.ownerDocument.createElement('iframe');
  frame.className = 'drawio-frame';
  frame.title = 'draw.io';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.referrerPolicy = 'no-referrer';
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  // Display-only dark mode (urlParams.dark); the diagram XML is not modified.
  frame.src = `${ENTRY}?id=${id}&lang=${lang === 'fr' ? 'fr' : 'en'}&dark=${dark ? 1 : 0}`;
  const win = frame.ownerDocument.defaultView;
  let port, started = false, loaded = false, pending, sequence = 0, destroyed = false;
  let baseline;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const timer = setTimeout(() => rejectReady(new Error('drawio_runtime')), TIMEOUT);

  function send(message) { port.postMessage(JSON.stringify(message)); }

  function dispatch({ data }) {
    if (destroyed || typeof data !== 'string' || data.length > MAX_MESSAGE) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    switch (message?.event) {
      case 'init':
        if (started) return;
        started = true;
        send({ action: 'load', xml: prepared.xml, autosave: 1, noSaveBtn: 1, noExitBtn: 1 });
        break;
      case 'load':
        if (!started || loaded) return;
        loaded = true;
        resolveReady();
        break;
      case 'lgo-error':
        rejectReady(new Error('drawio_runtime'));
        break;
      case 'autosave':
        if (loaded && typeof message.xml === 'string') onChange?.();
        break;
      case 'lgo-save':
        if (baseline) onSave?.();
        break;
      case 'export':
        if (pending && message.format === 'xml' && message.message?.lgoRequest === pending.id) {
          const request = pending;
          pending = null;
          clearTimeout(request.timer);
          if (typeof message.xml === 'string') {
            request.resolve({ xml: message.xml, page: Number.isSafeInteger(message.currentPage) ? message.currentPage : 0 });
          }
          else request.reject(new Error('invalid'));
        }
        break;
    }
  }

  function connect(event) {
    if (port || !isEditorPort(event, frame.contentWindow, id)) return;
    win.removeEventListener('message', connect);
    port = event.ports[0];
    port.onmessage = dispatch;
  }

  function snapshot() {
    if (destroyed || !loaded || pending) return Promise.reject(new Error('drawio_runtime'));
    return new Promise((resolve, reject) => {
      const request = ++sequence;
      const timer = setTimeout(() => {
        pending = null;
        reject(new Error('drawio_runtime'));
      }, TIMEOUT);
      pending = { id: request, timer, resolve, reject };
      send({ action: 'export', format: 'xml', lgoRequest: request });
    });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    rejectReady(new Error('drawio_runtime'));
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('drawio_runtime'));
      pending = null;
    }
    signal?.removeEventListener('abort', destroy);
    win.removeEventListener('message', connect);
    port?.close();
    frame.remove();
  }

  win.addEventListener('message', connect);
  signal?.addEventListener('abort', destroy, { once: true });
  host.append(frame);
  try {
    await ready;
    baseline = await readSnapshot((await snapshot()).xml);
    if (baseline.pages.length !== prepared.original.pages.length ||
        baseline.pages.some((page, i) => page.diagram?.getAttribute('id') !== prepared.original.pages[i].id)) {
      throw new Error('invalid');
    }
    clearTimeout(timer);
  } catch (error) {
    destroy();
    throw error;
  }

  async function currentSnapshot() {
    const { xml, page } = await snapshot();
    return { content: await mergeDrawioSnapshot(prepared.original, baseline, xml), page };
  }

  return {
    focus: () => frame.focus(),
    destroy,
    async serialize() { return (await currentSnapshot()).content; },
    async export(format) {
      const { content, page } = await currentSnapshot();
      const { pages } = await read(content);
      return imageBlob(host.ownerDocument, project(pages[page] ?? pages[0]), format);
    },
  };
}
