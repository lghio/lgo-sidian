import { t } from './i18n.js';
import { diagramFormat } from './diagrams/paths.js';
import { syntaxTree } from '@codemirror/language';

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|bmp)$/i;
const EMBED = /^!\[\[([^\[\]|\r\n]+)(?:\|[^\[\]\r\n]*)?\]\]$/;

export function isNoteEmbed(text) {
  const target = EMBED.exec(text)?.[1];
  return Boolean(target?.trim() && !IMAGE.test(target.trim()));
}

export function isBlockNoteEmbed(line) {
  // Four spaces/a tab at the start is Markdown indented code.
  const text = line.trim();
  return /^ {0,3}!/.test(line) && isNoteEmbed(text) && !diagramFormat(EMBED.exec(text)?.[1].trim());
}

const EMBED_EXCLUDED_NODES = new Set(['InlineCode', 'CodeBlock', 'FencedCode', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock']);

export function frontmatterEnd(doc) {
  if (doc.line(1).text.trim() !== '---') return 0;
  for (let i = 2; i <= doc.lines; i++) {
    if (doc.line(i).text.trim() === '---') return i;
  }
  return 0;
}

export function isInExcludedMarkdown(state, pos, tree = syntaxTree(state)) {
  for (let node = tree.resolve(pos, 1); node; node = node.parent) {
    if (EMBED_EXCLUDED_NODES.has(node.name)) return true;
  }
  return false;
}

const ERROR_LABELS = new Map([
  ['missing', 'embedMissing'],
  ['missing-file', 'embedFileMissing'],
  ['cycle', 'embedCycle'],
  ['depth', 'embedDepth'],
  ['invalid', 'embedInvalid'],
]);

export function translateEmbedErrors(root, translate = t) {
  for (const el of root.querySelectorAll('[data-embed-error]')) {
    const key = ERROR_LABELS.get(el.dataset.embedError);
    if (!key) continue;
    const target = el.dataset.embedTarget;
    el.textContent = target ? `${translate(key)} ${target}` : translate(key);
  }
}

/** Scoped to one note/vault/render revision. Share duplicate requests and cursor toggles. */
export function memoizeEmbedRenderer(render) {
  const cache = new Map();
  return (line) => {
    if (!cache.has(line)) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      const result = Promise.resolve().then(() => render(line));
      cache.set(line, result);
      void result.catch(() => { if (cache.get(line) === result) cache.delete(line); });
    }
    return cache.get(line);
  };
}
