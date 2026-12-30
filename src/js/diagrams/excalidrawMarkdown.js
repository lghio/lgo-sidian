import { markdownLanguage } from '@codemirror/lang-markdown';
import { decodeCompressedJson } from './excalidrawCompression.js';
import { MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';

const PLUGIN_KEY = /^(?:excalidraw-plugin|'excalidraw-plugin'|"excalidraw-plugin")$/;
const PLUGIN_VALUE = /^(?:parsed|raw|'(?:parsed|raw)'|"(?:parsed|raw)")(?:[ \t]+#.*)?[ \t]*$/;
const FIELD = /^([^:]+?)[ \t]*:(?:[ \t]+(.*)|$)/;
const INLINE_VALUE = new Map([
  ['[', /\](?:[ \t]+#.*)?[ \t]*$/], ['{', /\}(?:[ \t]+#.*)?[ \t]*$/],
  ["'", /^'(?:[^']|'')*'(?:[ \t]+#.*)?[ \t]*$/], ['"', /^"(?:[^"\\]|\\.)*"(?:[ \t]+#.*)?[ \t]*$/],
]);

function drawingBodyStart(content) {
  const opening = /^\uFEFF?---[ \t]*\n/.exec(content);
  if (!opening) return null;
  const start = opening[0].length;
  const end = /^---[ \t]*$/gm;
  end.lastIndex = start;
  const closing = end.exec(content);
  if (!closing) return null;

  // Recognize the plugin's top-level scalar, not nested metadata or a string
  // containing it. Fail closed on frontmatter outside the simple mapping
  // form rather than interpreting a multiline flow/quoted value as fields.
  let marked = false;
  for (const line of content.slice(start, closing.index).split('\n')) {
    if (/^(?:[ \t]|#|$)/.test(line)) continue;
    const field = FIELD.exec(line);
    if (!field || /^[\[\]{},?*&!|>%@`-]/.test(field[1])) return null;
    const value = field[2] ?? '';
    const inline = INLINE_VALUE.get(value[0]);
    if (/^[&!]/.test(value) || (inline && !inline.test(value))) return null;
    if (!PLUGIN_KEY.test(field[1])) continue;
    if (marked || !PLUGIN_VALUE.test(value)) return null;
    marked = true;
  }
  return marked ? end.lastIndex : null;
}

const unavailable = () => ({ message: 'diagramPreviewUnavailable' });

/** Find the one top-level Drawing block in LF-normalized Markdown. Offsets include the
 * heading and, when matched, the surrounding standalone Obsidian comment markers. */
export function findExcalidrawDrawing(content) {
  if (typeof content !== 'string' || content.length > MAX_DIAGRAM_BYTES) return null;
  const bodyStart = drawingBodyStart(content);
  if (bodyStart === null || utf8Length(content) > MAX_DIAGRAM_BYTES) return null;

  const body = content.slice(bodyStart);
  const source = (node) => body.slice(node.from, node.to);
  const tree = markdownLanguage.parser.parse(body);
  let result;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const heading = source(node);
    const drawing = (/^ATXHeading[1-6]$/.test(node.name) &&
      /^#{1,6}[ \t]+Drawing(?:[ \t]+#+)?[ \t]*$/.test(heading)) ||
      (/^SetextHeading[12]$/.test(node.name) && /^Drawing[ \t]*\n[ \t]*[=-]+[ \t]*$/.test(heading));
    if (!drawing) continue;

    // Obsidian normally wraps the Drawing heading and/or fence in %% comments.
    // Only take a closed fence immediately under that heading, not a later
    // example or a fence under another heading, quote, list, or code block.
    let fence = node.nextSibling;
    const commented = fence?.name === 'Paragraph' && source(fence).trim() === '%%';
    if (commented) fence = fence.nextSibling;
    if (fence?.name !== 'FencedCode') continue;
    const marks = fence.getChildren('CodeMark');
    const info = fence.getChild('CodeInfo');
    if (marks.length !== 2 || !info) continue;
    const language = source(info).trim();
    if (language !== 'compressed-json' && language !== 'json') continue;
    if (result) return unavailable();
    let from = body.lastIndexOf('\n', node.from - 1) + 1;
    let to = body.indexOf('\n', fence.to);
    if (to < 0) to = body.length;
    const close = /^\n(?:[ \t]*\n)*[ \t]*%%[ \t]*(?=\n|$)/.exec(body.slice(to));
    if (close) {
      const open = !commented && /(?:^|\n)([ \t]*%%[ \t]*\n(?:[ \t]*\n)*)$/.exec(body.slice(0, from));
      if (open || commented) {
        to += close[0].length;
        if (open) from -= open[1].length;
      }
    }
    result = {
      from: bodyStart + from, to: bodyStart + to, language,
      payload: body.slice(body.indexOf('\n', marks[0].to) + 1, marks[1].from).trim(),
    };
  }
  return result ?? unavailable();
}

export function decodeExcalidrawDrawing(block) {
  if (block.language !== 'compressed-json') return { json: block.payload };
  try {
    const json = decodeCompressedJson(block.payload);
    return utf8Length(json) <= MAX_DIAGRAM_BYTES ? { json } : unavailable();
  } catch {
    return unavailable();
  }
}

/** null: keep the normal Markdown embed; otherwise handle the marked drawing. */
export function extractExcalidrawDrawing(content) {
  if (typeof content !== 'string' || content.length > MAX_DIAGRAM_BYTES) return null;
  const block = findExcalidrawDrawing(content.replace(/\r\n?/g, '\n'));
  if (!block || block.message) return block;
  const drawing = decodeExcalidrawDrawing(block);
  // Keep the existing export advice in Markdown embeds that cannot be decoded.
  return block.language === 'compressed-json' && drawing.message ? { message: 'diagramMarkdownExport' } : drawing;
}
