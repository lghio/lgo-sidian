import assert from 'node:assert/strict';
import test from 'node:test';
import { externalMarkdownLink } from '../src/js/externalLink.js';

test('external links preserve display text, escape balanced labels and serialize URL delimiters', () => {
  assert.equal(externalMarkdownLink('https://example.test/a(b)?x=1&y=2', 'An [item] *today*'),
    '[An \\[item\\] \\*today\\*](https://example.test/a%28b%29?x=1&amp;y=2)');
  assert.equal(externalMarkdownLink('http://example.test/'), '[http://example.test/](http://example.test/)');
  assert.equal(externalMarkdownLink('https://example.test/', 'A\nB'), '[A B](https://example.test/)');
});

test('external links reject unsupported schemes, relative paths, credentials and malformed URLs', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,test', 'file:///tmp/test', '//example.test',
    'https://', 'https://user@example.test/', 'https://exa\nmple.test/', 'https:\\\\example.test']) {
    assert.equal(externalMarkdownLink(url), null, url);
  }
});
