// Éditeur de propriétés (frontmatter YAML) — module pur, sans DOM ni CodeMirror.
// Testé dans tests/properties.test.mjs.
//
// Seul un sous-ensemble « plat » du YAML est éditable (celui qu'écrit Obsidian) :
//   key: scalaire            (texte, nombre, date, booléen, null, "quoté" ou 'quoté')
//   key: [a, "b, c"]         (liste en ligne)
//   key:\n  - a\n  - b       (liste en bloc)
// avec lignes vides et commentaires `#` entre les clés. Toute autre structure (map
// imbriquée, scalaire multi-ligne, bloc `|`/`>`, ancre, alias, tag `!`, clé dupliquée,
// YAML invalide) rend le frontmatter non éditable : il reste en source brute, jamais
// réécrit. Une modification ne remplace que les lignes de la clé concernée ; le reste
// (autres clés, ordre, commentaires, espacement, fins de ligne CRLF) est conservé à l'octet.

const BOM = '\uFEFF';

export const PROPERTY_TYPES = Object.freeze(['text', 'number', 'date', 'datetime', 'checkbox', 'list', 'tags']);

/** Fin de ligne dominante d'un texte (CRLF si présente). */
export function detectEol(text) {
  return /\r\n/.test(text) ? '\r\n' : '\n';
}

function lineAt(text, from) {
  const nl = text.indexOf('\n', from);
  const end = nl < 0 ? text.length : nl;
  const to = end > from && text[end - 1] === '\r' ? end - 1 : end;
  return { from, to, next: nl < 0 ? text.length : nl + 1, text: text.slice(from, to), last: nl < 0 };
}

/**
 * Bloc frontmatter, même règle que `strip_frontmatter` (Rust) : BOM optionnel, première
 * ligne exactement `---` suivie d'un saut de ligne, fermé par une ligne exactement `---`.
 * Renvoie null sans frontmatter fermé.
 */
export function findFrontmatter(text) {
  if (typeof text !== 'string') return null;
  const start = text.startsWith(BOM) ? 1 : 0;
  const open = lineAt(text, start);
  if (open.text !== '---' || open.last) return null;
  const lines = [];
  for (let from = open.next; from <= text.length;) {
    const line = lineAt(text, from);
    if (line.text === '---') {
      return {
        from: start,
        innerFrom: open.next,
        closeFrom: line.from,
        to: line.to,
        bodyStart: line.next,
        eol: text.slice(open.to, open.next),
        lines,
      };
    }
    lines.push(line);
    if (line.last) break;
    from = line.next;
  }
  return null;
}

// ---- Lecture des scalaires ----

const BOOL = /^(?:true|True|TRUE|false|False|FALSE)$/;
const NULL = /^(?:~|null|Null|NULL)$/;
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
// Clé simple non quotée (les clés quotées ou complexes ne sont pas prises en charge).
const KEY_LINE = /^([^\s#'"[\]{},&*!|>%@`?:-][^:\r\n]*?)[ \t]*:(?=[ \t]|$)(.*)$/u;
const ITEM_LINE = /^([ \t]*)-(?:[ \t]+(.*)|[ \t]*)$/;

class Unsupported extends Error {}
const fail = (reason) => { throw new Unsupported(reason); };

function decodeDouble(body) {
  return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, esc) => {
    switch (esc[0]) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case '0': return '\0';
      case '"': return '"';
      case '\\': return '\\';
      case '/': return '/';
      case ' ': return ' ';
      case 'x': case 'u': case 'U': return String.fromCodePoint(parseInt(esc.slice(1), 16));
      default: return fail('escape');
    }
  });
}

/** Scalaire quoté au début de `raw` : `{ value, end }` (fin après le guillemet fermant). */
function readQuoted(raw) {
  const quote = raw[0];
  for (let i = 1; i < raw.length; i++) {
    if (quote === '"' && raw[i] === '\\') { i++; continue; }
    if (raw[i] !== quote) continue;
    if (quote === "'" && raw[i + 1] === "'") { i++; continue; }
    const body = raw.slice(1, i);
    return { value: quote === '"' ? decodeDouble(body) : body.replace(/''/g, "'"), end: i + 1 };
  }
  return fail('unterminated');
}

/** Valeur d'une ligne `key: …` : `{ kind: 'empty'|'scalar'|'flow', … , comment }`. */
function readValue(raw) {
  const text = raw.replace(/^[ \t]+/, '');
  if (!text || text.startsWith('#')) return { kind: 'empty', comment: raw.slice(0, raw.length) };
  const first = text[0];
  if (first === '"' || first === "'") {
    const { value, end } = readQuoted(text);
    const rest = text.slice(end);
    if (!/^(?:[ \t]+#.*|[ \t]*)$/.test(rest)) fail('after-quote');
    return { kind: 'scalar', value, quoted: true, comment: rest.trimEnd() ? rest : '' };
  }
  if (first === '[') {
    const { items, end } = readFlow(text);
    const rest = text.slice(end);
    if (!/^(?:[ \t]+#.*|[ \t]*)$/.test(rest)) fail('after-flow');
    return { kind: 'flow', items, comment: rest.trimEnd() ? rest : '' };
  }
  if ('{|>&*!%@`'.includes(first)) fail('complex');
  if (/^[-?:](?:[ \t]|$)/.test(text)) fail('indicator');
  const hash = text.search(/[ \t]#/);
  const value = (hash < 0 ? text : text.slice(0, hash)).trimEnd();
  if (/:(?:[ \t]|$)/.test(value)) fail('mapping');
  const comment = hash < 0 ? '' : text.slice(value.length).trimEnd();
  return { kind: 'scalar', value, quoted: false, comment };
}

/** Liste en ligne `[a, "b", 'c']` sans imbrication. */
function readFlow(text) {
  const items = [];
  let i = 1;
  const skip = () => { while (text[i] === ' ' || text[i] === '\t') i++; };
  skip();
  if (text[i] === ']') return { items, end: i + 1 };
  for (;;) {
    skip();
    const start = i;
    let value;
    let quoted = false;
    if (text[i] === '"' || text[i] === "'") {
      const q = readQuoted(text.slice(i));
      value = q.value;
      quoted = true;
      i += q.end;
    } else {
      while (i < text.length && !',[]{}#'.includes(text[i])) i++;
      if (i < text.length && '[{#'.includes(text[i])) fail('flow-complex');
      value = text.slice(start, i).trimEnd();
      if (!value || /^[&*!|>%@`]/.test(value) || /:(?:[ \t]|$)/.test(value)) fail('flow-item');
    }
    items.push({ value, quoted, raw: text.slice(start, i).trimEnd() });
    skip();
    if (text[i] === ',') { i++; skip(); if (text[i] === ']') return { items, end: i + 1 }; continue; }
    if (text[i] === ']') return { items, end: i + 1 };
    return fail('flow-end');
  }
}

const isTagsKey = (key) => key.toLowerCase() === 'tags';

function scalarProperty(key, scalar) {
  const { value, quoted } = scalar;
  if (isTagsKey(key)) {
    const values = !quoted && (NULL.test(value) || !value) ? [] : value.split(/[,\s]+/).filter(Boolean);
    return { type: 'tags', value: values };
  }
  if (quoted) return { type: 'text', value };
  if (!value || NULL.test(value)) return { type: 'text', value: '' };
  if (BOOL.test(value)) return { type: 'checkbox', value: value.toLowerCase() === 'true' };
  if (NUMBER.test(value)) return { type: 'number', value };
  if (DATE.test(value)) return { type: 'date', value };
  if (DATETIME.test(value)) return { type: 'datetime', value };
  return { type: 'text', value };
}

/**
 * Propriétés du frontmatter :
 * - `{ frontmatter: null }` sans frontmatter ;
 * - `{ frontmatter, ok: false, reason }` si le YAML n'est pas éditable (source brute) ;
 * - `{ frontmatter, ok: true, eol, properties: [{ key, type, value, style, from, to, … }] }`.
 * `from`/`to` couvrent les lignes de la clé (sans la fin de ligne finale).
 */
export function parseProperties(text) {
  const frontmatter = findFrontmatter(text);
  if (!frontmatter) return { frontmatter: null };
  const { lines, eol } = frontmatter;
  const properties = [];
  try {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.text.trim() || /^[ \t]*#/.test(line.text)) continue;
      if (/^[ \t]/.test(line.text)) fail('indent');
      const match = KEY_LINE.exec(line.text);
      if (!match || /\s#/.test(match[1])) fail('line');
      const key = match[1];
      if (properties.some((p) => p.key === key)) fail('duplicate');
      const keyPrefix = line.text.slice(0, line.text.length - match[2].length);
      const value = readValue(match[2]);
      const base = { key, keyPrefix, from: line.from, to: line.to, comment: value.comment };
      if (value.kind === 'scalar') {
        properties.push({ ...base, ...scalarProperty(key, value), style: 'scalar' });
        continue;
      }
      if (value.kind === 'flow') {
        properties.push({ ...base, type: isTagsKey(key) ? 'tags' : 'list', value: value.items.map((it) => it.value),
          items: value.items, style: value.items.length ? 'inline' : 'empty' });
        continue;
      }
      // Valeur vide : liste en bloc éventuelle sur les lignes suivantes.
      const items = [];
      let indent = null;
      let last = i;
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j].text;
        if (!next.trim() || /^[ \t]*#/.test(next)) continue;
        const item = ITEM_LINE.exec(next);
        if (!item || (indent !== null && item[1] !== indent)) break;
        indent = item[1];
        if (indent.includes('\t')) fail('indent');
        const scalar = item[2] === undefined ? { kind: 'empty' } : readValue(item[2]);
        if (scalar.kind !== 'scalar' || scalar.comment) fail('list-item');
        items.push({ value: scalar.value, quoted: scalar.quoted, raw: item[2].replace(/[ \t]+$/, '') });
        last = j;
      }
      if (!items.length) {
        properties.push({ ...base, ...scalarProperty(key, { value: '', quoted: false }), style: 'scalar' });
        continue;
      }
      properties.push({ ...base, to: lines[last].to, type: isTagsKey(key) ? 'tags' : 'list',
        value: items.map((it) => it.value), items, style: 'block', indent });
      i = last;
    }
  } catch (error) {
    if (error instanceof Unsupported) return { frontmatter, ok: false, reason: error.message };
    throw error;
  }
  return { frontmatter, ok: true, eol, properties };
}

// ---- Écriture ----

/** Texte qui serait lu comme autre chose qu'une chaîne (YAML 1.1 et 1.2). */
function resolvesNonString(s) {
  return /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/.test(s)
    || NULL.test(s)
    || /^[-+]?(?:\.[0-9]+|[0-9][0-9_]*(?:\.[0-9_]*)?)(?:[eE][-+]?[0-9]+)?$/.test(s)
    || /^[-+]?0(?:x[0-9a-fA-F_]+|o[0-7_]+|b[01_]+)$/.test(s)
    || /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?$/.test(s)
    || /^[-+]?\.(?:inf|Inf|INF)$|^\.(?:nan|NaN|NAN)$/.test(s)
    || /^\d{4}-\d\d?-\d\d?(?:$|[Tt ])/.test(s)
    || s === '<<' || s === '=';
}

/** Une chaîne doit-elle être quotée (`flow` : élément de liste en ligne) ? */
export function needsQuotes(s, flow = false) {
  return s === ''
    || /^\s|\s$/.test(s)
    || /[\x00-\x1f\x7f\u2028\u2029\uFEFF]/.test(s)
    || /^[-?:,[\]{}#&*!|>'"%@`]/.test(s)
    || /:(?:\s|$)/.test(s)
    || /\s#/.test(s)
    || (flow && /[,[\]{}]/.test(s))
    || /^(?:---|\.\.\.)/.test(s)
    || resolvesNonString(s);
}

export function quoteScalar(s) {
  const body = s.replace(/[\\"\x00-\x1f\x7f\u2028\u2029]/g, (c) => {
    switch (c) {
      case '\\': return '\\\\';
      case '"': return '\\"';
      case '\n': return '\\n';
      case '\t': return '\\t';
      case '\r': return '\\r';
      default: return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
    }
  });
  return `"${body}"`;
}

/** Chaîne YAML (plain si sûr, sinon entre guillemets doubles). */
export function formatString(s, flow = false) {
  const value = String(s ?? '');
  return needsQuotes(value, flow) ? quoteScalar(value) : value;
}

/** Valeur scalaire sérialisée pour un type, ou '' pour une valeur vide (null YAML). */
export function formatScalar(type, value) {
  if (type === 'checkbox') return value === true || value === 'true' ? 'true' : 'false';
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (type === 'number') return NUMBER.test(text) ? text : quoteScalar(text);
  if (type === 'date') return DATE.test(text) ? text : quoteScalar(text);
  if (type === 'datetime') return DATETIME.test(text) ? text : quoteScalar(text);
  return formatString(String(value ?? ''));
}

/** Nettoie les valeurs d'une liste ; les tags perdent leur `#` initial. */
export function normalizeListValues(type, values) {
  const out = [];
  for (const raw of values || []) {
    let value = String(raw ?? '').trim();
    if (type === 'tags') value = value.replace(/^#+/, '').trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

function serialize(prop, type, value, eol) {
  const prefix = prop.keyPrefix;
  const comment = prop.comment && /^[ \t]+#/.test(prop.comment) ? prop.comment : '';
  if (type === 'list' || type === 'tags') {
    const values = [];
    for (const raw of value || []) {
      const v = String(raw ?? '').trim();
      if (v && !values.includes(v)) values.push(v);
    }
    // Les éléments inchangés gardent leur source (quotes, nombres…).
    const unused = [...(prop.items || [])];
    const item = (v, flow) => {
      const k = unused.findIndex((it) => it.value === v);
      if (k >= 0) return unused.splice(k, 1)[0].raw;
      return formatString(v, flow);
    };
    if (!values.length) return `${prefix} []${comment}`;
    if (prop.style === 'inline') return `${prefix} [${values.map((v) => item(v, true)).join(', ')}]${comment}`;
    const indent = prop.style === 'block' ? prop.indent : '  ';
    return [`${prefix}${comment}`, ...values.map((v) => `${indent}- ${item(v, false)}`)].join(eol);
  }
  const scalar = formatScalar(type, value);
  return scalar ? `${prefix} ${scalar}${comment}` : `${prefix}${comment}`;
}

/** Clé acceptable pour une nouvelle propriété / un renommage. */
export function isValidKey(key) {
  return typeof key === 'string' && key === key.trim() && Boolean(key) && key.length <= 200
    && KEY_LINE.test(`${key}:`) && KEY_LINE.exec(`${key}:`)[1] === key && !/\s#/.test(key);
}

function findProperty(text, key) {
  const parsed = parseProperties(text);
  if (!parsed.frontmatter) return { error: 'no-frontmatter' };
  if (!parsed.ok) return { error: 'unsupported' };
  const prop = parsed.properties.find((p) => p.key === key);
  return prop ? { parsed, prop } : { error: 'missing' };
}

const noop = (change, text) => (text.slice(change.from, change.to) === change.insert ? null : change);

/**
 * Change la valeur (et éventuellement le type) d'une propriété.
 * Renvoie un changement `{ from, to, insert }`, null si rien ne change, ou `{ error }`.
 */
export function setProperty(text, key, type, value) {
  const found = findProperty(text, key);
  if (found.error) return found;
  const { prop, parsed } = found;
  return noop({ from: prop.from, to: prop.to, insert: serialize(prop, type, value, parsed.eol) }, text);
}

/** Supprime les lignes d'une propriété (fin de ligne comprise). */
export function removeProperty(text, key) {
  const found = findProperty(text, key);
  if (found.error) return found;
  const { prop } = found;
  return { from: prop.from, to: text.indexOf('\n', prop.to) + 1, insert: '' };
}

/** Renomme une clé sans toucher à sa valeur. */
export function renameProperty(text, key, nextKey) {
  if (nextKey === key) return null;
  if (!isValidKey(nextKey)) return { error: 'invalid-key' };
  const found = findProperty(text, key);
  if (found.error) return found;
  if (found.parsed.properties.some((p) => p.key === nextKey)) return { error: 'duplicate' };
  return { from: found.prop.from, to: found.prop.from + key.length, insert: nextKey };
}

/** Valeur par défaut d'une nouvelle propriété : le type doit pouvoir être relu. */
export function defaultValue(type, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  switch (type) {
    case 'number': return '0';
    case 'checkbox': return false;
    case 'date': return day;
    case 'datetime': return `${day}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    case 'list': case 'tags': return [];
    default: return '';
  }
}

/**
 * Ajoute une propriété en fin de frontmatter (créé s'il n'existe pas, après un BOM).
 * Les fins de ligne suivent celles du frontmatter ou, à défaut, du document.
 */
export function addProperty(text, key, type = 'text', value = defaultValue(type)) {
  if (!isValidKey(key)) return { error: 'invalid-key' };
  const kind = PROPERTY_TYPES.includes(type) ? type : 'text';
  const parsed = parseProperties(text);
  const prop = { keyPrefix: `${key}:`, comment: '', style: 'new' };
  if (!parsed.frontmatter) {
    const eol = detectEol(text);
    const from = text.startsWith(BOM) ? 1 : 0;
    return { from, to: from, insert: `---${eol}${serialize(prop, kind, value, eol)}${eol}---${eol}` };
  }
  if (!parsed.ok) return { error: 'unsupported' };
  if (parsed.properties.some((p) => p.key === key)) return { error: 'duplicate' };
  const at = parsed.frontmatter.closeFrom;
  return { from: at, to: at, insert: `${serialize(prop, kind, value, parsed.eol)}${parsed.eol}` };
}

/** Crée un frontmatter vide (`---` / `---`) s'il n'y en a pas ; null sinon. */
export function createFrontmatter(text) {
  if (findFrontmatter(text)) return null;
  const eol = detectEol(text);
  const from = text.startsWith(BOM) ? 1 : 0;
  return { from, to: from, insert: `---${eol}---${eol}` };
}

/** Applique un changement `{ from, to, insert }` (tests et aperçu). */
export function applyChange(text, change) {
  return change && !change.error ? text.slice(0, change.from) + change.insert + text.slice(change.to) : text;
}
