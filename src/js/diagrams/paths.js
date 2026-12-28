export const MAX_DIAGRAM_BYTES = 2 * 1024 * 1024;
export const utf8Length = (text) => new TextEncoder().encode(text).length;
const EXTENSION = /\.(drawio|excalidraw)$/i;
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i;
const IGNORED = /^(?:node_modules|target|thumbs\.db)$/i;
const BLOCK = /^ {0,3}!\[\[([^|\[\]\r\n]+)(?:\|[^\[\]\r\n]*)?\]\][ \t]*$/u;

export function diagramFormat(path) {
  return EXTENSION.exec(path)?.[1].toLowerCase();
}

export function isDiagramPath(path) {
  return Boolean(diagramFormat(path) && utf8Length(path) <= 4096 &&
    path.split('/').every((part) => part.length && utf8Length(part) <= 255 &&
      !/^[ .]|[ .]$|[\\:*?"<>|#[\]\p{Cc}]|\.tmp\.md$/iu.test(part) &&
      !IGNORED.test(part) &&
      !DEVICE.test(part.split('.')[0].trimEnd())));
}

export function decodeDiagramLink(href) {
  if (!href?.startsWith('vault-diagram:')) return null;
  try {
    const path = decodeURIComponent(href.slice('vault-diagram:'.length));
    return isDiagramPath(path) ? path : null;
  } catch { return null; }
}

export function isBlockDiagramEmbed(line) {
  const target = BLOCK.exec(line)?.[1].trim();
  return Boolean(target && diagramFormat(target));
}

export function blockDrawioPath(line) {
  const target = BLOCK.exec(line)?.[1].trim();
  return target && diagramFormat(target) === 'drawio' && isDiagramPath(target) ? target : null;
}
