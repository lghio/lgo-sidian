// Compteur de mots / caractères de la note active (hors frontmatter YAML).
// Module pur : aucune dépendance DOM ni CodeMirror, testé dans tests/wordCount.test.mjs.

/** Offset du début du corps : saute un BOM et un frontmatter `---` … `---` fermé,
 * avec la même règle que `strip_frontmatter` côté Rust (lignes exactement `---`). */
export function frontmatterBodyStart(text) {
  if (typeof text !== 'string') return 0;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const lineEnd = (from) => {
    const i = text.indexOf('\n', from);
    return i < 0 ? text.length : i;
  };
  const line = (from, to) => text.slice(from, to).replace(/\r$/, '');
  let end = lineEnd(start);
  if (line(start, end) !== '---' || end >= text.length) return start;
  for (let from = end + 1; from <= text.length; from = end + 1) {
    end = lineEnd(from);
    if (line(from, end) === '---') return Math.min(end + 1, text.length);
    if (end >= text.length) break;
  }
  return start;
}

// Lettres (accents compris, y compris combinants), chiffres ; « l’été », « peut-être »,
// « 3.14 » ou « snake_case » comptent pour un mot. La ponctuation et la syntaxe Markdown
// (#, *, -, >, |) ne sont jamais des mots.
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’._-][\p{L}\p{M}\p{N}]+)*/gu;

/** Mots et caractères d'un texte. Les caractères sont des points de code après
 * normalisation NFC (« é » décomposé = 1), sauts de ligne exclus, espaces inclus. */
export function countText(text) {
  if (!text) return { words: 0, chars: 0 };
  let words = 0;
  WORD.lastIndex = 0;
  while (WORD.exec(text)) words += 1;
  const normalized = text.normalize('NFC');
  let chars = 0;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 10 || code === 13 || (code >= 0xdc00 && code <= 0xdfff)) continue;
    chars += 1;
  }
  return { words, chars };
}

/** Statistiques de la note, ou de la sélection non vide (plages `{ from, to }` en offsets
 * du texte). Le frontmatter est toujours exclu, y compris d'une sélection qui le couvre. */
export function noteStats(text, ranges = []) {
  const source = typeof text === 'string' ? text : '';
  const body = frontmatterBodyStart(source);
  const selected = (ranges || []).filter((range) => range && range.to > range.from);
  if (!selected.length) return { ...countText(source.slice(body)), selection: false };
  let words = 0;
  let chars = 0;
  for (const { from, to } of selected) {
    const part = countText(source.slice(Math.max(from, body), Math.max(to, body)));
    words += part.words;
    chars += part.chars;
  }
  return { words, chars, selection: true };
}

/** Pluriel FR (0 et 1 au singulier) / EN (1 seul au singulier). */
export function isSingular(count, lang) {
  return lang === 'en' ? count === 1 : count < 2;
}

/** « 1 234 mots · 5 678 caractères » ; `translate` reçoit une clé de messages.js. */
export function formatNoteStats({ words, chars }, translate, lang) {
  const number = new Intl.NumberFormat(lang === 'en' ? 'en' : 'fr');
  const part = (count, one, other) =>
    translate(isSingular(count, lang) ? one : other).replace('{count}', number.format(count));
  return `${part(words, 'wordCountWordsOne', 'wordCountWordsOther')} · ${part(chars, 'wordCountCharsOne', 'wordCountCharsOther')}`;
}
