import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { highlightCode, tagHighlighter, tags } from '@lezer/highlight';

// Fenced code languages (Obsidian-like aliases), loaded on first use only.
export const codeLanguages = [
  LanguageDescription.of({
    name: 'Python',
    alias: ['py', 'python3', 'py3'],
    extensions: ['py', 'pyw'],
    load: () => import('@codemirror/lang-python').then(({ python }) => python()),
  }),
  LanguageDescription.of({
    name: 'PowerShell',
    alias: ['ps1', 'ps', 'pwsh', 'posh', 'psm1'],
    extensions: ['ps1', 'psm1', 'psd1'],
    load: () => import('@codemirror/legacy-modes/mode/powershell')
      .then(({ powerShell }) => new LanguageSupport(StreamLanguage.define({
        ...powerShell,
        // `$name` tokens: colored like Obsidian, unlike plain Python identifiers.
        token: (stream, state) => {
          const style = powerShell.token(stream, state);
          return style === 'variable' ? 'psVariable' : style;
        },
        tokenTable: { psVariable: tags.special(tags.variableName) },
      }))),
  }),
];

/** Same `hl-*` classes in the editor and in Reading; colors come from the theme (`--syntax-*`). */
export const codeHighlighter = tagHighlighter([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.operatorKeyword], class: 'hl-keyword' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: 'hl-string' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: 'hl-comment' },
  { tag: [tags.number, tags.bool, tags.atom, tags.null, tags.self], class: 'hl-constant' },
  { tag: [tags.function(tags.variableName), tags.function(tags.definition(tags.variableName)), tags.standard(tags.variableName)], class: 'hl-function' },
  { tag: [tags.className, tags.typeName, tags.definition(tags.className)], class: 'hl-type' },
  { tag: tags.special(tags.variableName), class: 'hl-variable' },
  { tag: [tags.meta, tags.annotation], class: 'hl-meta' },
]);

export function findCodeLanguage(info) {
  const name = String(info ?? '').trim().split(/\s/)[0];
  return name ? LanguageDescription.matchLanguageName(codeLanguages, name, false) : null;
}

/**
 * Highlights rendered `pre > code.language-*` blocks of a supported language in place.
 * Only text nodes and class names are produced: no HTML parsing, CSP-safe.
 */
export async function highlightCodeBlocks(root) {
  const jobs = [];
  for (const code of root.querySelectorAll('pre > code[class*="language-"]:not(.hl-done)')) {
    const lang = /(?:^|\s)language-(\S+)/.exec(String(code.className ?? ''))?.[1];
    const description = findCodeLanguage(lang);
    if (!description) continue;
    code.classList.add('hl-done');
    jobs.push(description.load().then((support) => {
      if (!code.isConnected) return;
      const text = code.textContent;
      const doc = code.ownerDocument;
      const fragment = doc.createDocumentFragment();
      highlightCode(text, support.language.parser.parse(text), codeHighlighter, (chunk, classes) => {
        if (!classes) return fragment.append(chunk);
        const span = doc.createElement('span');
        span.className = classes;
        span.textContent = chunk;
        fragment.append(span);
      }, () => fragment.append('\n'));
      code.replaceChildren(fragment);
    }).catch(() => code.classList.remove('hl-done')));
  }
  await Promise.all(jobs);
}
