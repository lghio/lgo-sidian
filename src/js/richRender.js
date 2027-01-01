// Rendu Mermaid (SVG) et KaTeX dans la Lecture, le Split et le Live Preview.
// Les bibliothèques, embarquées localement par Vite, ne sont importées qu'à la
// première formule ou au premier diagramme visible (aucun CDN, aucun réseau).
// Le rendu est paresseux (IntersectionObserver) et mis en cache par source + thème.
// Une erreur de syntaxe affiche un court message et la source, sans exception.

import { getLanguage, t } from './i18n.js';
import { isDarkTheme, THEME_CHANGE_EVENT } from './theme.js';
import { createLru, mermaidTheme, shortErrorMessage } from './richContent.js';
import { highlightCodeBlocks } from './codeHighlight.js';

const mathCache = createLru(500);
const mermaidCache = createLru(48);
const jobs = new WeakMap(); // élément → { kind, source, display, onResize }
const pendingByRoot = new WeakMap();
let observer;
let katexPromise;
let mermaidPromise;
let mermaidQueue = Promise.resolve();
let mermaidConfigured = '';
let mermaidSeq = 0;
let themeListener = false;

function loadKatex() {
  katexPromise ??= Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css'),
  ]).then(([module]) => module.default ?? module)
    .catch((error) => { katexPromise = undefined; throw error; });
  return katexPromise;
}

function loadMermaid() {
  mermaidPromise ??= import('mermaid')
    .then((module) => module.default ?? module)
    .catch((error) => { mermaidPromise = undefined; throw error; });
  return mermaidPromise;
}

function errorBox(el, kind, error, source) {
  const doc = el.ownerDocument;
  const block = kind === 'mermaid';
  const box = doc.createElement(block ? 'div' : 'span');
  box.className = `rich-error ${kind === 'mermaid' ? 'mermaid-error' : 'math-error'}`;
  box.setAttribute('role', 'note');
  const message = doc.createElement(block ? 'div' : 'span');
  message.className = 'rich-error-message';
  const detail = shortErrorMessage(error);
  const sep = getLanguage() === 'en' ? ': ' : ' : ';
  message.textContent = `${t(kind === 'mermaid' ? 'mermaidError' : 'mathError')}${detail ? `${sep}${detail}` : ''}`;
  const code = doc.createElement(block ? 'pre' : 'code');
  code.className = 'rich-error-source';
  code.textContent = source;
  box.append(message, code);
  el.replaceChildren(box);
}

async function renderMath(el, job) {
  const key = `${job.display ? 'D' : 'I'}\u0000${job.source}`;
  let html = mathCache.get(key);
  if (html === undefined) {
    const katex = await loadKatex();
    try {
      html = katex.renderToString(job.source, {
        displayMode: job.display,
        throwOnError: true,
        strict: 'ignore',
        trust: false,
        output: 'htmlAndMathml',
      });
    } catch (error) {
      html = { error };
    }
    mathCache.set(key, html);
  }
  if (typeof html === 'string') {
    el.innerHTML = html; // Sortie KaTeX (trust: false) : aucun lien ni HTML utilisateur.
    el.classList.remove('rich-pending');
  } else {
    errorBox(el, 'math', html.error, job.source);
    el.classList.remove('rich-pending');
  }
}

function configureMermaid(mermaid, theme) {
  if (mermaidConfigured === theme) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme,
    suppressErrorRendering: true,
  });
  mermaidConfigured = theme;
}

function renderMermaidSvg(source, theme) {
  const run = mermaidQueue.then(async () => {
    const mermaid = await loadMermaid();
    configureMermaid(mermaid, theme);
    const id = `lgo-mermaid-${++mermaidSeq}`;
    try {
      const { svg } = await mermaid.render(id, source);
      return { svg };
    } catch (error) {
      return { error };
    } finally {
      // Mermaid laisse parfois son conteneur de mesure en cas d'erreur.
      globalThis.document?.getElementById(`d${id}`)?.remove();
      globalThis.document?.getElementById(id)?.remove();
    }
  });
  mermaidQueue = run.catch(() => {});
  return run;
}

/**
 * Vignette de la vue « Diagrammes » : même file séquentielle (un rendu à la fois),
 * même cache et même thème que la Lecture. Renvoie le SVG assaini ou null.
 */
export async function renderMermaidThumbnail(source) {
  const theme = mermaidTheme(isDarkTheme());
  const key = `${theme}\u0000${source}`;
  let result = mermaidCache.get(key);
  if (!result) {
    result = await renderMermaidSvg(source, theme);
    mermaidCache.set(key, result);
  }
  return result.svg ?? null;
}

async function renderMermaid(el, job) {
  const theme = mermaidTheme(isDarkTheme());
  const key = `${theme}\u0000${job.source}`;
  let result = mermaidCache.get(key);
  if (!result) {
    result = await renderMermaidSvg(job.source, theme);
    mermaidCache.set(key, result);
  }
  if (result.svg) {
    el.innerHTML = result.svg; // SVG assaini par Mermaid (securityLevel: 'strict').
    el.dataset.mermaidTheme = theme;
  } else {
    errorBox(el, 'mermaid', result.error, job.source);
  }
  el.classList.remove('rich-pending');
  ensureThemeListener(el.ownerDocument);
}

async function renderJob(el) {
  const job = jobs.get(el);
  if (!job) return;
  try {
    if (job.kind === 'math') await renderMath(el, job);
    else await renderMermaid(el, job);
  } catch (error) {
    // Chargement de la bibliothèque impossible : message, jamais d'exception.
    errorBox(el, job.kind, error, job.source);
    el.classList.remove('rich-pending');
  }
  job.onResize?.();
}

function ensureThemeListener(doc) {
  if (themeListener || !doc) return;
  themeListener = true;
  doc.addEventListener(THEME_CHANGE_EVENT, () => {
    for (const el of doc.querySelectorAll('.mermaid-block[data-mermaid-theme]')) {
      if (jobs.has(el) && el.dataset.mermaidTheme !== mermaidTheme(isDarkTheme())) void renderJob(el);
    }
  });
}

function getObserver() {
  if (observer !== undefined) return observer;
  observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        void renderJob(entry.target);
      }
    }, { rootMargin: '400px 0px' })
    : null;
  return observer;
}

/** Rendu immédiat si la source est déjà en cache (aperçu Split re-rendu à la saisie). */
function renderCached(el, job) {
  if (job.kind === 'math') {
    const html = mathCache.get(`${job.display ? 'D' : 'I'}\u0000${job.source}`);
    if (typeof html !== 'string') return false;
    el.innerHTML = html;
    return true;
  }
  const theme = mermaidTheme(isDarkTheme());
  const result = mermaidCache.get(`${theme}\u0000${job.source}`);
  if (!result?.svg) return false;
  el.innerHTML = result.svg;
  el.dataset.mermaidTheme = theme;
  ensureThemeListener(el.ownerDocument);
  return true;
}

/** Programme le rendu de `el` quand il approche de la zone visible. */
export function scheduleRich(el, job) {
  jobs.set(el, job);
  if (renderCached(el, job)) return;
  el.classList.add('rich-pending');
  const io = getObserver();
  if (io) io.observe(el);
  else void renderJob(el);
}

/** Libère un élément (widget CodeMirror détruit). */
export function releaseRich(el) {
  if (!el) return;
  observer?.unobserve(el);
  for (const child of el.querySelectorAll?.('.rich-pending') ?? []) observer?.unobserve(child);
}

/**
 * Remplace dans `root` (HTML du renderer Rust) les `span[data-math-style]` et
 * `pre > code.language-mermaid` par leurs rendus. Sans formule ni diagramme,
 * aucune bibliothèque n'est chargée.
 */
export function hydrateRich(root, onResize) {
  void highlightCodeBlocks(root);
  // Les anciens éléments en attente d'un aperçu remplacé ne sont plus observés.
  for (const el of pendingByRoot.get(root) ?? []) if (!el.isConnected) observer?.unobserve(el);
  const pending = [];
  for (const code of root.querySelectorAll('pre > code.language-mermaid')) {
    const pre = code.parentElement;
    const host = root.ownerDocument.createElement('div');
    host.className = 'mermaid-block';
    host.textContent = t('mermaidLoading');
    pre.replaceWith(host);
    scheduleRich(host, { kind: 'mermaid', source: code.textContent.replace(/\n$/, ''), onResize });
    pending.push(host);
  }
  for (const span of root.querySelectorAll('span[data-math-style]:not(.math-rendered)')) {
    const display = span.dataset.mathStyle === 'display';
    span.classList.add('math-rendered', display ? 'math-display' : 'math-inline');
    scheduleRich(span, { kind: 'math', source: span.textContent.trim(), display, onResize });
    pending.push(span);
  }
  pendingByRoot.set(root, pending);
  return pending.length;
}
