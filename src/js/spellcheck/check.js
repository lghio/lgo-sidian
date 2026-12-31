// Lezer handles in-context Markdown. These additional exclusions cover wiki
// links, Obsidian markup and technical tokens that can appear in plain prose.
const nonProse = new RegExp([
  /!?\[\[[^\[\]\r\n]*(?:\]\]|(?=\n|$))|\[\^[^\]\n]+\]/u.source, // wiki links, footnotes
  /(?<![\p{L}\p{M}\p{N}_])#[\p{L}\p{M}\p{N}_/-]+|:[a-z\d_+-]+:/u.source, // tags, emoji
  String.raw`(?<![\p{L}\p{M}\p{N}_.@-])(?:${[
    /[a-z][a-z\d+.-]*:\/\/[^\s<>]+/u.source, // bare URIs
    /(?:mailto:)?[\p{L}\p{M}\p{N}_.+-]+@[\p{L}\p{M}\p{N}.-]+/u.source, // email
    /[\p{L}\p{M}\p{N}_-]+(?:[.\\/]|::)[\p{L}\p{M}\p{N}_.\\/-]+/u.source, // domains, paths, qualified names
    /--[\w-]+|[\p{L}\p{M}\p{N}_]+(?=\(\))/u.source, // options, calls
  ].join('|')})`,
].join('|'), 'giu');
const word = /[\p{L}\p{M}\p{N}_]+(?:['’\u2010\u2011-][\p{L}\p{M}\p{N}_]+)*/gu;
const technicalWord = /[\p{N}_]|\p{Ll}\p{Lu}/u;
const MAX_WORD_LENGTH = 72;
const MAX_EVIDENCE_WORDS = 48;
const MAX_MARKS = 512;

function wordsIn({ from, text, ignored, leftCut, rightCut }) {
  const skip = [...ignored];
  for (const match of text.matchAll(nonProse)) skip.push([match.index, match.index + match[0].length]);
  skip.sort((a, b) => a[0] - b[0]);
  const start = leftCut ? (/^\S*/u.exec(text)?.[0].length ?? 0) : 0;
  const end = rightCut ? (/\S*$/u.exec(text)?.index ?? text.length) : text.length;
  const words = [];
  let i = 0;
  for (const match of text.matchAll(word)) {
    const raw = match[0];
    const low = match.index;
    const high = low + raw.length;
    while (skip[i]?.[1] <= low) i++;
    if (low < start || high > end || skip[i]?.[0] < high || raw.length < 2 ||
        raw.length > MAX_WORD_LENGTH || technicalWord.test(raw) ||
        (raw.length <= 5 && !/\p{Ll}/u.test(raw))) continue;
    const value = raw.normalize('NFC').replaceAll('’', "'").replace(/[\u2010\u2011]/gu, '-');
    words.push({ value, from: from + low, to: from + high });
  }
  return words;
}

/** Each distinct token can vote only for its sole matching active dictionary. */
function dominantLanguage(sample, dictionaries, accepts) {
  const votes = dictionaries.map(() => 0);
  for (const value of sample) {
    const matches = dictionaries.map((dictionary, i) => accepts(dictionary, value) ? i : -1)
      .filter((i) => i >= 0);
    if (matches.length === 1) votes[matches[0]]++;
  }
  const best = Math.max(...votes);
  const winner = votes.indexOf(best);
  const others = votes.reduce((sum, count, i) => sum + (i === winner ? 0 : count), 0);
  return best >= 3 && best - others >= 2 && best >= 2 * others ? dictionaries[winner].language : null;
}

export function checkVisibleParagraphs(paragraphs, dictionaries) {
  if (!dictionaries.length) return [];
  let markBudget = MAX_MARKS;
  return paragraphs.map((pieces) => {
    const words = pieces.flatMap(wordsIn);
    const caches = new Map(dictionaries.map((dictionary) => [dictionary, new Map()]));
    function accepts(dictionary, value) {
      const cache = caches.get(dictionary);
      if (!cache.has(value)) {
        const parts = value.split('-');
        cache.set(value, dictionary.correct(value) ||
          (parts.length > 1 && parts.every((part) => dictionary.correct(part))));
      }
      return cache.get(value);
    }

    const distinct = new Map();
    for (const { value } of words) {
      const key = value.toLowerCase();
      if (!distinct.has(key)) distinct.set(key, value);
      if (distinct.size === MAX_EVIDENCE_WORDS) break;
    }
    // With no exclusive signal (short, shared or mixed prose) don't choose
    // a language. Otherwise try the dominant one first, never exclusively.
    const dominant = dominantLanguage(distinct.values(), dictionaries, accepts);
    const order = dominant
      ? [...dictionaries.filter((d) => d.language === dominant), ...dictionaries.filter((d) => d.language !== dominant)]
      : dictionaries;
    const marks = [];
    for (const { value, from, to } of words) {
      if (!markBudget) break;
      if (!order.some((dictionary) => accepts(dictionary, value))) {
        marks.push({ from, to });
        markBudget--;
      }
    }
    return { dominant, marks };
  });
}

export const SUGGESTION_LIMIT = 3;

/** Up to three replacements, taken round-robin so each active language gets a chance. */
export function suggestionsFor(word, dictionaries) {
  const lists = dictionaries.map((dictionary) => dictionary.suggest(word));
  const out = [];
  for (let i = 0; out.length < SUGGESTION_LIMIT && lists.some((list) => i < list.length); i++) {
    for (const list of lists) {
      const candidate = list[i];
      if (candidate && candidate !== word && !out.includes(candidate) && out.length < SUGGESTION_LIMIT) out.push(candidate);
    }
  }
  return out;
}
