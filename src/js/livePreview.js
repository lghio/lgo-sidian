import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { Facet, StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { isBlockNoteEmbed, isInExcludedMarkdown, isNoteEmbed, translateEmbedErrors } from './embeds.js';
import { t } from './i18n.js';
import { blockDiagramPath, isBlockDiagramEmbed, MAX_DIAGRAM_BYTES } from './diagrams/paths.js';
import { findExcalidrawDrawing } from './diagrams/excalidrawMarkdown.js';
import { renderExcalidrawDrawingPreview } from './diagrams/previews.js';
import { inlineDiagramField, setDiagramAnchor } from './diagrams/inlineDiagramField.js';
import { tablePreviewAt } from './tableEditing.js';
import { isBlockImageEmbed, parseImageEmbed } from './vaultImages.js';
import { docFrontmatter, propertiesDecoration } from './liveProperties.js';
import { findInlineMath, isMermaidFence, mathBlockAt } from './richContent.js';
import { hydrateRich, releaseRich, scheduleRich } from './richRender.js';
import { codeLanguageClass, highlightCodeBlocks } from './codeHighlight.js';

// Rendu « Live Preview » façon VS Code / Obsidian :
// - le document reste du Markdown brut ;
// - le bloc contenant le curseur s'affiche en code source ;
// - tous les autres blocs sont rendus (titres, gras, tableaux, code, citations, tâches…).
const hide = Decoration.replace({});
const mark = (cls) => Decoration.mark({ class: cls });

const INLINE = /(\*\*([^*]+)\*\*)|(__([^_]+)__)|(`([^`]+)`)|(\[([^\]]+)\]\(([^)]+)\))|(!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\])|(\*([^*]+)\*)|(_([^_]+)_)|(~~([^~]+)~~)/g;

export const liveEmbedContext = Facet.define({ combine: (values) => values[0] });

const drawingBlocks = new WeakMap();
function liveDrawingBlock(doc) {
  if (doc.length > MAX_DIAGRAM_BYTES || !/^\uFEFF?---[ \t]*$/.test(doc.line(1).text)) return null;
  if (!drawingBlocks.has(doc)) {
    const block = findExcalidrawDrawing(doc.toString());
    drawingBlocks.set(doc, block && !block.message ? block : null);
  }
  return drawingBlocks.get(doc);
}

class ExcalidrawDrawingWidget extends WidgetType {
  constructor(block) {
    super();
    this.block = block;
  }
  eq(other) { return this.block === other.block; }
  toDOM(view) {
    const figure = view.dom.ownerDocument.createElement('figure');
    figure.className = 'diagram-embed';
    const { doc } = view.state;
    renderExcalidrawDrawingPreview(figure, this.block, () => view.state.doc === doc, () => view.requestMeasure());
    return figure;
  }
  ignoreEvent() { return false; }
}

class EmbedWidget extends WidgetType {
  constructor(line, context) {
    super();
    this.line = line;
    this.context = context;
  }
  eq(other) {
    return this.line === other.line && this.context === other.context;
  }
  toDOM(view) {
    const el = view.dom.ownerDocument.createElement('div');
    const image = parseImageEmbed(this.line);
    el.className = image ? 'lp-embed lp-image-embed markdown-body' : 'lp-embed markdown-body';
    if (image) {
      // Réserve la hauteur connue (`|WxH`) pour limiter les sauts pendant le chargement.
      if (image.height) el.style.minHeight = `${image.height}px`;
    } else {
      el.textContent = t('embedLoading');
    }
    const { render, isCurrent, openLink, hydrateDiagrams, hydrateImages, openImage } = this.context;
    el.addEventListener('click', (event) => {
      const img = event.target.closest('img[data-vault-asset]');
      if (img && openImage && !img.classList.contains('is-broken')) {
        event.preventDefault();
        if (isCurrent()) openImage(img.dataset.vaultAsset);
        return;
      }
      const link = event.target.closest('a[href^="vault-note:"], a[href^="vault-diagram:"]');
      if (!link) return;
      event.preventDefault();
      if (isCurrent()) openLink(link, event);
    });
    void (async () => {
      try {
        const html = await render(this.line);
        if (!el.isConnected || !isCurrent()) return;
        // Only HTML from the same safe Rust renderer as the full preview.
        el.innerHTML = html;
        if (image) el.style.minHeight = '';
        translateEmbedErrors(el);
        hydrateDiagrams?.(el, () => view.requestMeasure());
        hydrateImages?.(el, () => view.requestMeasure());
        hydrateRich(el, () => view.requestMeasure());
      } catch {
        if (!el.isConnected || !isCurrent()) return;
        el.textContent = t('embedUnavailable');
      }
      view.requestMeasure();
    })();
    return el;
  }
  destroy(dom) {
    this.context.releaseImages?.(dom);
    releaseRich(dom);
  }
}

// Formule KaTeX (`$…$`, `$$…$$` ou bloc `$$` multi-lignes) hors du bloc actif.
class MathWidget extends WidgetType {
  constructor(tex, display, block) {
    super();
    this.tex = tex;
    this.display = display;
    this.block = block;
  }
  eq(other) {
    return other.tex === this.tex && other.display === this.display && other.block === this.block;
  }
  toDOM(view) {
    const el = view.dom.ownerDocument.createElement(this.block ? 'div' : 'span');
    el.className = this.block ? 'lp-math lp-math-block' : `lp-math ${this.display ? 'math-display' : 'math-inline'}`;
    el.textContent = this.tex;
    scheduleRich(el, {
      kind: 'math', source: this.tex.trim(), display: this.display, onResize: () => view.requestMeasure(),
    });
    return el;
  }
  destroy(dom) { releaseRich(dom); }
  // Un clic place le curseur dans la formule : la source réapparaît.
  ignoreEvent() { return false; }
}

class MermaidWidget extends WidgetType {
  constructor(lines) {
    super();
    this.source = lines.join('\n');
  }
  eq(other) { return other.source === this.source; }
  toDOM(view) {
    const el = view.dom.ownerDocument.createElement('div');
    el.className = 'lp-mermaid mermaid-block';
    el.textContent = t('mermaidLoading');
    scheduleRich(el, { kind: 'mermaid', source: this.source, onResize: () => view.requestMeasure() });
    return el;
  }
  destroy(dom) { releaseRich(dom); }
  ignoreEvent() { return false; }
}

class HtmlWidget extends WidgetType {
  constructor(tag, className, text) {
    super();
    this.tag = tag;
    this.className = className;
    this.text = text;
  }
  eq(other) {
    return other.tag === this.tag && other.className === this.className && other.text === this.text;
  }
  toDOM() {
    const el = document.createElement(this.tag);
    el.className = this.className;
    el.textContent = this.text;
    return el;
  }
  ignoreEvent() { return true; }
}

class TableWidget extends WidgetType {
  constructor(rows, alignments) {
    super();
    this.rows = rows;
    this.alignments = alignments;
  }
  eq(other) {
    return this.rows === other.rows || (this.rows.length === other.rows.length &&
      this.alignments.length === other.alignments.length &&
      this.alignments.every((value, i) => value === other.alignments[i]) &&
      this.rows.every((row, i) => row.length === other.rows[i].length &&
        row.every((cell, j) => cell === other.rows[i][j])));
  }
  toDOM() {
    const table = document.createElement('table');
    table.className = 'lp-table';
    const [head, ...body] = this.rows;
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    for (const [i, cell] of head.entries()) {
      const th = document.createElement('th');
      th.textContent = cell;
      if (this.alignments?.[i] && this.alignments[i] !== 'none') th.style.textAlign = this.alignments[i];
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);
    if (body.length) {
      const tbody = document.createElement('tbody');
      for (const row of body) {
        const tr = document.createElement('tr');
        for (const [i, cell] of row.entries()) {
          const td = document.createElement('td');
          td.textContent = cell;
          if (this.alignments?.[i] && this.alignments[i] !== 'none') td.style.textAlign = this.alignments[i];
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
    }
    return table;
  }
  ignoreEvent() { return true; }
}

class CodeBlockWidget extends WidgetType {
  constructor(lines, lang) {
    super();
    this.lines = lines;
    this.lang = lang;
  }
  eq(other) {
    return other.lang === this.lang && other.lines.join('\n') === this.lines.join('\n');
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'lp-code-wrap';
    if (this.lang) {
      const badge = document.createElement('span');
      badge.className = 'lp-code-lang';
      badge.textContent = this.lang;
      wrap.appendChild(badge);
    }
    const pre = document.createElement('pre');
    pre.className = 'lp-codeblock';
    const code = document.createElement('code');
    const langClass = codeLanguageClass(this.lang);
    if (langClass) code.className = langClass;
    code.textContent = this.lines.join('\n');
    pre.appendChild(code);
    wrap.appendChild(pre);
    // Same highlighting as Reading (Python, PowerShell…): spans + `hl-*` classes only.
    if (langClass) void highlightCodeBlocks(wrap, { detached: true });
    return wrap;
  }
  ignoreEvent() { return true; }
}

class GalleryWidget extends WidgetType {
  constructor(lines, context) {
    super();
    this.source = lines.join('\n');
    this.context = context;
  }
  eq(other) {
    return other.source === this.source && other.context === this.context;
  }
  toDOM(view) {
    const el = view.dom.ownerDocument.createElement('div');
    el.className = 'lp-gallery img-gallery-block';
    // Les images chargées changent la hauteur du bloc : CodeMirror doit remesurer.
    el.addEventListener('load', () => view.requestMeasure(), true);
    void this.context.hydrateGallery(el, this.source);
    return el;
  }
  destroy(dom) {
    this.context.releaseGallery?.(dom);
  }
  ignoreEvent() { return true; }
}

export function isGalleryFence(lang) {
  return lang.split(/\s+/)[0].toLowerCase() === 'img-gallery';
}

class CheckboxWidget extends WidgetType {
  constructor(checked, from, to) {
    super();
    this.checked = checked;
    this.from = from;
    this.to = to;
  }
  eq(other) {
    return other.checked === this.checked && other.from === this.from && other.to === this.to;
  }
  toDOM(view) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'lp-checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.checked ? 'Marquer comme non fait' : 'Marquer comme fait');
    input.addEventListener('click', (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
      view.dispatch({ changes: { from: this.from, to: this.to, insert: this.checked ? '[ ]' : '[x]' } });
    });
    return input;
  }
  ignoreEvent() { return false; }
}

function addDeco(list, from, to, deco) {
  if (to > from) list.push(deco.range(from, to));
}

function inlineDecorations(line, out, excluded) {
  const text = line.text;
  const math = text.includes('$')
    ? findInlineMath(text).filter((m) => !excluded?.(line.from + m.from))
    : [];
  for (const m of math) {
    out.push(Decoration.replace({ widget: new MathWidget(m.tex, m.display, false), lpMath: true })
      .range(line.from + m.from, line.from + m.to));
  }
  INLINE.lastIndex = 0;
  let m;
  while ((m = INLINE.exec(text)) !== null) {
    if (math.length) {
      const from = m.index, to = m.index + m[0].length;
      if (math.some((range) => from < range.to && to > range.from)) continue;
    }
    const start = line.from + m.index;
    const end = line.from + m.index + m[0].length;
    if (m[1] || m[3]) {
      const innerStart = line.from + m.index + 2;
      const innerEnd = end - 2;
      addDeco(out, start, innerStart, hide);
      addDeco(out, innerStart, innerEnd, mark(m[1] ? 'lp-strong' : 'lp-em'));
      addDeco(out, innerEnd, end, hide);
    } else if (m[5]) {
      const innerStart = line.from + m.index + 1;
      const innerEnd = end - 1;
      addDeco(out, start, innerStart, hide);
      addDeco(out, innerStart, innerEnd, mark('lp-code'));
      addDeco(out, innerEnd, end, hide);
    } else if (m[7]) {
      const labelEnd = line.from + m.index + 1 + m[8].length;
      addDeco(out, start, line.from + m.index + 1, hide);
      addDeco(out, line.from + m.index + 1, labelEnd, mark('lp-link'));
      addDeco(out, labelEnd, end, hide);
    } else if (m[10]) {
      if (isNoteEmbed(m[10])) continue; // Inline note embeds stay literal in V1.
      const openLen = m[10].startsWith('!') ? 3 : 2;
      const label = m[12] || m[11];
      const labelStart = line.from + m.index + openLen;
      const labelEnd = labelStart + label.length;
      addDeco(out, start, labelStart, hide);
      addDeco(out, labelStart, labelEnd, mark('lp-wikilink'));
      addDeco(out, labelEnd, end, hide);
    } else if (m[13] || m[15] || m[17]) {
      const inner = m[14] ?? m[16] ?? m[18];
      const innerStart = line.from + m.index + 2;
      const innerEnd = innerStart + inner.length;
      addDeco(out, start, innerStart, hide);
      addDeco(out, innerStart, innerEnd, mark(m[17] ? 'lp-strike' : 'lp-em'));
      addDeco(out, innerEnd, end, hide);
    }
    if (m.index + m[0].length === m.index) INLINE.lastIndex++;
  }
}

function lineDecorations(line, out, excluded) {
  const text = line.text;
  const heading = /^(#{1,6})(\s+)(.*)$/.exec(text);
  if (heading) {
    const contentStart = line.from + heading[1].length + heading[2].length;
    addDeco(out, line.from, contentStart, hide);
    addDeco(out, contentStart, line.from + text.length, mark(`lp-h${heading[1].length}`));
    return;
  }
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(text)) {
    out.push(Decoration.replace({ widget: new HtmlWidget('hr', 'lp-hr', '') }).range(line.from, line.to));
    return;
  }
  const quote = /^(\s*>\s?)(.*)$/.exec(text);
  if (quote) {
    addDeco(out, line.from, line.from + quote[1].length, hide);
    addDeco(out, line.from + quote[1].length, line.from + text.length, mark('lp-quote'));
  }
  const list = /^(\s*)([-*+]|\d+\.)(\s+)(\[([ xX])\]\s)?(.*)$/.exec(text);
  const bodyFrom = quote ? line.from + quote[1].length : line.from;
  const bodyText = quote ? quote[2] : text;
  if (list && !quote) {
    const markerStart = line.from + list[1].length;
    const markerEnd = markerStart + list[2].length + list[3].length;
    if (list[4]) {
      // Tâche : le tiret est masqué, la case à cocher le remplace.
      addDeco(out, markerStart, markerEnd, hide);
      const cbStart = markerEnd;
      const cbEnd = markerEnd + 3;
      out.push(Decoration.replace({
        widget: new CheckboxWidget(list[5].toLowerCase() === 'x', cbStart, cbEnd),
      }).range(cbStart, cbEnd));
      inlineDecorations({ from: cbEnd, text: list[6] }, out, excluded);
      return;
    }
    if (/^\d/.test(list[2])) {
      // Liste ordonnée : on garde le numéro visible, on le stylise seulement.
      addDeco(out, markerStart, markerEnd, mark('lp-list-num'));
    } else {
      // Liste à puces : le marqueur brut est remplacé par une puce visible.
      out.push(Decoration.replace({
        widget: new HtmlWidget('span', 'lp-bullet', '•'),
      }).range(markerStart, markerEnd));
    }
    addDeco(out, markerEnd, line.from + text.length, mark('lp-list'));
  }
  inlineDecorations({ from: bodyFrom, text: bodyText }, out, excluded);
}

function isTableSeparator(line) {
  return line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);
}

function liveTableAt(doc, lines, i) {
  if (!lines[i].text.includes('|') || !lines[i + 1] || !isTableSeparator(lines[i + 1].text)) return null;
  return tablePreviewAt(doc, lines[i]);
}

function isBlockStart(text) {
  return isBlockNoteEmbed(text) || isBlockImageEmbed(text) || /^\s*(#{1,6}\s|```|~~~|\||>|[-*+]\s|\d+\.\s|---\s*$)/.test(text);
}

function findFenceEnd(lines, from, token) {
  const closer = new RegExp(`^\\s*${token[0]}{${token.length},}[ \\t]*$`);
  let j = from + 1;
  while (j < lines.length && !closer.test(lines[j].text)) j++;
  return j;
}

// Lignes « actives » (bloc contenant le(s) curseur(s)), avec extension du bloc :
// bloc de code, tableau, ou paragraphe/liste contigu.
function activeLines(doc, selection) {
  const active = new Set();
  for (const range of selection.ranges) {
    const fromLine = doc.lineAt(range.from).number;
    const toLine = doc.lineAt(range.to).number;
    for (let n = fromLine; n <= toLine; n++) active.add(n);
  }

  const lines = [];
  for (let n = 1; n <= doc.lines; n++) lines.push(doc.line(n));

  for (const n of [...active]) {
    let i = n - 1;
    const fence = /^\s*(`{3,}|~{3,})/.exec(lines[i].text);
    if (fence) {
      const end = Math.min(findFenceEnd(lines, i, fence[1]), lines.length - 1);
      for (let j = i + 1; j <= end; j++) active.add(j + 1);
      continue;
    }
    if (lines[i].text.trim().startsWith('|')) {
      let lo = i, hi = i;
      while (lo > 0 && lines[lo - 1].text.trim().startsWith('|')) lo--;
      while (hi + 1 < lines.length && lines[hi + 1].text.trim().startsWith('|')) hi++;
      for (let j = lo; j <= hi; j++) active.add(j + 1);
      continue;
    }
    if (!isBlockStart(lines[i].text) && lines[i].text.trim()) {
      let lo = i, hi = i;
      while (lo > 0 && lines[lo - 1].text.trim() && !isBlockStart(lines[lo - 1].text)) lo--;
      while (hi + 1 < lines.length && lines[hi + 1].text.trim() && !isBlockStart(lines[hi + 1].text)) hi++;
      for (let j = lo; j <= hi; j++) active.add(j + 1);
    }
  }

  return { active, lines };
}

function sortedCleanSet(ranges) {
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const clean = [];
  let end = -1;
  const math = [];
  for (const r of ranges) {
    // Les formules inline ne chevauchent aucun masquage (filtré à la source) :
    // elles restent rendues même sous la marque d'une liste ou d'une citation.
    if (r.value.spec.lpMath) math.push(r);
    else if (r.from >= end) {
      clean.push(r);
      end = r.to;
    }
  }
  return Decoration.set(math.length ? [...clean, ...math] : clean, math.length > 0);
}

/** Bloc `$$` multi-lignes (ou `$$x$$` seul sur sa ligne), hors code indenté/HTML. */
function liveMathBlockAt(state, lines, i) {
  const text = lines[i].text;
  if (!text.includes('$$')) return null;
  const math = mathBlockAt(lines, i);
  if (!math || isInExcludedMarkdown(state, lines[i].from + text.indexOf('$'))) return null;
  return math;
}

// Widgets multi-lignes (frontmatter, blocs de code, tableaux) : obligatoirement
// fournis via un StateField — un ViewPlugin n'a pas le droit de produire des
// « replace » couvrant des sauts de ligne (@codemirror/view lève un RangeError).
function blockRanges(state) {
  const { active, lines } = activeLines(state.doc, state.selection);
  const drawing = liveDrawingBlock(state.doc);
  const ranges = [];
  const context = state.facet(liveEmbedContext);
  const anchor = state.field(inlineDiagramField, false)?.anchor;
  const anchorLine = anchor ? state.doc.lineAt(anchor.position).number : 0;

  // Frontmatter YAML : formulaire « Propriétés » (toujours affiché, comme Obsidian), ou
  // avertissement au-dessus de la source brute si le YAML n'est pas éditable.
  let startIndex = 0;
  const properties = propertiesDecoration(state);
  if (properties) {
    ranges.push(properties.range);
    startIndex = state.doc.lineAt(docFrontmatter(state.doc).to).number;
  }

  let i = startIndex;
  while (i < lines.length) {
    const line = lines[i];
    if (line.from === drawing?.from) {
      const inDrawing = state.selection.ranges.some(({ from, to }) => from <= drawing.to && to >= drawing.from);
      if (!inDrawing) ranges.push(Decoration.replace({
        block: true, inclusive: false, widget: new ExcalidrawDrawingWidget(drawing),
      }).range(drawing.from, drawing.to));
      i = state.doc.lineAt(drawing.to).number;
      continue;
    }
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line.text);
    if (fence) {
      const token = fence[1];
      const lang = fence[2].trim();
      const j = findFenceEnd(lines, i, token);
      const end = Math.min(j, lines.length - 1);
      if (!lines.slice(i, end + 1).some((l) => active.has(l.number))) {
        const inner = lines.slice(i + 1, j).map((l) => l.text);
        let widget;
        if (context?.hydrateGallery && isGalleryFence(lang)) widget = new GalleryWidget(inner, context);
        else if (isMermaidFence(lang)) widget = new MermaidWidget(inner);
        else widget = new CodeBlockWidget(inner, lang);
        ranges.push(Decoration.replace({ widget }).range(line.from, lines[end].to));
      }
      i = end + 1;
      continue;
    }
    const table = liveTableAt(state.doc, lines, i);
    if (table) {
      if (!lines.slice(i, table.end).some((entry) => active.has(entry.number))) {
        ranges.push(Decoration.replace({ widget: new TableWidget(table.rows, table.alignments) })
          .range(line.from, lines[table.end - 1].to));
      }
      i = table.end;
      continue;
    }
    const math = liveMathBlockAt(state, lines, i);
    if (math) {
      if (!lines.slice(i, math.end + 1).some((entry) => active.has(entry.number))) {
        ranges.push(Decoration.replace({ widget: new MathWidget(math.tex, true, true) })
          .range(line.from, lines[math.end].to));
      }
      i = math.end + 1;
      continue;
    }
    if (context && !active.has(line.number) && !(anchorLine === line.number && blockDiagramPath(line.text) === anchor.path) &&
        (isBlockDiagramEmbed(line.text) || isBlockNoteEmbed(line.text) ||
          (context.hydrateImages && isBlockImageEmbed(line.text))) &&
        !isInExcludedMarkdown(state, line.from + line.text.indexOf('!'))) {
      ranges.push(Decoration.replace({
        block: true,
        widget: new EmbedWidget(line.text, context),
      }).range(line.from, line.to));
    }
    i++;
  }

  return sortedCleanSet(ranges);
}

export const livePreviewBlockField = StateField.define({
  create: blockRanges,
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && !tr.effects.some((effect) => effect.is(setDiagramAnchor)) &&
        tr.startState.facet(liveEmbedContext) === tr.state.facet(liveEmbedContext) &&
        tr.startState.readOnly === tr.state.readOnly &&
        syntaxTree(tr.startState) === syntaxTree(tr.state)) return value;
    return blockRanges(tr.state);
  },
});

// Décorations intra-ligne uniquement (titres, gras, citations, listes, cases à
// cocher…) : légales depuis un ViewPlugin, et limitées aux lignes visibles.
export const livePreviewPlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.decorations = this.build(view);
  }

  update(update) {
    if (update.docChanged || update.selectionSet || update.viewportChanged) {
      this.decorations = this.build(update.view);
    }
  }

  build(view) {
    const { active, lines } = activeLines(view.state.doc, view.state.selection);
    const drawing = liveDrawingBlock(view.state.doc);

    const visible = view.visibleRanges;
    const isVisible = (line) => visible.some((r) => line.to >= r.from && line.from <= r.to);
    const ranges = [];
    const tree = syntaxTree(view.state);
    const excluded = (pos) => isInExcludedMarkdown(view.state, pos, tree);

    let startIndex = 0;
    if (lines[0]?.text.trim() === '---') {
      let fmEnd = -1;
      for (let k = 1; k < lines.length; k++) {
        if (lines[k].text.trim() === '---') { fmEnd = k; break; }
      }
      if (fmEnd > 0) startIndex = fmEnd + 1;
    }

    let i = startIndex;
    while (i < lines.length) {
      const line = lines[i];
      if (line.from === drawing?.from) {
        // The entire drawing block is either a widget or verbatim source.
        i = view.state.doc.lineAt(drawing.to).number;
        continue;
      }
      const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line.text);
      if (fence) {
        // Bloc de code : rendu par livePreviewBlockField, on saute ses lignes.
        const j = findFenceEnd(lines, i, fence[1]);
        i = Math.min(j, lines.length - 1) + 1;
        continue;
      }
      const table = liveTableAt(view.state.doc, lines, i);
      if (table) {
        // Tableau : rendu par livePreviewBlockField, on saute ses lignes.
        i = table.end;
        continue;
      }
      const math = liveMathBlockAt(view.state, lines, i);
      if (math) {
        // Bloc `$$` : rendu par livePreviewBlockField.
        i = math.end + 1;
        continue;
      }
      if (!active.has(i + 1) && isVisible(line)) {
        lineDecorations(line, ranges, excluded);
      }
      i++;
    }

    return sortedCleanSet(ranges);
  }
}, { decorations: (v) => v.decorations });
