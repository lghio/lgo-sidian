// Plan de la note (Outline) : titres H1–H6 de la note active.
// Analyse avec le parseur Markdown Lezer (le même que CodeMirror) : les titres dans
// un bloc de code (clôturé ou indenté), un bloc HTML ou le frontmatter sont ignorés.
// Seuls les titres de premier niveau du document sont listés (pas ceux d'une
// citation ou d'une liste), comme le plan d'Obsidian et l'ordre des <hN> de l'aperçu.
import { markdownLanguage } from '@codemirror/lang-markdown';
import { frontmatterBodyStart } from './wordCount.js';

const ATX = /^ATXHeading([1-6])$/;
const SETEXT = /^SetextHeading([12])$/;

/** Texte lisible d'un titre : liens internes/externes réduits à leur libellé,
 * marques d'emphase et de code retirées. */
export function cleanHeadingText(raw) {
  return String(raw)
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
    .replace(/!?\[\[([^\]]*)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|==)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?=\S)(.+?)(?<=\S)[*_](?![\w*])/g, '$1$2')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Titres de premier niveau de `text`, dans l'ordre :
 * `{ level, text, line, index }` — `line` 0-based dans `text`, `index` rang du titre
 * parmi tous les titres de premier niveau (vides compris) pour retrouver le <hN>
 * correspondant de l'aperçu. Les titres vides ne sont pas renvoyés.
 */
export function extractHeadings(text) {
  if (typeof text !== 'string' || !text) return [];
  const bodyStart = frontmatterBodyStart(text);
  const body = text.slice(bodyStart);
  const tree = markdownLanguage.parser.parse(body);
  const headings = [];
  let line = 0;
  let scanned = 0;
  const lineAt = (offset) => {
    const target = bodyStart + offset;
    for (let i = text.indexOf('\n', scanned); i >= 0 && i < target; i = text.indexOf('\n', i + 1)) line += 1;
    scanned = target;
    return line;
  };
  let index = 0;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const atx = ATX.exec(node.name);
    const setext = !atx && SETEXT.exec(node.name);
    if (!atx && !setext) continue;
    const marks = node.node.getChildren('HeaderMark');
    let from = node.from;
    let to = node.to;
    if (atx) {
      if (marks[0]) from = marks[0].to;
      if (marks.length > 1) to = marks[marks.length - 1].from;
    } else if (marks.length) {
      to = marks[marks.length - 1].from;
    }
    const value = cleanHeadingText(body.slice(from, to));
    const position = index++;
    const headingLine = lineAt(node.from);
    if (!value) continue;
    headings.push({ level: Number((atx || setext)[1]), text: value, line: headingLine, index: position });
  }
  return headings;
}

/** Rang du titre courant : dernier titre situé sur ou avant `line` (0-based), sinon -1. */
export function activeHeadingIndex(headings, line) {
  let active = -1;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].line > line) break;
    active = i;
  }
  return active;
}

/** Retrait visuel : profondeur relative au plus petit niveau présent (0 pour le plus haut). */
export function headingDepths(headings) {
  const min = headings.reduce((low, heading) => Math.min(low, heading.level), 6);
  return headings.map((heading) => heading.level - min);
}

/** Clé stable pour éviter de reconstruire le plan quand seuls d'autres caractères changent. */
export function outlineKey(headings) {
  return headings.map((heading) => `${heading.level}:${heading.line}:${heading.text}`).join('\n');
}
