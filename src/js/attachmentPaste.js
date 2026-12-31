// Coller / déposer une image dans l'éditeur (comme Obsidian) : helpers purs
// (nom de fichier, dossier de destination, texte du lien) + préférence locale.
import { attachmentMime } from './attachments.js';

/** Same limit as the Rust core (`MAX_UPLOAD_BYTES`). */
export const MAX_ATTACHMENT_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_FOLDER_MODES = Object.freeze(['note', 'root', 'folder']);
export const DEFAULT_ATTACHMENT_SUBFOLDER = 'attachments';
const STORAGE_KEY = 'attachmentFolder.v1';
const MIME_EXTENSIONS = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'],
  ['image/webp', 'webp'], ['image/bmp', 'bmp'],
]);
// Forbidden on Windows or inside `![[…]]` (Obsidian also refuses `[]#^|`).
const INVALID_NAME_CHAR = /[\u0000-\u001f\u007f\\/:*?"<>|[\]#^]/;
const INVALID_NAME_CHARS = new RegExp(INVALID_NAME_CHAR.source, 'g');
const MAX_NAME_BYTES = 200;

// SVG is listed/previewed but never written by paste or drop (backend refuses it).
export const isSupportedImageName = (name) => {
  const mime = attachmentMime(name);
  return Boolean(mime?.startsWith('image/') && mime !== 'image/svg+xml');
};

const pad = (value) => String(value).padStart(2, '0');

/** Obsidian-style `Pasted image YYYYMMDDHHmmss.ext` (local time). */
export function pastedImageName(date, mime = 'image/png') {
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `Pasted image ${stamp}.${MIME_EXTENSIONS.get(mime) ?? 'png'}`;
}

// ---- Paste Image Rename (Obsidian plugin) ----
const PASTE_PATTERN_KEY = 'pasteImageName.v1';
export const DEFAULT_PASTE_PATTERN = '{{DATE:YYYY_MM_DD-HH[h]mm}}-{{fileName}}';
const MAX_PATTERN_LENGTH = 200;
const DATE_TOKENS = /\[([^\]]*)\]|YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s/g;

/** Subset of moment.js formats used by Paste Image Rename: YYYY YY MM M DD D HH H mm m ss s and `[literal]`. */
export function formatPasteDate(format, date) {
  const values = {
    YYYY: String(date.getFullYear()), YY: String(date.getFullYear()).slice(-2),
    MM: pad(date.getMonth() + 1), M: String(date.getMonth() + 1),
    DD: pad(date.getDate()), D: String(date.getDate()),
    HH: pad(date.getHours()), H: String(date.getHours()),
    mm: pad(date.getMinutes()), m: String(date.getMinutes()),
    ss: pad(date.getSeconds()), s: String(date.getSeconds()),
  };
  return String(format).replace(DATE_TOKENS, (token, literal) => literal ?? values[token]);
}

/** `imageNameKey` from the note's YAML frontmatter, if it is a plain scalar. */
export function frontmatterImageNameKey(content) {
  const block = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(String(content ?? ''));
  const line = block && /^imageNameKey:[ \t]*(.*)$/m.exec(block[1]);
  if (!line) return '';
  return line[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

/** Expanded file stem (no extension) for a pasted image; never empty. */
export function expandPasteName(pattern, { date = new Date(), fileName = '', imageNameKey = '' } = {}) {
  const stem = String(pattern || DEFAULT_PASTE_PATTERN)
    .replace(/\{\{DATE(?::([^}]*))?\}\}/g, (_, format) => formatPasteDate(format || 'YYYYMMDDHHmmss', date))
    .replace(/\{\{fileName\}\}/g, String(fileName).replace(/\.md$/i, ''))
    .replace(/\{\{imageNameKey\}\}/g, imageNameKey)
    .replace(INVALID_NAME_CHARS, '-').trim();
  const clean = sanitizeAttachmentName(`${stem || 'image'}.png`);
  return clean.endsWith('.png') && clean.length > 4 ? clean.slice(0, -4) : 'image';
}

/** `stem.ext`, then `stem-1.ext`, `stem-2.ext`… until the name is free (case-insensitive). */
export function uniquePasteName(stem, extension, taken = []) {
  const used = new Set([...taken].map((name) => String(name).toLowerCase()));
  for (let index = 0; ; index += 1) {
    const name = `${index ? `${stem}-${index}` : stem}.${extension}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

export function normalizePastePattern(value) {
  const pattern = String(value ?? '').trim();
  return pattern && pattern.length <= MAX_PATTERN_LENGTH ? pattern : null;
}

/** Local to this browser/WebView, like the attachment folder. */
export function createPasteNameSettings(storage) {
  let pattern = DEFAULT_PASTE_PATTERN;
  try {
    if (storage === undefined) storage = globalThis.localStorage;
    pattern = normalizePastePattern(storage?.getItem(PASTE_PATTERN_KEY)) ?? DEFAULT_PASTE_PATTERN;
  } catch { /* Default pattern. */ }
  return {
    get: () => pattern,
    set(value) {
      const next = String(value ?? '').trim() ? normalizePastePattern(value) : DEFAULT_PASTE_PATTERN;
      if (next === null) return { changed: false, invalid: true };
      if (next === pattern) return { changed: false };
      pattern = next;
      try {
        if (next === DEFAULT_PASTE_PATTERN) storage?.removeItem(PASTE_PATTERN_KEY);
        else storage?.setItem(PASTE_PATTERN_KEY, next);
        return { changed: true, persisted: Boolean(storage) };
      } catch {
        return { changed: true, persisted: false };
      }
    },
  };
}

/** Keep a dropped file's name, minus characters a vault file or wiki link cannot hold. */
export function sanitizeAttachmentName(name, mime = '') {
  let clean = String(name ?? '').replace(INVALID_NAME_CHARS, '-').trim()
    .replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!isSupportedImageName(clean) && MIME_EXTENSIONS.has(mime)) {
    clean = `${clean || 'image'}.${MIME_EXTENSIONS.get(mime)}`;
  }
  const dot = clean.lastIndexOf('.');
  let stem = dot > 0 ? clean.slice(0, dot).trimEnd() : '';
  const extension = dot > 0 ? clean.slice(dot) : clean;
  const encoder = new TextEncoder();
  while (stem && encoder.encode(stem + extension).length > MAX_NAME_BYTES) stem = [...stem].slice(0, -1).join('').trimEnd();
  return `${stem || 'image'}${extension}`;
}

/**
 * Images to save from a paste/drop `DataTransfer`, or `null` to keep the default behaviour
 * (no file, or a paste that also carries plain text such as cells copied from a sheet).
 * `rejected` counts files of an unsupported type.
 */
export function pickImageFiles(dataTransfer, { kind = 'paste', now = new Date(), pasteStem, taken = [] } = {}) {
  const files = [...(dataTransfer?.files ?? [])];
  if (!files.length) return null;
  if (kind === 'paste' && dataTransfer.getData?.('text/plain')?.trim()) return null;
  const picked = [];
  const used = [...taken];
  let rejected = 0;
  for (const file of files) {
    let name;
    if (kind === 'paste' && MIME_EXTENSIONS.has(file.type)) {
      name = pasteStem ? uniquePasteName(pasteStem, MIME_EXTENSIONS.get(file.type), used) : pastedImageName(now, file.type);
      used.push(name);
    } else {
      name = sanitizeAttachmentName(file.name, file.type);
    }
    if (isSupportedImageName(name)) picked.push({ file, name });
    else rejected += 1;
  }
  return { files: picked, rejected };
}

/** Vault folder (`""` = root), or `null` if a fixed subfolder is not a plain relative path. */
export function normalizeAttachmentSubfolder(raw) {
  const parts = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length === 1 && !parts[0]) return null;
  for (const part of parts) {
    if (!part || /^[.\s]|[.\s]$/.test(part) || part.length > 255 || INVALID_NAME_CHAR.test(part)) return null;
  }
  return parts.join('/');
}

export function normalizeAttachmentSettings(value) {
  const mode = ATTACHMENT_FOLDER_MODES.includes(value?.mode) ? value.mode : 'note';
  const folder = normalizeAttachmentSubfolder(value?.folder) ?? DEFAULT_ATTACHMENT_SUBFOLDER;
  return { mode, folder };
}

/** Destination folder for a note: its folder (Obsidian default), the root, or a fixed subfolder. */
export function attachmentFolder(settings, notePath) {
  const { mode, folder } = normalizeAttachmentSettings(settings);
  if (mode === 'root') return '';
  if (mode === 'folder') return folder;
  const index = String(notePath ?? '').lastIndexOf('/');
  return index > 0 ? notePath.slice(0, index) : '';
}

/** Shortest form that resolves to `relativePath`: the name if unique in the vault, else the path. */
export function embedLinkTarget(relativePath, attachmentPaths = []) {
  const name = relativePath.split('/').pop();
  const folded = name.toLowerCase();
  const clash = attachmentPaths.some((path) => path !== relativePath &&
    path.split('/').pop().toLowerCase() === folded);
  return clash ? relativePath : name;
}

/** One `![[…]]` per line. */
export function attachmentLinksText(relativePaths, attachmentPaths = []) {
  return relativePaths.map((path) => `![[${embedLinkTarget(path, attachmentPaths)}]]`).join('\n');
}

const ERROR_KEYS = new Map([
  ['unsupported_attachment_type', 'imagePasteUnsupported'],
  ['invalid_attachment_format', 'imagePasteUnsupported'],
  ['attachment_too_large', 'imagePasteTooLarge'],
  ['invalid_attachment_folder', 'imagePasteInvalidFolder'],
  ['invalid_attachment_name', 'imagePasteInvalidName'],
  ['VAULT_CHANGED', 'imagePasteVaultChanged'],
]);

export function attachmentSaveErrorKey(error) {
  const code = error?.code || String(error?.message ?? error ?? '').split(':')[0];
  return ERROR_KEYS.get(code) ?? 'imagePasteFailed';
}

/** Local to this browser/WebView, like the theme and spelling choices. */
export function createAttachmentSettings(storage) {
  let value = normalizeAttachmentSettings();
  try {
    if (storage === undefined) storage = globalThis.localStorage;
    const raw = storage?.getItem(STORAGE_KEY);
    if (typeof raw === 'string') value = normalizeAttachmentSettings(JSON.parse(raw));
  } catch {
    // Missing storage or malformed setting: Obsidian default (note folder).
  }
  return {
    get: () => ({ ...value }),
    set(next) {
      const normalized = normalizeAttachmentSettings({ ...value, ...next });
      if (next?.folder !== undefined && normalizeAttachmentSubfolder(next.folder) === null) {
        return { changed: false, persisted: null, invalid: true };
      }
      if (normalized.mode === value.mode && normalized.folder === value.folder) return { changed: false, persisted: null };
      value = normalized;
      try {
        if (storage) {
          storage.setItem(STORAGE_KEY, JSON.stringify(value));
          return { changed: true, persisted: true };
        }
      } catch {
        // The setting still applies in memory.
      }
      return { changed: true, persisted: false };
    },
  };
}
