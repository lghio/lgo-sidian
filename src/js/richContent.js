// Helpers purs pour Mermaid et les maths (aucun DOM, aucune dépendance) :
// détection Obsidian/MathJax des délimiteurs `$…$` / `$$…$$` pour le Live Preview,
// mêmes règles que l'extension `math_dollars` de comrak côté Rust (Lecture/Split).

const SPACE = /\s/;
const DIGIT = /[0-9]/;

/** Longueur d'une suite de `ch` à partir de `i`. */
function runLength(text, i, ch) {
  let j = i;
  while (text[j] === ch) j++;
  return j - i;
}

/**
 * Expressions mathématiques d'une ligne : `[{ from, to, tex, display }]` (indices
 * dans `text`). `$` ouvrant non suivi d'un espace, `$` fermant non précédé d'un
 * espace ni suivi d'un chiffre, `\$` littéral, jamais dans un code inline.
 */
export function findInlineMath(text) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') {
      const ticks = runLength(text, i, '`');
      let j = i + ticks;
      let close = -1;
      while (j < text.length) {
        if (text[j] === '`') {
          const run = runLength(text, j, '`');
          if (run === ticks) { close = j + run; break; }
          j += run;
        } else j++;
      }
      i = close === -1 ? i + ticks : close;
      continue;
    }
    if (ch !== '$') { i++; continue; }
    const dollars = runLength(text, i, '$');
    if (dollars > 2) { i += dollars; continue; }
    const end = dollars === 2 ? closeDisplay(text, i + 2) : closeInline(text, i + 1);
    if (end === -1) { i += dollars; continue; }
    found.push({ from: i, to: end, tex: text.slice(i + dollars, end - dollars), display: dollars === 2 });
    i = end;
  }
  return found;
}

function closeDisplay(text, start) {
  const close = text.indexOf('$$', start);
  return close > start ? close + 2 : -1;
}

function closeInline(text, start) {
  if (start >= text.length || SPACE.test(text[start])) return -1;
  for (let j = start; j < text.length; j++) {
    if (text[j] !== '$') continue;
    const before = text[j - 1];
    if (before === '\\') continue; // `\$` à l'intérieur de la formule.
    if (j === start || SPACE.test(before)) return -1;
    if (DIGIT.test(text[j + 1] ?? '')) return -1;
    return j + 1;
  }
  return -1;
}

/**
 * Bloc `$$` multi-lignes commençant à `lines[index]` (objets `{ text }`) :
 * `{ end, tex }` (index de la ligne fermante) ou null. Comme dans un paragraphe
 * Markdown, une ligne vide interrompt le bloc.
 */
export function mathBlockAt(lines, index) {
  const first = lines[index]?.text.trim() ?? '';
  if (!first.startsWith('$$') || first.startsWith('$$$')) return null;
  const head = first.slice(2);
  if (head.includes('$$')) {
    // `$$x$$` seul sur sa ligne : formule centrée sur une ligne.
    const close = first.indexOf('$$', 2);
    return close > 2 && close === first.length - 2 ? { end: index, tex: first.slice(2, -2) } : null;
  }
  const body = [head];
  for (let j = index + 1; j < lines.length; j++) {
    const text = lines[j].text;
    if (!text.trim()) return null;
    const close = text.indexOf('$$');
    if (close !== -1) {
      if (text.slice(close + 2).trim()) return null;
      body.push(text.slice(0, close));
      const tex = body.join('\n');
      return tex.trim() ? { end: j, tex } : null;
    }
    body.push(text);
  }
  return null;
}

/** Thème Mermaid correspondant au thème de l'application. */
export function mermaidTheme(dark) {
  return dark ? 'dark' : 'default';
}

/** Première ligne utile d'une erreur KaTeX/Mermaid, bornée. */
export function shortErrorMessage(error, max = 160) {
  const raw = String(error?.message ?? error ?? '').replace(/^KaTeX parse error:\s*/, '');
  const line = raw.split('\n').map((part) => part.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function isMermaidFence(lang) {
  return String(lang).split(/\s+/)[0].toLowerCase() === 'mermaid';
}

/** Cache LRU minimal (Map ordonnée). */
export function createLru(limit) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value);
    },
    get size() { return map.size; },
  };
}
