// Helpers purs de formatage Markdown, testables sans DOM (TNR).
// `view` expose `state` (EditorState) et `dispatch(spec)`.

export function wrapSelection(view, marker) {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const before = view.state.sliceDoc(Math.max(0, from - marker.length), from);
  const after = view.state.sliceDoc(to, to + marker.length);
  if (before === marker && after === marker) {
    view.dispatch({
      changes: [
        { from: from - marker.length, to: from, insert: '' },
        { from: to, to: to + marker.length, insert: '' },
      ],
      selection: { anchor: from - marker.length, head: to - marker.length },
    });
  } else {
    view.dispatch({
      changes: { from, to, insert: marker + selected + marker },
      selection: selected
        ? { anchor: from + marker.length, head: from + marker.length + selected.length }
        : { anchor: from + marker.length },
    });
  }
  return true;
}

export function toggleLinePrefix(view, pattern, prefix) {
  const { from, to } = view.state.selection.main;
  const startLine = view.state.doc.lineAt(from).number;
  const endLine = view.state.doc.lineAt(to).number;
  const lines = [];
  for (let n = startLine; n <= endLine; n++) lines.push(view.state.doc.line(n));
  const re = new RegExp(`^${pattern}`);
  const allExact = lines.every((l) => l.text.startsWith(prefix));
  const changes = lines.map((l) => {
    const m = re.exec(l.text);
    if (allExact && m) return { from: l.from, to: l.from + m[0].length, insert: '' };
    if (m) return { from: l.from, to: l.from + m[0].length, insert: prefix };
    return { from: l.from, to: l.from, insert: prefix };
  });
  view.dispatch({ changes });
  return true;
}

function selectedLines(view) {
  const { from, to } = view.state.selection.main;
  const lines = [];
  const end = view.state.doc.lineAt(to).number;
  for (let n = view.state.doc.lineAt(from).number; n <= end; n++) lines.push(view.state.doc.line(n));
  return lines;
}

/** Heading level 1-6 on the selected lines; 0 (or the same level again) turns them into paragraphs. */
export function setHeading(view, level) {
  const lines = selectedLines(view);
  const prefix = level > 0 ? `${'#'.repeat(level)} ` : '';
  const same = prefix && lines.every((l) => l.text.startsWith(prefix) && l.text[level] !== '#');
  const changes = lines.map((l) => {
    const match = /^#{1,6}\s+/.exec(l.text);
    return { from: l.from, to: l.from + (match ? match[0].length : 0), insert: same ? '' : prefix };
  });
  view.dispatch({ changes });
  return true;
}

/**
 * Wrap the selection in a fenced block (` ``` `, `$$`) on its own lines.
 * Without a selection the cursor lands on the empty inner line.
 */
export function wrapBlock(view, open, close = open) {
  const { from, to } = view.state.selection.main;
  const { doc } = view.state;
  const selected = doc.sliceString(from, to);
  const before = from > doc.lineAt(from).from ? '\n' : '';
  const after = to < doc.lineAt(to).to ? '\n' : '';
  const head = `${before}${open}\n`;
  const insert = `${head}${selected}\n${close}${after}`;
  view.dispatch({ changes: { from, to, insert },
    selection: selected ? { anchor: from + head.length, head: from + head.length + selected.length }
      : { anchor: from + head.length } });
  return true;
}

/** `---` on its own line, preceded by a blank line so the previous line never becomes a setext heading. */
export function insertRule(view) {
  const { doc } = view.state;
  const line = doc.lineAt(view.state.selection.main.to);
  const previous = line.number > 1 ? doc.line(line.number - 1).text : '';
  let insert;
  let at = line.to;
  if (line.text.trim()) insert = '\n\n---\n';
  else {
    at = line.from;
    insert = `${line.number > 1 && previous.trim() ? '\n' : ''}---\n`;
  }
  const next = at + insert.length;
  view.dispatch({ changes: { from: at, to: at === line.from ? line.to : at, insert }, selection: { anchor: next } });
  return true;
}

const INLINE_MARKERS = [
  /\*\*(.+?)\*\*/g, /(^|[^\w])__(.+?)__(?!\w)/g, /==(.+?)==/g, /~~(.+?)~~/g,
  /`([^`]+)`/g, /\*([^*\s][^*]*?)\*/g, /(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g,
];

/** Remove inline emphasis markers plus heading/quote prefixes (keeps links and lists). */
export function stripFormatting(text) {
  return text.split('\n').map((line) => {
    let out = line.replace(/^(\s*)(?:>\s?)+/, '$1').replace(/^#{1,6}\s+/, '');
    for (const re of INLINE_MARKERS) {
      out = out.replace(re, (...m) => (m.length > 4 && typeof m[2] === 'string' ? `${m[1]}${m[2]}` : m[1]));
    }
    return out;
  }).join('\n');
}

export function clearFormatting(view) {
  let { from, to } = view.state.selection.main;
  if (from === to) {
    const line = view.state.doc.lineAt(from);
    from = line.from;
    to = line.to;
  }
  const text = view.state.sliceDoc(from, to);
  const insert = stripFormatting(text);
  if (insert === text) return true;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from, head: from + insert.length } });
  return true;
}

/** Cycle: other → UPPER → Title Case → lower. */
export function nextCase(text) {
  const upper = text.toLocaleUpperCase();
  const title = text.toLocaleLowerCase().replace(/(^|[\s\-_([{"'«])(\p{L})/gu, (_, sep, ch) => sep + ch.toLocaleUpperCase());
  if (text === upper && text !== title) return title;
  if (text === title && text !== text.toLocaleLowerCase()) return text.toLocaleLowerCase();
  return upper;
}

export function changeCase(view) {
  let { from, to } = view.state.selection.main;
  if (from === to) {
    const line = view.state.doc.lineAt(from);
    const offset = from - line.from;
    const left = /[\p{L}\p{N}]*$/u.exec(line.text.slice(0, offset))[0].length;
    const right = /^[\p{L}\p{N}]*/u.exec(line.text.slice(offset))[0].length;
    from -= left;
    to += right;
    if (from === to) return true;
  }
  const text = view.state.sliceDoc(from, to);
  const insert = nextCase(text);
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from, head: from + insert.length } });
  return true;
}

export function insertSnippet(view, text, cursorOffset) {
  const { from, to } = view.state.selection.main;
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + cursorOffset } });
  return true;
}

export function continueList(view) {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const line = view.state.doc.lineAt(sel.head);
  const m = /^(\s*)([-*+]|\d+\.)(\s+)(\[[ xX]\]\s?)?(.*)$/.exec(line.text);
  if (!m) return false;
  if (!m[5].trim()) {
    view.dispatch({ changes: { from: line.from, to: line.to, insert: '' }, selection: { anchor: line.from } });
    return true;
  }
  let marker = m[2];
  if (/^\d+\.$/.test(marker)) marker = `${parseInt(marker, 10) + 1}.`;
  const insert = `\n${m[1]}${marker}${m[3]}${m[4] ? '[ ] ' : ''}`;
  view.dispatch({ changes: { from: sel.head, to: sel.head, insert }, selection: { anchor: sel.head + insert.length } });
  return true;
}

export function wikiLinkContext(context, notes, attachments = []) {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const match = /\[\[([^\]\|#]*)$/.exec(before);
  if (!match) return null;
  const embed = before.slice(0, match.index).endsWith('!');
  const files = embed ? attachments : [];
  if (!notes.length && !files.length) return null;
  const complete = (label) => (view, _completion, applyFrom, applyTo) => {
    const insert = `${label}]]`;
    view.dispatch({
      changes: { from: applyFrom, to: applyTo, insert },
      selection: { anchor: applyFrom + insert.length },
    });
  };
  const baseCount = new Map();
  for (const file of files) {
    const base = file.relativePath.split('/').pop().toLowerCase();
    baseCount.set(base, (baseCount.get(base) || 0) + 1);
  }
  return {
    from: context.pos - match[1].length,
    options: [
      ...files.map((file) => {
        const base = file.relativePath.split('/').pop();
        const label = baseCount.get(base.toLowerCase()) > 1 ? file.relativePath : base;
        return { label, detail: label === file.relativePath ? '' : file.relativePath, type: 'variable', apply: complete(label) };
      }),
      ...notes.map((n) => ({
        label: n.name,
        detail: n.relativePath === `${n.name}.md` ? '' : n.relativePath,
        type: 'file',
        apply: complete(n.name),
      })),
    ],
    validFor: /^[^\]\|#]*$/,
  };
}
