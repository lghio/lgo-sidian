import React from 'react';
import { createRoot } from 'react-dom/client';
import '@excalidraw/excalidraw/index.css';
import { readScene, mergeScene, safeAppState, localRaster, elementRevision, wikiLink } from './excalidrawModel.js';
import { t } from '../i18n.js';
import { isDarkTheme, THEME_CHANGE_EVENT } from '../theme.js';

function sdk() {
  window.EXCALIDRAW_ASSET_PATH = new URL('/excalidraw-assets/', window.location.href).href;
  return import('@excalidraw/excalidraw');
}

export function empty() {
  return JSON.stringify({ type: 'excalidraw', version: 2, source: 'lgo-sidian', elements: [], appState: {}, files: {} });
}

export function validate(content) {
  readScene(content);
}

function solidExportState(appState) {
  return { ...safeAppState(appState), exportBackground: true, exportWithDarkMode: false, exportEmbedScene: false };
}

const SVG = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line',
  'text', 'tspan', 'defs', 'title', 'desc', 'clipPath', 'mask', 'image', 'symbol', 'use']);
const SVG_ATTRS = new Set(['id', 'version', 'viewBox', 'preserveAspectRatio', 'width', 'height',
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'opacity',
  'transform', 'clip-path', 'clip-rule', 'mask', 'font-family', 'font-size', 'font-style',
  'font-weight', 'text-anchor', 'dominant-baseline', 'direction', 'dx', 'dy', 'xml:space']);
const LOCAL_FRAGMENT = /^#[\w-]+$/;
const LOCAL_PAINT = /^url\(#[\w-]+\)$/;
const COLOR = /^(#(?:\d|[a-f]){3,8}|transparent|none|white|black|rgb[a]?\([\d.% ,]+\))$/i;

function inertSvg(svg) {
  for (const node of [svg, ...svg.querySelectorAll('*')]) {
    if (node !== svg && (node.namespaceURI !== SVG || !SVG_TAGS.has(node.localName))) {
      node.remove();
      continue;
    }
    for (const attr of [...node.attributes]) {
      const { name, value, localName } = attr;
      if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/') {
        if (node === svg) continue;
      } else if (localName === 'href') {
        if (node.localName === 'use' && LOCAL_FRAGMENT.test(value)) continue;
        if (node.localName === 'image' && localRaster(value, value.startsWith('data:image/png;')
          ? 'image/png' : 'image/jpeg')) continue;
      } else if (SVG_ATTRS.has(name)) {
        if (['fill', 'stroke'].includes(name) && !COLOR.test(value) && !LOCAL_PAINT.test(value)) {
          node.removeAttributeNode(attr);
          continue;
        }
        if (['mask', 'clip-path'].includes(name) && !LOCAL_PAINT.test(value)) {
          node.removeAttributeNode(attr);
          continue;
        }
        continue;
      }
      node.removeAttributeNode(attr);
    }
  }
  return new XMLSerializer().serializeToString(svg);
}

async function makeExport(scene, format, maxSize) {
  const { exportToCanvas, exportToSvg } = await sdk();
  const elements = scene.elements.filter((el) => !el.isDeleted);
  const opts = { elements, files: scene.files, appState: solidExportState(scene.appState) };
  if (format === 'svg') {
    const svg = elements.length
      ? await exportToSvg({ ...opts, renderEmbeddables: false, skipInliningFonts: true, reuseImages: false })
      : document.createElementNS(SVG, 'svg');
    if (!elements.length) {
      svg.setAttribute('width', '320');
      svg.setAttribute('height', '200');
      const rect = document.createElementNS(SVG, 'rect');
      rect.setAttribute('width', '320');
      rect.setAttribute('height', '200');
      rect.setAttribute('fill', opts.appState.viewBackgroundColor);
      svg.append(rect);
    }
    return new Blob([inertSvg(svg)], { type: 'image/svg+xml' });
  }
  let canvas;
  if (elements.length) {
    canvas = await exportToCanvas({ ...opts, maxWidthOrHeight: maxSize });
  } else {
    canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.appState.viewBackgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => blob ? resolve(blob) : reject(new Error('invalid')), 'image/png'));
}

export function preview(content, options) {
  return makeExport(readScene(content, options), 'png', 960);
}

const el = React.createElement;

class EditorBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? el('p', { role: 'alert' }, t('diagramUnavailable')) : this.props.children; }
}

export async function mount(host, { content, lang = 'fr', dark = isDarkTheme(), onChange, signal,
  readOptions, onLinkOpen, acceptDrop, onDrop }) {
  const scene = readScene(content, readOptions);
  const { Excalidraw, MainMenu, serializeAsJSON, viewportCoordsToSceneCoords, convertToExcalidrawElements } = await sdk();
  signal?.throwIfAborted();
  const wrapper = host.ownerDocument.createElement('div');
  wrapper.className = 'excalidraw-host';
  let api;
  // Keep the upstream secondary import and link handlers away from untrusted
  // content. The application owns file intake, export and persistence; only
  // vault paths dragged from the explorer (`acceptDrop`) and `[[wiki]]` links
  // (`onLinkOpen`) are handed back to it.
  const abort = new AbortController();
  for (const event of ['dragover', 'drop', 'click', 'auxclick', 'paste']) {
    wrapper.addEventListener(event, (e) => {
      if ((event === 'click' || event === 'auxclick') && !e.target.closest('a')) return;
      if (event === 'paste' && e.target.closest('textarea,input,[contenteditable="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (event === 'click' || event === 'auxclick') {
        const link = wikiLink(e.target.closest('a').textContent);
        if (link) onLinkOpen?.(link, e);
        return;
      }
      const payload = (event === 'dragover' || event === 'drop') && acceptDrop?.(e.dataTransfer);
      if (event === 'dragover' && payload) e.dataTransfer.dropEffect = 'copy';
      if (event === 'drop' && payload && api) void dropped(payload, e);
    }, { capture: true, signal: abort.signal });
  }
  async function dropped(payload, event) {
    const point = viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, api.getAppState());
    const result = await onDrop(payload, point);
    if (!result || abort.signal.aborted) return;
    if (result.files?.length) api.addFiles(result.files);
    const added = convertToExcalidrawElements(result.elements, { regenerateIds: true });
    api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), ...added] });
  }
  host.append(wrapper);
  const root = createRoot(wrapper);
  let state;
  let baseline;
  let fingerprint;
  let dirty = false;
  let ready;
  let fail;
  const initialized = new Promise((resolve, reject) => { ready = resolve; fail = reject; });
  const timer = setTimeout(() => fail(new Error('invalid')), 8000);
  const cancel = () => {
    fail(signal.reason);
    destroy();
  };
  const destroy = () => {
    if (abort.signal.aborted) return;
    signal?.removeEventListener('abort', cancel);
    abort.abort();
    root.unmount();
    wrapper.remove();
  };
  signal?.addEventListener('abort', cancel, { once: true });

  // The UI theme is a display prop only: safeAppState never persists it.
  const render = (isDark) => root.render(el(EditorBoundary, { onFailure: () => fail(new Error('invalid')) },
    el(Excalidraw, {
      langCode: lang === 'en' ? 'en' : 'fr-FR',
      theme: isDark ? 'dark' : 'light',
      initialData: { elements: scene.elements, appState: scene.appState, files: scene.files, scrollToContent: true },
      detectScroll: true,
      handleKeyboardGlobally: false,
      aiEnabled: false,
      validateEmbeddable: () => false,
      excalidrawAPI: (instance) => { api = instance; },
      onLinkOpen: (element, event) => {
        event.preventDefault();
        const link = wikiLink(element.link);
        if (link) onLinkOpen?.(link, event.detail?.nativeEvent ?? event);
      },
      onPaste: () => false,
      UIOptions: { canvasActions: { export: false, loadScene: false, saveToActiveFile: false, saveAsImage: false },
        tools: { image: false } },
      onChange(elements, appState, files) {
        if (appState.isLoading) return;
        state = { elements, appState, files };
        const revisions = elements.map(elementRevision);
        if (!baseline) baseline = new Map(elements.map((element, i) => [element.id, revisions[i]]));
        const next = JSON.stringify([revisions, safeAppState(appState)]);
        if (fingerprint !== undefined && next !== fingerprint) {
          dirty = true;
          onChange?.();
        }
        fingerprint = next;
        ready();
      },
    }, el(MainMenu, null, el(MainMenu.DefaultItems.ClearCanvas)))));
  render(dark);
  host.ownerDocument.addEventListener(THEME_CHANGE_EVENT, (e) => render(Boolean(e.detail?.dark)), { signal: abort.signal });
  try { await initialized; signal?.throwIfAborted(); }
  catch (error) { destroy(); throw error; }
  finally { clearTimeout(timer); }
  const serialize = () => dirty
    ? mergeScene(scene, JSON.parse(serializeAsJSON(state.elements, state.appState, state.files, 'local')), baseline)
    : content;
  return {
    serialize,
    // The live state already went through the SDK; it may hold vault images
    // that are not part of the serialized size budget.
    export: (format) => makeExport(state ?? scene, format, 2048),
    destroy,
  };
}
