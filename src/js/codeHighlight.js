import { LanguageDescription, LanguageSupport, StreamLanguage, syntaxTree } from '@codemirror/language';
import { Decoration, MatchDecorator, ViewPlugin } from '@codemirror/view';
import { highlightCode, styleTags, tagHighlighter, tags } from '@lezer/highlight';

// Python built-ins colored like Obsidian (Prism `builtin`): the Lezer grammar tags them as plain names.
export const PYTHON_BUILTINS = new Set(`abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod
  compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash
  help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow
  print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip
  __import__`.split(/\s+/));
const BUILTIN_SOURCE = `(?<![\\w.])(?:${[...PYTHON_BUILTINS].join('|')})(?![\\w])`;

// Decorators (`@name`, `@pkg.name`) and type hints are plain names in the grammar.
const pythonExtraTags = styleTags({
  'Decorator/VariableName Decorator/PropertyName': tags.annotation,
  'TypeDef/VariableName': tags.typeName,
});

async function loadPython() {
  const { python } = await import('@codemirror/lang-python');
  const base = python();
  return new LanguageSupport(base.language.configure({ props: [pythonExtraTags] }), base.support);
}

// Fenced code languages (Obsidian-like aliases), loaded on first use only.
export const codeLanguages = [
  LanguageDescription.of({
    name: 'Python',
    alias: ['py', 'python3', 'py3'],
    extensions: ['py', 'pyw'],
    load: loadPython,
  }),
  LanguageDescription.of({
    name: 'PowerShell',
    alias: ['ps1', 'ps', 'pwsh', 'posh', 'psm1'],
    extensions: ['ps1', 'psm1', 'psd1'],
    load: () => import('@codemirror/legacy-modes/mode/powershell')
      .then(({ powerShell }) => new LanguageSupport(StreamLanguage.define({
        ...powerShell,
        // `$name` tokens: colored like Obsidian, unlike plain Python identifiers.
        token: (stream, state) => {
          const style = powerShell.token(stream, state);
          return style === 'variable' ? 'psVariable' : style;
        },
        tokenTable: { psVariable: tags.special(tags.variableName) },
      }))),
  }),
];

/** Same `hl-*` classes in the editor and in Reading; colors come from the theme (`--syntax-*`). */
export const codeHighlighter = tagHighlighter([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.operatorKeyword], class: 'hl-keyword' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: 'hl-string' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: 'hl-comment' },
  { tag: [tags.number, tags.bool, tags.atom, tags.null, tags.self], class: 'hl-constant' },
  { tag: [tags.function(tags.variableName), tags.function(tags.definition(tags.variableName)), tags.standard(tags.variableName)], class: 'hl-function' },
  { tag: [tags.className, tags.typeName, tags.definition(tags.className)], class: 'hl-type' },
  { tag: tags.special(tags.variableName), class: 'hl-variable' },
  { tag: [tags.meta, tags.annotation], class: 'hl-meta' },
]);

export function findCodeLanguage(info) {
  const name = String(info ?? '').trim().split(/\s/)[0];
  return name ? LanguageDescription.matchLanguageName(codeLanguages, name, false) : null;
}

/** Splits a highlighted chunk so Python built-ins get `hl-builtin` (calls included, like Obsidian). */
function refineChunk(languageName, chunk, classes) {
  if (languageName !== 'Python') return [[chunk, classes]];
  if (classes) return [[chunk, classes === 'hl-function' && PYTHON_BUILTINS.has(chunk) ? 'hl-builtin' : classes]];
  const out = [];
  let last = 0;
  for (const match of chunk.matchAll(new RegExp(BUILTIN_SOURCE, 'g'))) {
    if (match.index > last) out.push([chunk.slice(last, match.index), '']);
    out.push([match[0], 'hl-builtin']);
    last = match.index + match[0].length;
  }
  if (last < chunk.length) out.push([chunk.slice(last), '']);
  return out;
}

/**
 * Pure highlighting: `[[text, classes], …]` segments (`'\n'` for line breaks) for a loaded
 * language. Shared by Reading, Live Preview widgets and the HTML export.
 */
export function highlightSegments(text, support, languageName = '') {
  const segments = [];
  highlightCode(text, support.language.parser.parse(text), codeHighlighter, (chunk, classes) => {
    for (const segment of refineChunk(languageName, chunk, classes)) segments.push(segment);
  }, () => segments.push(['\n', '']));
  return segments;
}

/** `language-xxx` class of a fence info string, or '' (first word, safe characters only). */
export function codeLanguageClass(info) {
  const name = String(info ?? '').trim().split(/\s/)[0];
  return /^[\w+#.-]{1,40}$/.test(name) ? `language-${name}` : '';
}

/**
 * Highlights rendered `pre > code.language-*` blocks of a supported language in place.
 * Only text nodes and class names are produced: no HTML parsing, CSP-safe.
 * `detached: true` also processes nodes outside the document (HTML export).
 */
export async function highlightCodeBlocks(root, { detached = false } = {}) {
  const jobs = [];
  for (const code of root.querySelectorAll('pre > code[class*="language-"]:not(.hl-done)')) {
    const lang = /(?:^|\s)language-(\S+)/.exec(String(code.className ?? ''))?.[1];
    const description = findCodeLanguage(lang);
    if (!description) continue;
    code.classList.add('hl-done');
    jobs.push(description.load().then((support) => {
      if (!detached && !code.isConnected) return;
      const doc = code.ownerDocument;
      const fragment = doc.createDocumentFragment();
      for (const [chunk, classes] of highlightSegments(code.textContent, support, description.name)) {
        if (!classes) { fragment.append(chunk); continue; }
        const span = doc.createElement('span');
        span.className = classes;
        span.textContent = chunk;
        fragment.append(span);
      }
      code.replaceChildren(fragment);
    }).catch(() => code.classList.remove('hl-done')));
  }
  await Promise.all(jobs);
}

/** `hl-*` class → theme variable; inlined for the clipboard where the app CSS is absent. */
export const EXPORT_SYNTAX_VARS = Object.freeze({
  'hl-keyword': '--syntax-keyword', 'hl-string': '--syntax-string', 'hl-comment': '--syntax-comment',
  'hl-constant': '--syntax-constant', 'hl-function': '--syntax-function', 'hl-type': '--syntax-type',
  'hl-variable': '--syntax-variable', 'hl-meta': '--syntax-meta', 'hl-builtin': '--syntax-builtin',
});

/** Inline `style` for a span's classes, from a resolver of CSS variables (pure). */
export function exportStyleFor(classes, resolveVar) {
  const cls = String(classes ?? '').split(/\s+/).reverse().find((name) => EXPORT_SYNTAX_VARS[name]);
  if (!cls) return '';
  const color = String(resolveVar(EXPORT_SYNTAX_VARS[cls]) ?? '').trim();
  if (!/^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$/i.test(color)) return '';
  return `color: ${color}${cls === 'hl-comment' ? '; font-style: italic' : ''}`;
}

/**
 * Copy as HTML: highlights supported code blocks of renderer HTML and inlines the active
 * theme colors. The HTML comes from the same safe Rust renderer; `<template>` runs nothing.
 */
export async function highlightHtmlForExport(html, doc = globalThis.document) {
  if (typeof html !== 'string' || !doc?.createElement || !html.includes('language-')) return html;
  try {
    const template = doc.createElement('template');
    template.innerHTML = html;
    await highlightCodeBlocks(template.content, { detached: true });
    const styles = doc.defaultView?.getComputedStyle?.(doc.documentElement);
    const resolveVar = (name) => styles?.getPropertyValue(name);
    for (const span of template.content.querySelectorAll('code.hl-done span[class]')) {
      const style = exportStyleFor(span.className, resolveVar);
      if (style) span.setAttribute('style', style);
    }
    return template.innerHTML;
  } catch {
    return html; // Colors are a bonus: never fail the copy for them.
  }
}

const builtinMark = Decoration.mark({ class: 'hl-builtin' });
const builtinMatcher = new MatchDecorator({
  regexp: new RegExp(BUILTIN_SOURCE, 'g'),
  decorate(add, from, to, _match, view) {
    let node = syntaxTree(view.state).resolveInner(from, 1);
    if (node.name !== 'VariableName' || node.from !== from || node.to !== to) return;
    while (node && node.name !== 'Script') node = node.parent;
    if (node) add(from, to, builtinMark);
  },
});

/** Editor: Python built-ins (recomputed when the lazily loaded grammar reparses the block). */
export const pythonBuiltinHighlight = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = builtinMatcher.createDeco(view); }
  update(update) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = builtinMatcher.createDeco(update.view);
    }
  }
}, { decorations: (plugin) => plugin.decorations });
