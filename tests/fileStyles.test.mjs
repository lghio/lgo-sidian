import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFileStyle,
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

function mockStyleDom(t) {
  const element = (tag, namespace) => ({
    tag, namespace, attributes: {}, children: [], textContent: '',
    setAttribute(name, value) { this.attributes[name] = value; },
    appendChild(child) { this.children.push(child); },
    get firstChild() { return this.children[0] ?? null; },
    insertBefore(child, before) {
      const index = before === null ? this.children.length : this.children.indexOf(before);
      assert.notEqual(index, -1);
      this.children.splice(index, 0, child);
    },
    replaceChildren(...children) { this.children = children; },
    hasChildNodes() { return Boolean(this.textContent || this.children.length); },
  });
  globalThis.document = {
    createElement: (tag) => element(tag),
    createElementNS: (namespace, tag) => element(tag, namespace),
  };
  t.after(() => { delete globalThis.document; });

  return (...children) => {
    const button = element('button');
    button.replaceChildren(...children);
    button.style = new Map();
    button.style.setProperty = button.style.set;
    button.classList = new Set();
    return button;
  };
}

const shape = (svg) => svg.children.map(({ tag, attributes }) => ({ tag, attributes }));

test('file explorer icons render before the name, with one fallback per listed family', (t) => {
  const makeButton = mockStyleDom(t);
  function render(path, config = styles(), inExplorer = true) {
    const name = path.split('/').at(-1);
    const button = makeButton(name);
    applyFileStyle(button, resolveFileStyle(config, path, false), undefined, inExplorer ? { fallbackPath: path } : undefined);
    assert.equal(button.children.at(-1), name);
    return button;
  }

  const fallback = (path, config) => {
    const button = render(path, config);
    assert.equal(button.children.length, 2, 'one icon before the file name');
    const [icon] = button.children;
    assert.equal(icon.className, 'file-style-icon');
    assert.equal(icon.attributes['aria-hidden'], 'true');
    assert.equal(icon.children.length, 1);
    const [svg] = icon.children;
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.namespace, 'http://www.w3.org/2000/svg');
    assert.equal(svg.attributes.stroke, 'currentColor');
    assert.ok(svg.children.length > 0);
    return shape(svg);
  };

  const note = fallback('Note.md');
  for (const [path, color] of [['Dessins/Plan.excalidraw.MD', '#6965DB'], ['Flux.drawio', '#F08705'], ['Flux.drawio.svg', '#F08705']]) {
    const [icon] = render(path).children;
    const [svg] = icon.children;
    assert.equal(svg.attributes.class, 'brand-icon');
    assert.equal(svg.children[0].attributes.fill, color);
  }
  const pdf = fallback('Doc.PDF');
  const image = fallback('Photo.png');
  assert.notDeepEqual(pdf, note);
  assert.notDeepEqual(image, pdf);
  assert.notDeepEqual(image, note);
  for (const ext of ['jpg', 'JPEG', 'webp', 'gif', 'bmp', 'svg']) {
    assert.deepEqual(fallback(`Image.${ext}`), image);
  }
  const generic = fallback('Archive.zip');
  for (const known of [note, pdf, image]) assert.notDeepEqual(generic, known);
  assert.deepEqual(fallback('Extensionless'), generic);
  assert.deepEqual(fallback('Archive.zip', styles({ items: { 'Archive.zip': { color: 'blue' } } })), generic);
  assert.deepEqual(render('Note.md', styles(), false).children, ['Note.md']);

  const config = styles({
    inheritColors: true,
    items: { Dossier: { color: '#112233' }, 'Dossier/Doc.PDF': { icon: 'emoji:📌' } },
    rules: [{ kind: 'extension', pattern: 'pdf', icon: 'emoji:📎' }],
  });
  const custom = render('Dossier/Doc.PDF', config);
  assert.equal(custom.children.length, 2);
  assert.equal(custom.children[0].textContent, '📌');
  assert.deepEqual(custom.children[0].children, []);
  assert.equal(render('Other.pdf', config).children[0].textContent, '📎');
  const colored = render('Dossier/Note.md', config);
  assert.deepEqual(shape(colored.children[0].children[0]), note);
  assert.equal(colored.style.get('--file-style-color'), '#112233');
  assert.ok(colored.classList.has('has-file-color'));
  assert.deepEqual(fallback('Note.md', styles({ items: { 'Note.md': { icon: 'unknown' } } })), note);
});

function mockFolderRenderer(t) {
  const makeButton = mockStyleDom(t);
  return (path, expanded, config = styles()) => {
    const label = path.split('/').at(-1);
    const button = makeButton('chevron', label, 'count');
    const updateIcon = applyFileStyle(button, resolveFileStyle(config, path, true), undefined,
      { folderExpanded: expanded, before: label });
    const icon = button.children[1];
    assert.deepEqual(button.children, ['chevron', icon, label, 'count']);
    assert.equal(icon.className, 'file-style-icon');
    assert.equal(icon.attributes['aria-hidden'], 'true');
    return { button, icon, updateIcon };
  };
}

test('folder fallback switches between closed and expanded without adding another icon', (t) => {
  const render = mockFolderRenderer(t);
  const { button, icon, updateIcon } = render('Projects', false);
  function glyph() {
    assert.deepEqual(button.children, ['chevron', icon, 'Projects', 'count']);
    assert.equal(icon.children.length, 1);
    const [svg] = icon.children;
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.attributes.stroke, 'currentColor');
    assert.ok(svg.children.length > 0);
    return shape(svg);
  }
  const closed = glyph();
  updateIcon(true);
  const opened = glyph();
  assert.notDeepEqual(opened, closed);
  assert.deepEqual(shape(render('Projects/Empty', true).icon.children[0]), opened, 'initial expansion');
  updateIcon(false);
  assert.deepEqual(glyph(), closed);

  const pending = render('Projects', false, styles({ items: { Projects: { icon: 'lucide:star' } } }));
  assert.deepEqual(shape(pending.icon.children[0]), closed, 'fallback before Lucide loads');
  pending.updateIcon(true);
  assert.equal(pending.icon.children.length, 1);
  assert.deepEqual(shape(pending.icon.children[0]), opened);
});

test('folder icons and colors keep explicit, rule, inherited and level priorities', (t) => {
  const render = mockFolderRenderer(t);
  const config = styles({
    inheritColors: true,
    folderLevelColors: true,
    items: { Projects: { color: '#112233' }, 'Projects/Styled': { icon: 'emoji:⭐', color: 'red' } },
    rules: [{ kind: 'name', target: 'folder', pattern: 'Style*', icon: 'emoji:📌', color: 'blue' }],
  });
  for (const [path, text, color] of [
    ['Projects/Styled', '⭐', 'var(--file-color-red)'],
    ['Projects/StyleRule', '📌', 'var(--file-color-blue)'],
    ['Projects/Empty', '', '#112233'],
    ['Other/Empty', '', 'var(--file-color-orange)'],
  ]) {
    const { button, icon, updateIcon } = render(path, true, config);
    assert.equal(button.style.get('--file-style-color'), color);
    assert.ok(button.classList.has('has-file-color'));
    assert.equal(icon.textContent, text);
    assert.equal(icon.children.length, text ? 0 : 1);
    assert.equal(typeof updateIcon, text ? 'undefined' : 'function');
  }
});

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
