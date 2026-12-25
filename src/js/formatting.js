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

export function wikiLinkContext(context, notes) {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const match = /\[\[([^\]\|#]*)$/.exec(before);
  if (!match || !notes.length) return null;
  return {
    from: context.pos - match[1].length,
    options: notes.map((n) => ({
      label: n.name,
      detail: n.relativePath === `${n.name}.md` ? '' : n.relativePath,
      type: 'file',
      apply: (view, _completion, applyFrom, applyTo) => {
        const insert = `${n.name}]]`;
        view.dispatch({
          changes: { from: applyFrom, to: applyTo, insert },
          selection: { anchor: applyFrom + insert.length },
        });
      },
    })),
    validFor: /^[^\]\|#]*$/,
  };
}
