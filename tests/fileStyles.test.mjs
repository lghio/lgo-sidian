import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFileMeta,
  cssColor,
  rulesNeedMeta,
  normalizeFileStyles,
  relocateFileStyles,
  resolveFileStyle,
  ruleMatches,
  searchLucide,
  withItemStyle,
} from '../src/js/fileStyles.js';

const styles = (patch) => normalizeFileStyles({ items: {}, rules: [], ...patch });

test('explicit style wins over rules, rules fill missing fields', () => {
  const s = styles({
    items: { 'Projets/Plan.md': { color: 'red' } },
    rules: [
      { id: 'a', kind: 'name', pattern: 'plan*', target: 'file', icon: 'lucide:map', color: 'blue' },
      { id: 'b', kind: 'extension', pattern: 'pdf, .PNG', icon: 'emoji:📎' },
    ],
  });
  assert.deepEqual(resolveFileStyle(s, 'Projets/Plan.md', false), { icon: 'lucide:map', color: 'red' });
  assert.deepEqual(resolveFileStyle(s, 'img/Photo.png', false), { icon: 'emoji:📎', color: '' });
  assert.equal(ruleMatches(s.rules[0], 'Plan', true), false, 'target file exclut les dossiers');
  assert.equal(ruleMatches({ kind: 'path', pattern: 'Archives/*', target: 'any' }, 'archives/2024/x.md', false), true);
});

test('inheritance and per-level folder colors', () => {
  const level = styles({ folderLevelColors: true });
  assert.equal(resolveFileStyle(level, 'A', true).color, 'red');
  assert.equal(resolveFileStyle(level, 'A/B', true).color, 'orange');
  assert.equal(resolveFileStyle(level, 'A/n.md', false).color, '', 'sans héritage les fichiers restent neutres');

  const inherit = styles({ folderLevelColors: true, inheritColors: true, items: { A: { color: '#112233' } } });
  assert.equal(resolveFileStyle(inherit, 'A/B/n.md', false).color, '#112233');
  assert.equal(resolveFileStyle(inherit, 'C/D', true).color, 'orange');
  assert.equal(resolveFileStyle(inherit, 'C/n.md', false).color, 'red');
});

test('item updates, relocation and css colors', () => {
  let s = withItemStyle(styles(), 'A', { icon: 'lucide:star', color: '' });
  s = withItemStyle(s, 'A/x.md', { color: 'green' });
  s = relocateFileStyles(s, 'A', 'B');
  assert.deepEqual(s.items, { B: { icon: 'lucide:star' }, 'B/x.md': { color: 'green' } });
  assert.deepEqual(withItemStyle(s, 'B', {}).items, { 'B/x.md': { color: 'green' } });
  assert.equal(cssColor('green'), 'var(--file-color-green)');
  assert.equal(cssColor('url(x)'), '');
});

test('lucide search ranks names before tags', () => {
  const lib = { nodes: { 'star': [], 'book': [], 'bookmark': [] }, tags: { star: ['favorite'], bookmark: ['favorite'] } };
  assert.deepEqual(searchLucide('book', lib), ['book', 'bookmark']);
  assert.deepEqual(searchLucide('favo', lib), ['star', 'bookmark']);
});

test('tag and property rules match note metadata only', () => {
  const meta = buildFileMeta([
    { relativePath: 'a.md', tags: ['projet/web', 'Idee'], properties: { Status: 'done', aliases: ['x'] } },
    { relativePath: 'b.md', tags: [], properties: { status: '' } },
  ]);
  const tag = { kind: 'tag', pattern: '#projet, autre', target: 'any' };
  assert.equal(ruleMatches(tag, 'a.md', false, meta), true);
  assert.equal(ruleMatches({ ...tag, pattern: 'proj' }, 'a.md', false, meta), false);
  assert.equal(ruleMatches({ ...tag, pattern: 'idee' }, 'a.md', false, meta), true);
  assert.equal(ruleMatches(tag, 'b.md', false, meta), false);
  assert.equal(ruleMatches(tag, 'a.md', false, undefined), false);
  assert.equal(ruleMatches(tag, 'a.md', true, meta), false);
  const prop = { kind: 'property', pattern: 'status=do*', target: 'any' };
  assert.equal(ruleMatches(prop, 'a.md', false, meta), true);
  assert.equal(ruleMatches({ ...prop, pattern: 'status' }, 'a.md', false, meta), true);
  assert.equal(ruleMatches({ ...prop, pattern: 'status' }, 'b.md', false, meta), false);
  assert.equal(ruleMatches({ ...prop, pattern: 'aliases=x' }, 'a.md', false, meta), true);
  assert.equal(ruleMatches({ ...prop, pattern: 'status=todo' }, 'a.md', false, meta), false);
  const s = styles({ rules: [{ id: 'r', ...prop, color: 'green' }] });
  assert.equal(rulesNeedMeta(s), true);
  assert.equal(rulesNeedMeta(styles({ rules: [{ id: 'r', kind: 'name', pattern: 'x', color: 'red' }] })), false);
  assert.equal(resolveFileStyle(s, 'a.md', false, meta).color, 'green');
  assert.equal(resolveFileStyle(s, 'a.md', false).color, '');
});
