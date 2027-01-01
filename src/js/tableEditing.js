import { completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { commonmarkLanguage, markdownLanguage } from '@codemirror/lang-markdown';
import { Prec, Text } from '@codemirror/state';
import { keymap } from '@codemirror/view';

const gfm = markdownLanguage.parser;
const commonmark = commonmarkLanguage.parser;
const inlineLiterals = new Set(['InlineCode', 'Link', 'Image', 'Autolink', 'URL',
  'HTMLTag', 'Comment', 'ProcessingInstruction', 'Entity']);
const blockLiterals = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock',
  'ProcessingInstructionBlock', 'LinkReference']);
const ambiguousPredecessors = new Set(['Paragraph', 'Blockquote', 'BulletList', 'OrderedList', 'LinkReference']);
const alignment = /^:?-+:?$/;
const blank = /^[ \t]*$/;
const badIndent = /^(?: {4}| {0,3}\t)/;
const MAX_CELLS = 100_000;
const MAX_FORMATTED_LENGTH = 10_000_000;
const ok = Object.freeze({ ok: true });
const fail = (reason) => ({ ok: false, reason });
const trimPadding = (text) => text.replace(/^[ \t]+|[ \t]+$/g, '');

function frontmatter(doc) {
  const bom = doc.sliceString(0, 1) === '\uFEFF' ? 1 : 0;
  const opening = doc.line(1).text.slice(bom);
  if (!/^---[ \t]*$/.test(opening)) return { offset: bom, editableFrom: bom };
  let yamlEnd;
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n);
    // Rust strips BOM and exact `---` pairs, even if a YAML `...` came first.
    if (opening === '---' && line.text === '---') {
      return { offset: line.to + 1, editableFrom: line.to + 1 };
    }
    if (yamlEnd === undefined && /^(?:---|\.\.\.)[ \t]*$/.test(line.text)) {
      yamlEnd = line.to + 1;
    }
  }
  // For a YAML-only closer, retain the preamble in the syntax parse: Rust
  // doesn't strip it. With no closer, protect the entire document.
  return { offset: bom, editableFrom: yamlEnd ?? doc.length + 1 };
}

function escapedAt(text, index) {
  let start = index;
  while (start > 0 && text[start - 1] === '\\') start--;
  return (index - start) % 2 !== 0;
}

function withMaskedWikis(text, matches, mask) {
  const parts = [];
  let end = 0;
  for (const match of matches) {
    parts.push(text.slice(end, match.index), mask(match[0]));
    end = match.index + match[0].length;
  }
  parts.push(text.slice(end));
  return parts.join('');
}

function maskWikiLinks(text, start) {
  // Same token grammar/escape rules as core/links.rs. First shield candidate
  // contents (except backticks) to find real Markdown code/HTML/link ranges.
  const matches = [...text.matchAll(/!?\[\[([^\[\]|\r\n]+)(?:\|[^\[\]\r\n]*)?\]\]/g)]
    .filter((match) => match.index >= start);
  if (!matches.length) return text;
  const probe = withMaskedWikis(text, matches, (raw) => raw.replace(/[^`]/g, 'x'));
  const excluded = [];
  gfm.parse(probe).iterate({ enter(node) {
    if (blockLiterals.has(node.name) || inlineLiterals.has(node.name)) {
      excluded.push({ from: node.from, to: node.to });
      return false;
    }
  } });
  let i = 0;
  const accepted = matches.filter((match) => {
    while (excluded[i]?.to <= match.index) i++;
    return match[1].trim() && !escapedAt(text, match.index) &&
      !(excluded[i]?.from < match.index + match[0].length);
  });
  // render.rs expands recognized wiki links *before* parsing the GFM table.
  // Mask them in this parse only; edits always use the original source bytes.
  return withMaskedWikis(text, accepted, (raw) => 'x'.repeat(raw.length));
}

const documents = new WeakMap();
function inspect(doc) {
  let result = documents.get(doc);
  if (!result) {
    const { offset, editableFrom } = frontmatter(doc);
    const source = doc.toString();
    const masked = maskWikiLinks(source.slice(offset), editableFrom - offset);
    result = { doc, source, masked, offset, editableFrom, tree: gfm.parse(masked), previews: new Map() };
    documents.set(doc, result);
  }
  return result;
}

function readRow(document, node, line) {
  const start = Math.max(line.from, document.offset);
  const source = document.source.slice(start, line.to);
  const masked = document.masked.slice(start - document.offset, line.to - document.offset);
  if (badIndent.test(source) || /[\0\v\f]/.test(source)) return null;

  // Lezer counts ordinary backslash escapes by parity; Comrak's table scanner
  // can consume an even run followed by a pipe as part of the same cell.
  if (/(?:^|[^\\])(?:\\\\)+\|/.test(masked)) return null;
  const pipes = node.getChildren('TableDelimiter').map((token) => token.from + document.offset - start);
  if (!pipes.length) return null; // Could be a short row, or adjacent prose.

  // GFM splits on raw pipes even inside code spans, links and inline HTML.
  // Reject that ambiguity even if the resulting column count happens to fit.
  // An isolated CommonMark parse also rejects block markers/definitions that
  // Lezer may absorb as table body rows (e.g. an ordered list starting at 3).
  if (!/^[ \t]*\|/.test(masked) &&
      commonmark.parse(masked).topNode.firstChild?.name !== 'Paragraph') return null;
  if (/[`[<&]/.test(masked)) {
    let splitLiteral = false;
    let pipe = 0;
    commonmark.parse(`x ${masked}`).iterate({ enter(part) {
      if (!inlineLiterals.has(part.name)) return;
      while (pipes[pipe] + 2 < part.from) pipe++;
      if (pipes[pipe] + 2 < part.to) splitLiteral = true;
      return false;
    } });
    if (splitLiteral) return null;
  }

  const cells = [];
  let from = 0;
  const append = (to) => {
    const raw = source.slice(from, to);
    const text = trimPadding(raw);
    // Only trim Markdown table padding, not e.g. a non-breaking space.
    const contentStart = /^[ \t]*/.exec(raw)[0].length + from;
    cells.push({
      text,
      boundary: start + from,
      from: start + (text ? contentStart : Math.min(from + 1, to)),
      value: text.replace(/\\\|/g, (escape, at) =>
        masked[contentStart + at + 1] === '|' ? '|' : escape),
    });
  };
  for (const [index, pipe] of pipes.entries()) {
    if (index !== 0 || !blank.test(source.slice(0, pipe))) append(pipe);
    from = pipe + 1;
  }
  if (!blank.test(source.slice(from))) append(source.length);
  return cells.length ? cells : null;
}

function readAlignments(text) {
  if (badIndent.test(text)) return null;
  const fields = trimPadding(text).replace(/^\||\|$/g, '').split('|').map(trimPadding);
  if (!fields.every((field) => alignment.test(field))) return null;
  return fields.map((field) => field.startsWith(':')
    ? (field.endsWith(':') ? 'center' : 'left')
    : (field.endsWith(':') ? 'right' : 'none'));
}

function readTable(document, node, { preview = false } = {}) {
  const { doc, offset } = document;
  const first = doc.lineAt(node.from + offset);
  const last = doc.lineAt(node.to + offset);
  const from = Math.max(first.from, offset);
  const to = last.to;
  const unsafe = () => fail('unsafe-table');
  if (from < document.editableFrom || first.number === last.number) return unsafe();
  // Lezer may interrupt a paragraph/container that Comrak can continue lazily.
  // Comrak can also depend on earlier failed table candidates in a paragraph.
  const previous = node.prevSibling;
  if (previous && ambiguousPredecessors.has(previous.name) &&
      doc.lineAt(previous.to + offset).number === first.number - 1) {
    return unsafe();
  }
  const separator = doc.line(first.number + 1);
  const alignments = readAlignments(separator.text);
  if (!alignments) return unsafe();
  if ((last.number - first.number) * alignments.length > MAX_CELLS) return fail('table-too-large');
  const rows = [];
  const cells = [];
  let number = first.number;
  for (let child = node.firstChild; child; child = child.nextSibling, number++) {
    if (number === separator.number) {
      if (child.name !== 'TableDelimiter') return unsafe();
      continue;
    }
    if (child.name !== (number === first.number ? 'TableHeader' : 'TableRow') ||
        doc.lineAt(child.from + offset).number !== number) return unsafe();
    let row = readRow(document, child, doc.line(number));
    if (!row || (number === first.number && row.length !== alignments.length) ||
        (number > separator.number && row.every((cell) => alignment.test(cell.text)))) {
      return unsafe();
    }
    if (row.length > alignments.length) {
      if (!preview) return unsafe();
      // GFM ignores surplus body cells when rendering, without rewriting the source.
      row = row.slice(0, alignments.length);
    }
    cells.push(row);
    const padded = row.map((cell) => cell.text);
    while (padded.length < alignments.length) padded.push('');
    rows.push(padded);
  }
  if (number !== last.number + 1) return unsafe();
  return { ok: true, from, to, rows, alignments, cells };
}

function cursorTable(state) {
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return fail('unsafe-selection');
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  if (!line.text.includes('|')) return fail('not-in-table');
  const document = inspect(state.doc);
  if (pos < document.editableFrom) return fail('not-in-table');
  const node = document.tree.topNode.childAfter(Math.max(line.from - document.offset, 0));
  if (node?.name !== 'Table' || node.from + document.offset > line.to) return fail('not-in-table');
  const y = line.number - state.doc.lineAt(node.from + document.offset).number;
  if (y === 1) return fail('not-in-table'); // The delimiter has no editable cells.
  const table = readTable(document, node);
  if (!table.ok) return table;
  const row = y === 0 ? 0 : y - 1;
  const cells = table.cells[row];
  // Mapping by the beginning of each source cell keeps offsets on the correct
  // side of even an empty cell. Delimiters belong to the cell on their left.
  let column = 0;
  while (column + 1 < cells.length && cells[column + 1].boundary <= pos) column++;
  const cell = cells[column];
  return { ...table, row, column, offset: Math.max(0, Math.min(pos - cell.from, cell.text.length)) };
}

/** Source (not rendered HTML), ASCII padding trimmed, short body rows padded. */
export function getTableContext(state) {
  const result = cursorTable(state);
  if (!result.ok) return null;
  const { row, column, rows, alignments } = result;
  return { row, column, rows, alignments };
}

// Shared boundaries for Live Preview; independent of the advanced editing setting.
export function tablePreviewAt(doc, line) {
  const document = inspect(doc);
  if (document.previews.has(line.number)) return document.previews.get(line.number);
  const node = document.tree.topNode.childAfter(Math.max(0, line.from - document.offset));
  let preview = null;
  if (node?.name === 'Table' && doc.lineAt(node.from + document.offset).number === line.number) {
    const table = readTable(document, node, { preview: true });
    if (table.ok) {
      preview = {
        end: doc.lineAt(table.to).number,
        rows: table.rows.map((row, i) => row.map((_, j) => table.cells[i][j]?.value ?? '')),
        alignments: table.alignments,
      };
    }
  }
  document.previews.set(line.number, preview);
  return preview;
}

function sourceWidth(text) {
  let width = 0;
  for (const _ of text) width++;
  return width;
}

function layout(rows, alignments, row, column) {
  if (rows.length * alignments.length > MAX_CELLS) return null;
  const widths = alignments.map((value) => value === 'center' ? 5 : value === 'none' ? 3 : 4);
  for (const cells of rows) {
    cells.forEach((value, i) => { widths[i] = Math.max(widths[i], sourceWidth(value)); });
  }
  const rowWidth = widths.reduce((total, width) => total + width + 3, 2);
  if (rowWidth * (rows.length + 1) > MAX_FORMATTED_LENGTH) return null;
  const formatRow = (cells) => `| ${cells.map((cell, i) => cell + ' '.repeat(widths[i] - sourceWidth(cell))).join(' | ')} |`;
  const divider = alignments.map((value, i) => {
    const left = value === 'left' || value === 'center' ? ':' : '';
    const right = value === 'right' || value === 'center' ? ':' : '';
    return left + '-'.repeat(widths[i] - left.length - right.length) + right;
  });
  const lines = rows.map(formatRow);
  lines.splice(1, 0, formatRow(divider));
  const line = row === 0 ? 0 : row + 1;
  // Line lengths here are UTF-16 offsets; the widths above count code points.
  const cellOffset = lines.slice(0, line).reduce((total, value) => total + value.length + 1, 2) +
    rows[row].slice(0, column).reduce((total, value, i) =>
      total + value.length + widths[i] - sourceWidth(value) + 3, 0);
  return { text: lines.join('\n'), cellOffset };
}

function sameRows(a, b) {
  return a.length === b.length && a.every((row, i) =>
    row.length === b[i].length && row.every((cell, j) => cell === b[i][j]));
}

function keepsBlocks(before, after, from, to, start, end, rows, alignments) {
  const delta = after.doc.length - before.doc.length;
  let oldBlock = before.tree.topNode.firstChild;
  let newBlock = after.tree.topNode.firstChild;
  let foundTable = false;
  while (newBlock) {
    const newFrom = newBlock.from + after.offset;
    const newTo = newBlock.to + after.offset;
    if (newFrom === start && newTo === end && newBlock.name === 'Table') {
      const table = readTable(after, newBlock);
      if (!table.ok || !sameRows(table.rows, rows) || !sameRows([table.alignments], [alignments])) return false;
      foundTable = true;
      if (from !== to) {
        if (oldBlock?.name !== 'Table' || oldBlock.from + before.offset < from ||
            oldBlock.to + before.offset > to) return false;
        oldBlock = oldBlock.nextSibling;
      }
    } else {
      if (!oldBlock || oldBlock.name !== newBlock.name) return false;
      const oldFrom = oldBlock.from + before.offset;
      const oldTo = oldBlock.to + before.offset;
      const shift = oldTo <= from ? 0 : oldFrom >= to ? delta : null;
      if (shift === null || oldFrom + shift !== newFrom || oldTo + shift !== newTo) return false;
      oldBlock = oldBlock.nextSibling;
    }
    newBlock = newBlock.nextSibling;
  }
  return foundTable && !oldBlock;
}

function applyTable(view, { from, to, rows, alignments, row, column, offset = 0, prefix = '', suffix = '' }) {
  const formatted = layout(rows, alignments, row, column);
  if (!formatted) return fail('table-too-large');
  const { doc } = view.state;
  const insert = prefix + formatted.text + suffix;
  const start = from + prefix.length;
  const anchor = start + formatted.cellOffset + offset;
  const selection = { anchor };
  if (insert === doc.sliceString(from, to)) {
    if (view.state.selection.main.head !== anchor) view.dispatch({ selection, scrollIntoView: true });
    return ok;
  }
  const text = Text.of(insert.split('\n'));
  if (!keepsBlocks(inspect(doc), inspect(doc.replace(from, to, text)), from, to,
    start, start + formatted.text.length, rows, alignments)) return fail(from === to ? 'unsafe-insert' : 'unsafe-table');
  view.dispatch({
    changes: { from, to, insert: text },
    selection,
    scrollIntoView: true,
    userEvent: 'input.table',
    annotations: isolateHistory.of('full'),
  });
  return ok;
}

function insertTable(view, options) {
  const headers = options.headers ?? ['Column 1', 'Column 2'];
  if (!Array.isArray(headers) || headers.length < 2) return fail('invalid-options');
  if (headers.length * 2 > MAX_CELLS) return fail('table-too-large');
  for (const label of headers) {
    if (typeof label !== 'string' || blank.test(label) || /[\0-\x1f\x7f]/.test(label)) return fail('invalid-options');
  }
  const { doc, selection } = view.state;
  const { offset, editableFrom, source, masked } = inspect(doc);
  const pos = selection.main.head;
  const line = doc.lineAt(pos);
  const start = Math.max(line.from, offset);
  let from = pos;
  if (pos < editableFrom && !(offset === 1 && editableFrom === 1 && pos === 0)) return fail('unsafe-insert');
  if (blank.test(source.slice(start, line.to)) || (pos === 0 && start === 1)) from = start;
  else if (pos !== start && pos !== line.to) return fail('unsafe-insert');
  // A GFM table can manufacture a block boundary in what CommonMark sees as
  // a paragraph/lazy continuation. Don't insert a blank line at that seam.
  const block = commonmark.parse(masked).topNode.childAfter(from - offset);
  if (block && block.from + offset < from && from < block.to + offset) return fail('unsafe-insert');
  // Insert only. Keep the existing line (even its whitespace) and separate
  // both neighbors with blank lines where needed.
  const prefix = from === offset || source.slice(from - 2, from) === '\n\n' ? ''
    : source[from - 1] === '\n' ? '\n' : '\n\n';
  const suffix = from === doc.length || source.slice(from, from + 2) === '\n\n' ? ''
    : source[from] === '\n' ? (from + 1 === doc.length ? '' : '\n') : '\n\n';
  // Labels are plain text. Escape punctuation that can open inline markup
  // (notably a literal pipe or wiki link) before inserting it as Markdown.
  const rows = [
    [...headers].map((label) => trimPadding(label).replace(/[\\`*_[\]<>~&|]/g, '\\$&')),
    headers.map(() => ''),
  ];
  return applyTable(view, { from, to: from, rows, alignments: headers.map(() => 'none'),
    row: 1, column: 0, prefix, suffix });
}

function csvField(value) {
  // Treat formula-like fields as text on import into common spreadsheets.
  // This is not a guarantee about later re-export by spreadsheet software.
  if (/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)) value = `'${value}`;
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

const alignActions = new Map([
  ['align-none', 'none'], ['align-left', 'left'], ['align-center', 'center'], ['align-right', 'right'],
]);
const actions = new Set([
  'insert', 'format', 'add-row', 'delete-row', 'move-row-up', 'move-row-down',
  'add-column', 'delete-column', 'move-column-left', 'move-column-right',
  ...alignActions.keys(), 'sort-asc', 'sort-desc', 'export-csv', 'next-cell', 'previous-cell', 'next-row',
]);
export const TABLE_ACTIONS = Object.freeze([...actions]);

/**
 * Run an action on a single caret. `insert` accepts plain `headers` (2+).
 * Sorting accepts an Intl locale (default `en`); CSV does not edit the document.
 * Reasons: unknown-action, invalid-options, read-only, input-active (IME or
 * completion), unsafe-selection (range or multiple carets), not-in-table (no
 * editable top-level table/cell), unsafe-table (ambiguous or lossy rewrite),
 * unsafe-insert (not an independent block), boundary (protected header, first/
 * last position or last column), table-too-large (cell/formatting budget).
 */
export function runTableAction(view, action, options = {}) {
  if (!actions.has(action)) return fail('unknown-action');
  if (options === null || typeof options !== 'object') return fail('invalid-options');
  const { state } = view;
  if (action !== 'export-csv' && state.readOnly) return fail('read-only');
  if (action !== 'export-csv' && (view.composing || view.compositionStarted || completionStatus(state))) {
    return fail('input-active');
  }
  if (action === 'insert') {
    if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return fail('unsafe-selection');
    return insertTable(view, options);
  }
  const table = cursorTable(state);
  if (!table.ok) return table;

  const { rows, alignments } = table;
  let { row, column, offset } = table;
  const width = alignments.length;
  const boundary = () => fail('boundary');
  const emptyRow = () => Array(width).fill('');
  const swap = (list, i, j) => { [list[i], list[j]] = [list[j], list[i]]; };
  switch (action) {
    case 'export-csv':
      return { ok: true, csv: rows.map((cells, i) => cells.map((_, j) =>
        csvField(table.cells[i][j]?.value ?? '')).join(',')).join('\r\n') };
    case 'add-row':
      rows.splice(++row, 0, emptyRow());
      offset = 0;
      break;
    case 'delete-row':
      if (row === 0) return boundary();
      rows.splice(row, 1);
      row = Math.min(row, rows.length - 1);
      offset = 0;
      break;
    case 'move-row-up':
    case 'move-row-down': {
      const target = row + (action === 'move-row-up' ? -1 : 1);
      if (row === 0 || target < 1 || target >= rows.length) return boundary();
      swap(rows, row, target);
      row = target;
      break;
    }
    case 'add-column':
      column++;
      for (const cells of rows) cells.splice(column, 0, '');
      alignments.splice(column, 0, 'none');
      offset = 0;
      break;
    case 'delete-column':
      if (width === 1) return boundary();
      for (const cells of rows) cells.splice(column, 1);
      alignments.splice(column, 1);
      column = Math.min(column, width - 2);
      offset = 0;
      break;
    case 'move-column-left':
    case 'move-column-right': {
      const target = column + (action === 'move-column-left' ? -1 : 1);
      if (target < 0 || target >= width) return boundary();
      for (const cells of rows) swap(cells, column, target);
      swap(alignments, column, target);
      column = target;
      break;
    }
    case 'sort-asc':
    case 'sort-desc': {
      let collator;
      try {
        collator = new Intl.Collator(options.locale ?? 'en', { numeric: true, sensitivity: 'base' });
      } catch {
        return fail('invalid-options');
      }
      const sign = action === 'sort-asc' ? 1 : -1;
      const body = rows.slice(1).map((cells, i) => ({ cells, i: i + 1, value: table.cells[i + 1][column]?.value ?? '' }));
      body.sort((a, b) => sign * collator.compare(a.value, b.value) || a.i - b.i);
      for (const [i, entry] of body.entries()) rows[i + 1] = entry.cells;
      if (row !== 0) row = body.findIndex((entry) => entry.i === row) + 1;
      break;
    }
    case 'next-cell':
      if (++column === width) { column = 0; row++; }
      if (row === rows.length) rows.push(emptyRow());
      offset = 0;
      break;
    case 'previous-cell':
      if (row === 0 && column === 0) return boundary();
      if (--column < 0) { column = width - 1; row--; }
      offset = 0;
      break;
    case 'next-row':
      if (++row === rows.length) rows.push(emptyRow());
      offset = 0;
      break;
    case 'format':
      break;
    default:
      alignments[column] = alignActions.get(action);
  }
  return applyTable(view, { ...table, row, column, offset });
}

/** Install as an extension, not as an array of KeyBindings. */
export const tableEditingKeymap = Prec.highest(keymap.of([
  { key: 'Tab', run: (view) => runTableAction(view, 'next-cell').ok,
    shift: (view) => {
      const result = runTableAction(view, 'previous-cell');
      return result.ok || result.reason === 'boundary';
    } },
  { key: 'Enter', run: (view) => runTableAction(view, 'next-row').ok },
]));
