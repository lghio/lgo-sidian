import { ensureSyntaxTree } from '@codemirror/language';
import { frontmatterEnd, isInExcludedMarkdown } from '../embeds.js';
import { diagramFormat } from './paths.js';

export function newDiagramPath(format) {
  // getRandomValues also works on local HTTP origins without a secure context.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `Diagram-${id}.${format}`;
}

export function planDiagramEmbed(state, path) {
  const { doc } = state;
  const from = state.selection.main.head;
  const line = doc.lineAt(from);
  if (state.readOnly || line.number <= frontmatterEnd(doc)) return null;
  const tree = ensureSyntaxTree(state, line.to);
  if (!tree || isInExcludedMarkdown(state, from === line.to && from > line.from ? from - 1 : from, tree)) return null;

  const before = doc.sliceString(Math.max(0, from - 2), from);
  const after = doc.sliceString(from, from + 2);
  const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const suffix = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const embed = `![[${path}]]`;
  const anchor = from + prefix.length;
  const changes = { from, insert: prefix + embed + suffix };
  // Splitting Markdown can change its parse (for example near a fence).
  const candidate = state.update({ changes }).state;
  const candidateTree = ensureSyntaxTree(candidate, anchor + embed.length);
  if (!candidateTree ||
      candidate.doc.lineAt(anchor).number <= frontmatterEnd(candidate.doc) ||
      isInExcludedMarkdown(candidate, anchor, candidateTree)) return null;
  return { changes, anchor, cursor: anchor + embed.length + suffix.length };
}

export async function createEmbeddedDiagram({ path, root, loadEngine, create, isCurrent, insert, open }) {
  const engine = await loadEngine(diagramFormat(path));
  if (!isCurrent()) return 'stale';
  const diagram = await create(path, engine.empty(), root);
  // Creation and the Markdown save are separate operations. Never insert into
  // another note or delete the file if the original insertion is now stale.
  if (!isCurrent()) return 'detached';
  const position = insert();
  if (position == null) return 'detached';
  open(diagram, position);
  return 'opened';
}
