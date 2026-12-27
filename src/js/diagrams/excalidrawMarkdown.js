import { markdownLanguage } from '@codemirror/lang-markdown';
import { MAX_DIAGRAM_BYTES, utf8Length } from './paths.js';

const PLUGIN_KEY = /^(?:excalidraw-plugin|'excalidraw-plugin'|"excalidraw-plugin")$/;
const PLUGIN_VALUE = /^(?:parsed|raw|'(?:parsed|raw)'|"(?:parsed|raw)")(?:[ \t]+#.*)?[ \t]*$/;
const FIELD = /^([^:]+?)[ \t]*:(?:[ \t]+(.*)|$)/;
const INLINE_VALUE = new Map([
  ['[', /\](?:[ \t]+#.*)?[ \t]*$/], ['{', /\}(?:[ \t]+#.*)?[ \t]*$/],
  ["'", /^'(?:[^']|'')*'(?:[ \t]+#.*)?[ \t]*$/], ['"', /^"(?:[^"\\]|\\.)*"(?:[ \t]+#.*)?[ \t]*$/],
]);

function drawingBody(content) {
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!/^---[ \t]*\n/.test(lines)) return null;
  const start = lines.indexOf('\n') + 1;
  const end = /^---[ \t]*$/gm;
  end.lastIndex = start;
  const closing = end.exec(lines);
  if (!closing) return null;

  // Recognize the plugin's top-level scalar, not nested metadata or a string
  // containing it. Fail closed on frontmatter outside the simple mapping
  // form rather than interpreting a multiline flow/quoted value as fields.
  let marked = false;
  for (const line of lines.slice(start, closing.index).split('\n')) {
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
  return marked ? lines.slice(end.lastIndex) : null;
}

/** null: keep the normal Markdown embed; otherwise handle the marked drawing. */
export function extractExcalidrawDrawing(content) {
  if (typeof content !== 'string' || content.length > MAX_DIAGRAM_BYTES ||
      utf8Length(content) > MAX_DIAGRAM_BYTES) return null;
  const body = drawingBody(content);
  if (body === null) return null;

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
    if (fence?.name === 'Paragraph' && source(fence).trim() === '%%') fence = fence.nextSibling;
    if (fence?.name !== 'FencedCode') continue;
    const marks = fence.getChildren('CodeMark');
    const info = fence.getChild('CodeInfo');
    if (marks.length !== 2 || !info) continue;
    const language = source(info).trim();
    if (language !== 'compressed-json' && language !== 'json') continue;
    if (result) return { message: 'diagramPreviewUnavailable' };
    // The installed SDK has no output-bounded decoder for this plugin format.
    result = language === 'compressed-json' ? { message: 'diagramMarkdownExport' }
      : { json: body.slice(body.indexOf('\n', marks[0].to) + 1, marks[1].from).trim() };
  }
  return result ?? { message: 'diagramPreviewUnavailable' };
}
