import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';

const MAX_VISIBLE_TEXT = 16_384;
const MAX_VISIBLE_RANGES = 128;
const MAX_FRONTMATTER = 16_384;
const prose = /^(?:Paragraph|ATXHeading[1-6]|SetextHeading[12]|Task|TableCell)$/;
const ignored = new Set([
  'InlineCode', 'Autolink', 'URL', 'LinkTitle', 'LinkLabel', 'HTMLTag',
  'Comment', 'ProcessingInstruction', 'Entity', 'Escape', 'TaskMarker',
]);
const ignoredBlocks = new Set([
  'CodeBlock', 'FencedCode', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock', 'LinkReference',
]);

function frontmatterEnd(doc) {
  if (!/^\uFEFF?---\n/.test(doc.sliceString(0, 5))) return 0;
  const head = doc.sliceString(0, MAX_FRONTMATTER + 1);
  const start = head.indexOf('\n') + 1;
  // Match the exact --- delimiter used by the renderer. Bound metadata lookback
  // independently of note size; it is never sent to the worker.
  const end = /^---(?=\n|$)/m.exec(head.slice(start));
  if (end && (start + end.index + 3 < head.length || head.length === doc.length)) {
    return start + end.index + 3;
  }
  // Don't check potentially sensitive metadata with an unusually distant closer.
  return head.length < doc.length ? doc.length : 0;
}

/** Project only drawn Markdown source, grouped by the incremental parse's blocks. */
export function visibleSpellcheckParagraphs(state, ranges) {
  const { doc } = state;
  const tree = syntaxTree(state);
  const firstProse = frontmatterEnd(doc);
  const byBlock = new Map();
  let remaining = MAX_VISIBLE_TEXT;

  for (const range of ranges.slice(0, MAX_VISIBLE_RANGES)) {
    const from = Math.max(range.from, firstProse);
    const to = Math.min(range.to, from + remaining);
    if (from >= to || !syntaxTreeAvailable(state, to)) continue;
    remaining -= to - from;
    let piece = null;
    let blockEnd;

    tree.iterate({
      from, to,
      enter(node) {
        if (ignoredBlocks.has(node.name)) return false;
        if (piece) {
          if (ignored.has(node.name)) {
            const start = Math.max(piece.from, node.from);
            const end = Math.min(piece.from + piece.text.length, node.to);
            if (start < end) piece.ignored.push([start - piece.from, end - piece.from]);
            return false;
          }
          return;
        }
        if (!prose.test(node.name)) return;
        const start = Math.max(from, node.from);
        const end = Math.min(to, node.to);
        if (start >= end) return false;
        blockEnd = node.to;
        piece = {
          from: start,
          text: doc.sliceString(start, end),
          leftCut: start > node.from && /\S\S/.test(doc.sliceString(start - 1, start + 1)),
          rightCut: end < node.to && /\S\S/.test(doc.sliceString(end - 1, end + 1)),
          ignored: [],
        };
        if (!byBlock.has(node.from)) byBlock.set(node.from, []);
        byBlock.get(node.from).push(piece);
      },
      leave(node) {
        if (piece && node.to === blockEnd && prose.test(node.name)) piece = null;
      },
    });
    if (!remaining) break;
  }
  return [...byBlock.values()];
}
