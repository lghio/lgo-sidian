import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightCode } from '@lezer/highlight';
import { codeHighlighter, findCodeLanguage } from '../src/js/codeHighlight.js';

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
