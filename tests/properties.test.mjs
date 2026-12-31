import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addProperty, applyChange, createFrontmatter, defaultValue, findFrontmatter, formatScalar, formatString,
  isValidKey, needsQuotes, normalizeListValues, parseProperties, removeProperty, renameProperty, setProperty,
} from '../src/js/properties.js';

const NOTE = [
  '---',
  '# commentaire en tête',
  'title: Mon titre   # garde ce commentaire',
  'count: 42',
  'ratio: -0.5',
  'done: false',
  'due: 2026-12-30',
  'at: 2026-12-30T10:15',
  "quoted: '0012'",
  '',
  'aliases: [Un, "Deux, trois"]',
  'tags:',
  '  - projet',
  '  - "#urgent"',
  '# fin',
  'empty:',
  '---',
  '# Corps',
  '',
].join('\n');

const apply = (text, change) => {
  assert.ok(change && !change.error, `unexpected ${JSON.stringify(change)}`);
  return applyChange(text, change);
};
const props = (text) => {
  const parsed = parseProperties(text);
  assert.equal(parsed.ok, true, parsed.reason);
  return Object.fromEntries(parsed.properties.map((p) => [p.key, { type: p.type, value: p.value }]));
};

test('parse: types inferred from flat YAML, comments and blank lines ignored', () => {
  assert.deepEqual(props(NOTE), {
    title: { type: 'text', value: 'Mon titre' },
    count: { type: 'number', value: '42' },
    ratio: { type: 'number', value: '-0.5' },
    done: { type: 'checkbox', value: false },
    due: { type: 'date', value: '2026-12-30' },
    at: { type: 'datetime', value: '2026-12-30T10:15' },
    quoted: { type: 'text', value: '0012' },
    aliases: { type: 'list', value: ['Un', 'Deux, trois'] },
    tags: { type: 'tags', value: ['projet', '#urgent'] },
    empty: { type: 'text', value: '' },
  });
  assert.deepEqual(props('---\ntags: a, b c\nlist: []\nn: ~\n---\n').tags, { type: 'tags', value: ['a', 'b', 'c'] });
  assert.deepEqual(props('---\nlist: []\n---\n').list, { type: 'list', value: [] });
  assert.deepEqual(props('---\nk: "a: b # c"\n---\n').k, { type: 'text', value: 'a: b # c' });
  assert.deepEqual(props('---\nk: "\\u00e9\\"x\\\\"\n---\n').k, { type: 'text', value: 'é"x\\' });
  assert.deepEqual(props("---\nk: 'it''s'\n---\n").k, { type: 'text', value: "it's" });
  assert.deepEqual(props('---\nk: "[[x]]"\n---\n').k, { type: 'text', value: '[[x]]' });
  assert.equal(parseProperties('---\nk: [[x]]\n---\n').ok, false);
});

test('frontmatter detection mirrors Rust strip_frontmatter (BOM, exact ---, closed)', () => {
  assert.equal(findFrontmatter('# none'), null);
  assert.equal(findFrontmatter('---\na: 1\n'), null);
  assert.equal(findFrontmatter('--- \na: 1\n---\n'), null);
  assert.equal(findFrontmatter('---'), null);
  const fm = findFrontmatter('\uFEFF---\r\na: 1\r\n---\r\nbody');
  assert.equal(fm.from, 1);
  assert.equal(fm.eol, '\r\n');
  assert.equal(fm.bodyStart, '\uFEFF---\r\na: 1\r\n---\r\n'.length);
  assert.equal(parseProperties('# rien').frontmatter, null);
  assert.deepEqual(props('---\n---\n'), {});
});

test('unsupported or invalid YAML is reported and never rewritten', () => {
  const cases = [
    '---\nmap:\n  nested: 1\n---\n',
    '---\ntext: |\n  ligne\n---\n',
    '---\ntext: >-\n  plié\n---\n',
    '---\na: &anchor 1\nb: *anchor\n---\n',
    '---\na: !!str 1\n---\n',
    '---\na: {x: 1}\n---\n',
    '---\na: [x, [y]]\n---\n',
    '---\na: [x,\n  y]\n---\n',
    '---\na: b: c\n---\n',
    '---\na: "unterminated\n---\n',
    '---\na: 1\na: 2\n---\n',
    '---\na: plain\n  continued\n---\n',
    '---\n- item\n---\n',
    '---\n"quoted key": 1\n---\n',
    '---\nlist:\n  - a\n  - b: 1\n---\n',
    '---\nlist:\n  -\n---\n',
    '---\nnot yaml at all\n---\n',
    '---\n\tk: 1\n---\n',
  ];
  for (const text of cases) {
    const parsed = parseProperties(text);
    assert.equal(parsed.ok, false, text);
    assert.ok(parsed.frontmatter, text);
    for (const change of [setProperty(text, 'a', 'text', 'x'), removeProperty(text, 'a'),
      addProperty(text, 'z', 'text', 'x'), renameProperty(text, 'a', 'b')]) {
      assert.equal(applyChange(text, change), text, text);
      assert.ok(change?.error, text);
    }
  }
});

test('setProperty rewrites only the changed key; others, order, comments and blank lines are byte-identical', () => {
  const next = apply(NOTE, setProperty(NOTE, 'count', 'number', '43'));
  assert.equal(next, NOTE.replace('count: 42', 'count: 43'));
  // Text: trailing comment and key spacing are kept.
  const titled = apply(NOTE, setProperty(NOTE, 'title', 'text', 'Autre'));
  assert.equal(titled, NOTE.replace('title: Mon titre   # garde', 'title: Autre   # garde'));
  // Checkbox.
  assert.equal(apply(NOTE, setProperty(NOTE, 'done', 'checkbox', true)), NOTE.replace('done: false', 'done: true'));
  // Date / datetime.
  assert.equal(apply(NOTE, setProperty(NOTE, 'due', 'date', '2027-01-02')), NOTE.replace('due: 2026-12-30', 'due: 2027-01-02'));
  assert.equal(apply(NOTE, setProperty(NOTE, 'at', 'datetime', '2027-01-02T08:30:05')),
    NOTE.replace('at: 2026-12-30T10:15', 'at: 2027-01-02T08:30:05'));
  // Empty value → YAML null without trailing space.
  assert.equal(apply(NOTE, setProperty(NOTE, 'quoted', 'text', '')), NOTE.replace("quoted: '0012'", 'quoted:'));
  // Unchanged value → no-op.
  assert.equal(setProperty(NOTE, 'count', 'number', '42'), null);
  assert.equal(setProperty(NOTE, 'aliases', 'list', ['Un', 'Deux, trois']), null);
  assert.deepEqual(setProperty(NOTE, 'missing', 'text', 'x'), { error: 'missing' });
  assert.deepEqual(setProperty('# body', 'x', 'text', 'x'), { error: 'no-frontmatter' });
});

test('quoting: strings that YAML would misread are double-quoted', () => {
  const cases = new Map([
    ['simple texte', 'simple texte'],
    ['a: b', '"a: b"'],
    ['ends:', '"ends:"'],
    ['x #y', '"x #y"'],
    ['a#b', 'a#b'],
    ['#tag', '"#tag"'],
    ['- dash', '"- dash"'],
    ['[[Note]]', '"[[Note]]"'],
    ['{x}', '"{x}"'],
    ['*star', '"*star"'],
    ['&amp', '"&amp"'],
    ['!bang', '"!bang"'],
    ['|pipe', '"|pipe"'],
    ['>gt', '">gt"'],
    ['%pct', '"%pct"'],
    ['@at', '"@at"'],
    ['`tick', '"`tick"'],
    ["'quote", '"\'quote"'],
    ['"dq"', '"\\"dq\\""'],
    ['yes', '"yes"'],
    ['No', '"No"'],
    ['true', '"true"'],
    ['FALSE', '"FALSE"'],
    ['on', '"on"'],
    ['null', '"null"'],
    ['~', '"~"'],
    ['12', '"12"'],
    ['0012', '"0012"'],
    ['1e3', '"1e3"'],
    ['0x1F', '"0x1F"'],
    ['.inf', '".inf"'],
    ['1:30', '"1:30"'],
    ['2026-12-30', '"2026-12-30"'],
    [' lead', '" lead"'],
    ['trail ', '"trail "'],
    ['two\nlines', '"two\\nlines"'],
    ['back\\slash', 'back\\slash'],
    ['---', '"---"'],
    ['', '""'],
    ['été', 'été'],
    ['C:\\dir', 'C:\\dir'],
    ['http://x.y/a', 'http://x.y/a'],
  ]);
  for (const [input, expected] of cases) {
    assert.equal(formatString(input), expected, input);
    if (expected !== input && input) assert.ok(needsQuotes(input), input);
  }
  // Round trip through the parser.
  for (const input of cases.keys()) {
    if (!input) continue;
    const text = apply('---\nk: x\n---\n', setProperty('---\nk: x\n---\n', 'k', 'text', input));
    assert.equal(props(text).k.value, input, input);
    assert.equal(props(text).k.type, 'text', input);
  }
  // Flow lists also quote commas and brackets.
  assert.equal(formatString('a, b', true), '"a, b"');
  assert.equal(formatString('a]', true), '"a]"');
  assert.equal(formatString('a, b'), 'a, b');
  assert.equal(formatScalar('number', '1.5'), '1.5');
  assert.equal(formatScalar('number', 'abc'), '"abc"');
  assert.equal(formatScalar('date', 'x'), '"x"');
  assert.equal(formatScalar('checkbox', false), 'false');
});

test('lists keep their style: inline stays inline, block stays block with its indentation', () => {
  const inline = apply(NOTE, setProperty(NOTE, 'aliases', 'list', ['Un', 'Deux, trois', 'a]b', 'Quatre']));
  assert.equal(inline, NOTE.replace('aliases: [Un, "Deux, trois"]', 'aliases: [Un, "Deux, trois", "a]b", Quatre]'));
  const block = apply(NOTE, setProperty(NOTE, 'tags', 'tags', ['projet', '#urgent', 'neuf', 'yes']));
  assert.equal(block, NOTE.replace('  - "#urgent"\n', '  - "#urgent"\n  - neuf\n  - "yes"\n'));
  // Removing an item keeps the other items' original source.
  const removed = apply(NOTE, setProperty(NOTE, 'tags', 'tags', ['#urgent']));
  assert.equal(removed, NOTE.replace('  - projet\n', ''));
  // Zero-indent block items keep their indentation.
  const flat = '---\nlist:\n- a\n- b\nnext: 1\n---\n';
  assert.deepEqual(props(flat).list, { type: 'list', value: ['a', 'b'] });
  assert.equal(apply(flat, setProperty(flat, 'list', 'list', ['a', 'b', 'c'])), '---\nlist:\n- a\n- b\n- c\nnext: 1\n---\n');
  // Emptied list, then refilled → block style (as Obsidian writes).
  const emptied = apply(flat, setProperty(flat, 'list', 'list', []));
  assert.equal(emptied, '---\nlist: []\nnext: 1\n---\n');
  assert.equal(apply(emptied, setProperty(emptied, 'list', 'list', ['x'])), '---\nlist:\n  - x\nnext: 1\n---\n');
  // Unchanged numeric items keep their unquoted source.
  const nums = '---\nn: [1, 2]\n---\n';
  assert.equal(apply(nums, setProperty(nums, 'n', 'list', ['1', '2', '3'])), '---\nn: [1, 2, "3"]\n---\n');
  // Comments after the last item are outside the key and preserved.
  const commented = '---\nl:\n  - a\n# après\nk: v\n---\n';
  assert.equal(apply(commented, setProperty(commented, 'l', 'list', ['b'])), '---\nl:\n  - b\n# après\nk: v\n---\n');
  // Duplicates and blanks are dropped; new tag input loses its `#` (normalizeListValues).
  const t = '---\ntags: x\n---\n';
  assert.equal(apply(t, setProperty(t, 'tags', 'tags', ['x', 'z', 'z', ' '])), '---\ntags:\n  - x\n  - z\n---\n');
  assert.deepEqual(normalizeListValues('tags', ['#a', ' b ', '##c', '#', 'a']), ['a', 'b', 'c']);
  assert.deepEqual(normalizeListValues('list', ['#a', ' b ', '']), ['#a', 'b']);
});

test('CRLF notes keep CRLF everywhere, including new lines', () => {
  const crlf = NOTE.replace(/\n/g, '\r\n');
  assert.equal(apply(crlf, setProperty(crlf, 'count', 'number', '7')), crlf.replace('count: 42', 'count: 7'));
  const tags = apply(crlf, setProperty(crlf, 'tags', 'tags', ['projet', '#urgent', 'neuf']));
  assert.equal(tags, crlf.replace('  - "#urgent"\r\n', '  - "#urgent"\r\n  - neuf\r\n'));
  const added = apply(crlf, addProperty(crlf, 'new', 'list', ['a']));
  assert.equal(added, crlf.replace('empty:\r\n---', 'empty:\r\nnew:\r\n  - a\r\n---'));
  const removed = apply(crlf, removeProperty(crlf, 'tags'));
  assert.equal(removed, crlf.replace('tags:\r\n  - projet\r\n  - "#urgent"\r\n', ''));
  assert.ok(!/[^\r]\n/.test(removed));
  const created = apply('Corps\r\n', addProperty('Corps\r\n', 'a', 'text', 'b'));
  assert.equal(created, '---\r\na: b\r\n---\r\nCorps\r\n');
});

test('add and remove properties; frontmatter creation after a BOM', () => {
  const added = apply(NOTE, addProperty(NOTE, 'statut', 'text', 'brouillon'));
  assert.equal(added, NOTE.replace('empty:\n---', 'empty:\nstatut: brouillon\n---'));
  assert.deepEqual(addProperty(NOTE, 'title', 'text'), { error: 'duplicate' });
  assert.deepEqual(addProperty(NOTE, 'bad: key', 'text'), { error: 'invalid-key' });
  assert.deepEqual(addProperty(NOTE, ' lead', 'text'), { error: 'invalid-key' });
  assert.deepEqual(addProperty(NOTE, '#x', 'text'), { error: 'invalid-key' });
  // Defaults keep the chosen type readable.
  const now = new Date(2026, 11, 31, 9, 5);
  assert.equal(defaultValue('date', now), '2026-12-31');
  assert.equal(defaultValue('datetime', now), '2026-12-31T09:05');
  for (const type of ['text', 'number', 'date', 'datetime', 'checkbox', 'list', 'tags']) {
    const key = type === 'tags' ? 'tags' : `p_${type}`;
    const base = '---\n---\nbody';
    const text = apply(base, addProperty(base, key, type));
    assert.equal(props(text)[key].type, type === 'text' ? 'text' : type, `${type}: ${text}`);
    assert.ok(text.endsWith('---\nbody'));
  }
  const removed = apply(NOTE, removeProperty(NOTE, 'tags'));
  assert.equal(removed, NOTE.replace('tags:\n  - projet\n  - "#urgent"\n', ''));
  assert.equal(apply(NOTE, removeProperty(NOTE, 'title')), NOTE.replace('title: Mon titre   # garde ce commentaire\n', ''));
  const last = '---\nonly: 1\n---';
  assert.equal(apply(last, removeProperty(last, 'only')), '---\n---');
  // Creation: empty note, note with body, BOM kept first.
  assert.equal(apply('', addProperty('', 'a', 'checkbox', true)), '---\na: true\n---\n');
  assert.equal(apply('\uFEFF# T\n', addProperty('\uFEFF# T\n', 'a', 'text', 'x')), '\uFEFF---\na: x\n---\n# T\n');
  assert.equal(apply('# T\n', createFrontmatter('# T\n')), '---\n---\n# T\n');
  assert.equal(createFrontmatter(NOTE), null);
  assert.deepEqual(props(apply('# T\n', createFrontmatter('# T\n'))), {});
});

test('rename only touches the key text', () => {
  const renamed = apply(NOTE, renameProperty(NOTE, 'aliases', 'alias'));
  assert.equal(renamed, NOTE.replace('aliases: [', 'alias: ['));
  assert.equal(renameProperty(NOTE, 'title', 'title'), null);
  assert.deepEqual(renameProperty(NOTE, 'title', 'count'), { error: 'duplicate' });
  assert.deepEqual(renameProperty(NOTE, 'title', 'a: b'), { error: 'invalid-key' });
  const spaced = '---\nmy key : v\n---\n';
  assert.equal(apply(spaced, renameProperty(spaced, 'my key', 'other key')), '---\nother key : v\n---\n');
  assert.ok(isValidKey('date de création'));
  assert.ok(!isValidKey(''));
  assert.ok(!isValidKey('a #b'));
});
