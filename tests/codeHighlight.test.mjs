import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { highlightCode } from '@lezer/highlight';
import {
  EXPORT_SYNTAX_VARS, codeHighlighter, codeLanguageClass, exportStyleFor, findCodeLanguage, highlightSegments,
} from '../src/js/codeHighlight.js';

function contrast(a, b) {
  const lum = (hex) => {
    assert.match(hex, /^#[0-9a-f]{6}$/i, `couleur opaque attendue : ${hex}`);
    const [r, g, b2] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

async function classesOf(info, text) {
  const support = await findCodeLanguage(info).load();
  const spans = [];
  highlightCode(text, support.language.parser.parse(text), codeHighlighter, (chunk, classes) => {
    if (classes) spans.push([chunk, classes]);
  }, () => {});
  return spans;
}

test('fence names and Obsidian aliases resolve to Python or PowerShell', () => {
  for (const info of ['python', 'Python', 'py', 'python3']) assert.equal(findCodeLanguage(info)?.name, 'Python');
  for (const info of ['powershell', 'PowerShell', 'ps1', 'pwsh', 'ps']) assert.equal(findCodeLanguage(info)?.name, 'PowerShell');
  for (const info of ['', 'mermaid', 'js', undefined]) assert.equal(findCodeLanguage(info), null);
});

test('Python keywords, strings and comments get hl-* classes; plain names stay uncolored', async () => {
  const spans = await classesOf('py', 'def f(x):\n    return "a"  # note\n');
  assert.deepEqual(spans.find(([text]) => text === 'def'), ['def', 'hl-keyword']);
  assert.ok(spans.some(([text, cls]) => text === '"a"' && cls === 'hl-string'));
  assert.ok(spans.some(([text, cls]) => text === '# note' && cls === 'hl-comment'));
  assert.ok(!spans.some(([text]) => text === 'x'));
});

test('PowerShell variables, strings and comments are highlighted', async () => {
  const spans = await classesOf('ps1', '$name = "World" # greet\nWrite-Host $name\n');
  assert.ok(spans.some(([text, cls]) => text === '$name' && cls === 'hl-variable'));
  assert.ok(spans.some(([text, cls]) => text.includes('World') && cls === 'hl-string'));
  assert.ok(spans.some(([text, cls]) => text.includes('# greet') && cls === 'hl-comment'));
});

test('Python decorators, type hints and built-ins are colored (Obsidian-like)', async () => {
  const src = '@dataclass\n@app.route("/")\nclass Point(Base):\n    x: int = 0\n    def norm(self, items=list()):\n        return len(items) + abs(self.x) + obj.len\n';
  const spans = await classesOf('python', src);
  const cls = (text) => spans.filter(([chunk]) => chunk === text).map(([, c]) => c);
  assert.deepEqual(cls('dataclass'), ['hl-meta'], 'decorator name');
  assert.deepEqual(cls('route'), ['hl-meta'], 'dotted decorator name');
  assert.deepEqual(cls('int'), ['hl-type'], 'type hint');
  assert.deepEqual(cls('Point'), ['hl-type']);
  assert.deepEqual(cls('norm'), ['hl-function']);

  const description = findCodeLanguage('py');
  const segments = highlightSegments(src, await description.load(), description.name);
  const of = (text) => segments.filter(([chunk]) => chunk === text).map(([, c]) => c);
  assert.deepEqual(of('len'), ['hl-builtin'], 'called built-in');
  assert.deepEqual(of('abs'), ['hl-builtin']);
  assert.deepEqual(of('list'), ['hl-builtin']);
  assert.ok(!segments.some(([chunk, c]) => c === 'hl-builtin' && chunk !== 'len' && chunk !== 'abs' && chunk !== 'list'));
  assert.equal(segments.map(([chunk]) => chunk).join(''), src, 'text preserved');
  assert.ok(segments.some(([chunk, c]) => chunk === 'norm' && c === 'hl-function'));
});

test('PowerShell segments are not touched by the Python built-in pass', async () => {
  const description = findCodeLanguage('ps1');
  const segments = highlightSegments('$len = "x"\nlen\n', await description.load(), description.name);
  assert.ok(!segments.some(([, c]) => c === 'hl-builtin'));
});

test('every theme keeps syntax colors readable (≥ 4.5:1 on code, editor and active-line backgrounds)', () => {
  const css = readFileSync(new URL('../src/css/themes.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const failures = [];
  let themes = 0;
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const id = /data-theme="([\w-]+)"/.exec(selector)?.[1];
    if (!id) continue;
    themes++;
    const vars = Object.fromEntries([...body.matchAll(/(--[-\w]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
    const syntax = Object.keys(vars).filter((k) => k.startsWith('--syntax-'));
    assert.ok(syntax.includes('--syntax-builtin'), `${id} --syntax-builtin`);
    for (const key of syntax) {
      for (const bg of ['--code-bg', '--bg', '--active-line']) {
        const ratio = contrast(vars[key], vars[bg]);
        if (ratio < 4.5) failures.push(`${id} ${key} / ${bg} = ${ratio.toFixed(2)}`);
      }
    }
  }
  assert.equal(themes, 9);
  assert.deepEqual(failures, []);
});

test('fence info → safe language class; export styles inline theme colors only', () => {
  assert.equal(codeLanguageClass('python'), 'language-python');
  assert.equal(codeLanguageClass(' py title="x"'), 'language-py');
  assert.equal(codeLanguageClass('c++'), 'language-c++');
  assert.equal(codeLanguageClass(''), '');
  assert.equal(codeLanguageClass('"><img'), '');
  const vars = { '--syntax-keyword': ' #a626a4', '--syntax-comment': '#696e77', '--syntax-builtin': 'url(x)' };
  const resolve = (name) => vars[name];
  assert.equal(exportStyleFor('hl-keyword', resolve), 'color: #a626a4');
  assert.equal(exportStyleFor('hl-comment', resolve), 'color: #696e77; font-style: italic');
  assert.equal(exportStyleFor('hl-builtin', resolve), '', 'non-color values are dropped');
  assert.equal(exportStyleFor('other', resolve), '');
  assert.equal(EXPORT_SYNTAX_VARS['hl-builtin'], '--syntax-builtin');
});
