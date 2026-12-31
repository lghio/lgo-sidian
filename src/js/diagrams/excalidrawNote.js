// Obsidian Excalidraw plugin notes (`Name.excalidraw.md`): YAML marker
// `excalidraw-plugin: parsed`, a `# Excalidraw Data` section with the text
// elements, element links and embedded vault files, then the scene JSON in a
// `## Drawing` fence wrapped in `%%` comments. Everything above the data
// section belongs to the user and is kept verbatim.
import { decodeExcalidrawDrawing, findExcalidrawDrawing } from './excalidrawMarkdown.js';
import { localRaster } from './excalidrawModel.js';

export const VAULT_PATH_MIME = 'application/x-lgo-sidian-path';
const WARNING = "==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== " +
  "You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. " +
  "For more info check in plugin settings under 'Saving'";
const DATA_HEADING = /^#{1,2}[ \t]+(?:Excalidraw Data|Text Elements)[ \t]*$/m;
const SECTION = /^##[ \t]+(Embedded Files|Element Links)[ \t]*$/;
const ENTRY = /^([\w-]{1,96}):[ \t]*(\[\[[^\[\]\r\n]{1,1000}\]\])[ \t]*$/;
const WIKI = /^\[\[([^\[\]\r\n]{1,1000})\]\]$/;

export const isExcalidrawNotePath = (path) => typeof path === 'string' && /\.excalidraw\.md$/i.test(path);

/**
 * Obsidian links plugin notes without `.md`: `X.excalidraw` -> the note `X.excalidraw.md`
 * (exact vault path first, then same file name anywhere). The caller checks that no
 * native `X.excalidraw` file exists, which takes precedence as in the Rust renderer.
 */
export function excalidrawNoteFor(path, notes) {
  if (typeof path !== 'string' || !/\.excalidraw$/i.test(path) || path.includes('#')) return null;
  const wanted = `${path.replace(/^\/+/, '')}.md`.toLowerCase();
  const base = wanted.split('/').at(-1);
  const paths = (notes ?? []).map((note) => note.relativePath);
  return paths.find((p) => p.toLowerCase() === wanted) ??
    paths.find((p) => p.toLowerCase().split('/').at(-1) === base) ?? null;
}

export function emptyScene() {
  return { type: 'excalidraw', version: 2, source: 'https://github.com/zsviczian/obsidian-excalidraw-plugin',
    elements: [], appState: { gridSize: null, viewBackgroundColor: '#ffffff' }, files: {} };
}

export function newExcalidrawNote() {
  return buildExcalidrawNote(`---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n${WARNING}\n`,
    JSON.stringify(emptyScene()), new Map());
}

/** `[[Folder/Note|alias]]` -> `Folder/Note` (null for anything else). */
export function wikiTarget(link) {
  const inner = typeof link === 'string' ? WIKI.exec(link.trim())?.[1] : null;
  const target = inner?.split('|')[0].trim();
  return target || null;
}

function dataSections(text) {
  const embedded = new Map();
  const links = new Map();
  let section = null;
  for (const line of text.split('\n')) {
    const heading = SECTION.exec(line);
    if (heading) { section = heading[1]; continue; }
    if (/^#{1,6}[ \t]/.test(line) || /^[ \t]*%%[ \t]*$/.test(line)) { section = null; continue; }
    const entry = section && ENTRY.exec(line);
    if (entry) (section === 'Embedded Files' ? embedded : links).set(entry[1], wikiTarget(entry[2]));
  }
  return { embedded, links };
}

/**
 * null: an ordinary note (no plugin marker). Otherwise `{ json, embedded }` where
 * `embedded` maps a scene file id to its vault link target, or `{ message }` when
 * the drawing data cannot be read and the note must stay in Markdown.
 */
export function parseExcalidrawNote(content) {
  if (typeof content !== 'string') return null;
  const text = content.replace(/\r\n?/g, '\n');
  const block = findExcalidrawDrawing(text);
  if (!block) return null;
  if (block.message) {
    // A marked note without any Drawing heading is a brand-new or emptied drawing.
    return /^#{1,6}[ \t]+Drawing[ \t]*$/m.test(text) ? block : { json: JSON.stringify(emptyScene()), embedded: new Map() };
  }
  const drawing = decodeExcalidrawDrawing(block);
  if (drawing.message) return drawing;
  try { JSON.parse(drawing.json); } catch { return { message: 'diagramPreviewUnavailable' }; }
  return { json: drawing.json, embedded: dataSections(text.slice(0, block.from)).embedded };
}

const RASTER = new Set(['image/png', 'image/jpeg']);

export function rasterDataUrl(bytes, type) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

/**
 * Scene files for the `Embedded Files` of a drawing note (PNG/JPEG vault images).
 * Missing or unreadable images are skipped: their elements stay untouched.
 */
export async function loadEmbeddedFiles(embedded, { resolveFile, readImage }) {
  const files = {};
  await Promise.all([...(embedded ?? [])].map(async ([id, target]) => {
    const path = target ? resolveFile(target) : null;
    if (!path) return;
    try {
      const { type, bytes } = await readImage(path);
      if (!RASTER.has(type)) return;
      const url = rasterDataUrl(bytes, type);
      if (localRaster(url, type)) files[id] = { id, mimeType: type, dataURL: url, created: Date.now() };
    } catch { /* Missing image. */ }
  }));
  return files;
}

function userHead(text) {
  const block = findExcalidrawDrawing(text);
  let head = block && !block.message ? text.slice(0, block.from) : text;
  const data = DATA_HEADING.exec(head);
  if (data) head = head.slice(0, data.index);
  head = head.replace(/\s+$/, '');
  // Drop a dangling `%%` that opened the data section we regenerate.
  const markers = head.split('\n').filter((line) => /^[ \t]*%%[ \t]*$/.test(line)).length;
  if (markers % 2) head = head.replace(/\n?[ \t]*%%[ \t]*$/, '').replace(/\s+$/, '');
  return head;
}

const textOf = (el) => String(el.rawText ?? el.originalText ?? el.text ?? '').replace(/\r\n?/g, '\n');

/**
 * Rewrite the plugin data of `original` for `sceneJson`. `embedded` maps file ids to
 * vault link targets; only ids still used by an image element are written.
 */
export function buildExcalidrawNote(original, sceneJson, embedded) {
  const scene = JSON.parse(sceneJson);
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const live = elements.filter((el) => el && !el.isDeleted);
  const used = new Set(elements.filter((el) => el?.type === 'image').map((el) => el.fileId));
  const parts = [userHead(String(original ?? '').replace(/\r\n?/g, '\n')), '', '', '# Excalidraw Data', '', '## Text Elements'];
  for (const el of live) {
    if (el.type === 'text' && textOf(el).trim()) parts.push(`${textOf(el)} ^${el.id}`, '');
  }
  const links = live.filter((el) => wikiTarget(el.link));
  if (links.length) {
    parts.push('## Element Links');
    for (const el of links) parts.push(`${el.id}: ${el.link.trim()}`, '');
  }
  const files = [...embedded].filter(([id, target]) => used.has(id) && target);
  if (files.length) {
    parts.push('## Embedded Files');
    for (const [id, target] of files) parts.push(`${id}: [[${target}]]`, '');
  }
  // Images live in the vault, not inline in the scene, as in the plugin.
  const json = JSON.stringify({ ...scene, files: {} }, null, '\t').replace(/`/g, '\\u0060');
  parts.push('%%', '## Drawing', '```json', json, '```', '%%', '');
  return parts.join('\n');
}
