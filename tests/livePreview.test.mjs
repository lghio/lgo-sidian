import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EditorState, EditorSelection } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { livePreviewPlugin, livePreviewBlockField, liveEmbedContext } from '../src/js/livePreview.js';
import { livePropertiesExtensions } from '../src/js/liveProperties.js';
import { memoizeEmbedRenderer, translateEmbedErrors } from '../src/js/embeds.js';
import { externalDocumentChange } from '../src/js/editor.js';

// CodeMirror normalise les fins de ligne : faire de même pour garder les offsets
// identiques sur un checkout LF local et un checkout CRLF Windows/CI.
const sample = readFileSync(new URL('./fixtures/live-preview.md', import.meta.url), 'utf8')
  .replace(/\r\n?/g, '\n');

function decorationsAt(pos) {
  const state = EditorState.create({
    doc: sample,
    selection: EditorSelection.cursor(pos),
    extensions: [livePreviewBlockField],
  });
  const plugin = livePreviewPlugin.create({ state, visibleRanges: [{ from: 0, to: sample.length }] });
  const found = [];
  const collect = (from, to, deco) => {
    found.push({
      from, to,
      cls: deco.spec?.class,
      widget: deco.widget?.constructor?.name,
      widgetClass: deco.widget?.className,
      widgetText: deco.widget?.text,
      line: state.doc.lineAt(from).number,
    });
  };
  // Décorations intra-ligne (plugin) + widgets multi-lignes (StateField).
  plugin.decorations.between(0, sample.length, collect);
  state.field(livePreviewBlockField).between(0, sample.length, collect);
  return found;
}

test('sample file renders all heading levels, table, code blocks, hr, tasks and wiki-links in Live Preview', () => {
  // Curseur sur une ligne vide : aucun bloc actif, tout le fichier est rendu
  const decos = decorationsAt(sample.indexOf('\n\n') + 1);
  const classes = new Set(decos.map((d) => d.cls).filter(Boolean));
  for (let n = 1; n <= 6; n++) assert.ok(classes.has(`lp-h${n}`), `missing lp-h${n}`);
  for (const cls of ['lp-strong', 'lp-em', 'lp-strike', 'lp-code', 'lp-link', 'lp-wikilink', 'lp-quote', 'lp-list']) {
    assert.ok(classes.has(cls), `missing ${cls}`);
  }
  const widgets = decos.filter((d) => d.widget);
  assert.ok(widgets.some((w) => w.widget === 'PropertiesWidget'));
  assert.ok(widgets.some((w) => w.widget === 'TableWidget'));
  assert.equal(widgets.filter((w) => w.widget === 'CodeBlockWidget').length, 2);
  assert.equal(widgets.filter((w) => w.widget === 'CheckboxWidget').length, 2);
  assert.ok(widgets.some((w) => w.widget === 'HtmlWidget'));
});

test('Live table preserves escaped delimiters and wiki aliases, and shows all source on an active row', () => {
  const doc = '# Intro\n\nName | Value\n--- | ---:\n[[Target|Alias]] | left\\|right\n\nAfter';
  const state = EditorState.create({ doc, extensions: [livePreviewBlockField] });
  const widgets = (state) => {
    const result = [];
    state.field(livePreviewBlockField).between(0, doc.length, (_from, _to, decoration) => result.push(decoration.widget));
    return result;
  };
  const [table] = widgets(state);
  assert.deepEqual(table.rows, [['Name', 'Value'], ['[[Target|Alias]]', 'left|right']]);
  assert.deepEqual(table.alignments, ['none', 'right']);
  const active = state.update({ selection: { anchor: doc.indexOf('left') } }).state;
  assert.deepEqual(widgets(active), []);
});

test('Live table matches GFM column count without hiding surplus cells on an active row', () => {
  const doc = '# Intro\n\n| A | B |\n| --- | --- |\n| first | second | surplus |';
  const state = EditorState.create({ doc, extensions: [livePreviewBlockField] });
  let rows;
  state.field(livePreviewBlockField).between(0, doc.length, (_, __, decoration) => {
    rows = decoration.widget.rows;
  });
  assert.deepEqual(rows, [['A', 'B'], ['first', 'second']]);
  const active = state.update({ selection: { anchor: doc.indexOf('surplus') } }).state;
  assert.equal(active.field(livePreviewBlockField).size, 0);
  assert.equal(active.doc.toString(), doc);
});

test('editable frontmatter is always the Properties form (like Obsidian), even with the cursor inside', () => {
  const inside = decorationsAt(10);
  const form = inside.find((d) => d.widget === 'PropertiesWidget');
  assert.ok(form);
  assert.equal(form.from, 0);
  assert.equal(form.to, sample.indexOf('\n---\n') + 4);

  const below = decorationsAt(sample.indexOf('# Titre niveau 1'));
  assert.ok(below.some((d) => d.widget === 'PropertiesWidget'));
});

test('unsupported frontmatter stays as raw source with a notice above it', () => {
  const doc = '---\nmap:\n  nested: 1\n---\n# Titre\n';
  const state = EditorState.create({ doc, extensions: [livePreviewBlockField] });
  const found = [];
  state.field(livePreviewBlockField).between(0, doc.length, (from, to, deco) => found.push([from, to, deco.widget?.constructor.name]));
  assert.deepEqual(found, [[0, 0, 'PropertiesNoticeWidget']]);
});

test('Live guard redirects typing behind the form to the body and refuses deletions into the YAML', () => {
  const doc = '---\na: 1\n---\nBody';
  const fmEnd = doc.indexOf('Body') - 1;
  const create = (anchor) => EditorState.create({
    doc, selection: { anchor }, extensions: [livePreviewBlockField, livePropertiesExtensions],
  });
  const typed = create(0).update({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }).state;
  assert.equal(typed.doc.toString(), '---\na: 1\n---\nxBody');
  assert.equal(typed.selection.main.head, fmEnd + 2);
  const backspace = create(fmEnd + 1).update({ changes: { from: fmEnd, to: fmEnd + 1 }, userEvent: 'delete.backward' }).state;
  assert.equal(backspace.doc.toString(), doc);
  const all = create(0).update({ changes: { from: 0, to: doc.length }, userEvent: 'delete' }).state;
  assert.equal(all.doc.toString(), '');
  const moved = create(fmEnd + 1).update({ selection: { anchor: 2 }, userEvent: 'select' }).state;
  assert.equal(moved.selection.main.head, fmEnd + 1);
  // Programmatic edits (undo, reload, form) pass through untouched.
  const reload = create(0).update({ changes: { from: 4, to: 8, insert: 'b: 2' } }).state;
  assert.equal(reload.doc.toString(), '---\nb: 2\n---\nBody');
  // No trailing newline after the closing ---: typed text starts a new line.
  const bare = EditorState.create({ doc: '---\na: 1\n---', extensions: [livePropertiesExtensions] });
  assert.equal(bare.update({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }).state.doc.toString(), '---\na: 1\n---\nx');
});

test('plugin decorations never cross line breaks (regression: multi-line replaces must come from the field)', () => {
  const state = EditorState.create({
    doc: sample,
    selection: EditorSelection.cursor(sample.length),
    extensions: [livePreviewBlockField],
  });
  const plugin = livePreviewPlugin.create({ state, visibleRanges: [{ from: 0, to: sample.length }] });
  let violations = 0;
  plugin.decorations.between(0, sample.length, (from, to) => {
    if (to > state.doc.lineAt(from).to) violations++;
  });
  assert.equal(violations, 0, 'le ViewPlugin ne doit pas produire de replace multi-ligne');
});

test('active heading shows raw markdown, other headings render styled', () => {
  const pos = sample.indexOf('## Titre niveau 2') + 3;
  const decos = decorationsAt(pos);
  const h2 = sample.slice(0, pos).split('\n').length;
  assert.ok(!decos.some((d) => d.line === h2 && d.cls === 'lp-h2'), 'active H2 should stay raw');
  assert.ok(decos.some((d) => d.cls === 'lp-h1'), 'inactive H1 should be styled');
  assert.ok(decos.some((d) => d.cls === 'lp-h3'), 'inactive H3 should be styled');
});

test('list markers stay visible: bullet widget for unordered items, number kept for ordered ones', () => {
  const decos = decorationsAt(sample.indexOf('\n\n') + 1);

  // Lignes 32-36 du fixture : 5 puces simples (dont 2 imbriquées).
  const bullets = decos.filter((d) => d.widgetClass === 'lp-bullet');
  assert.equal(bullets.length, 5, 'les bullets masqués ne doivent plus disparaître du rendu');
  assert.deepEqual([...new Set(bullets.map((b) => b.line))].sort((a, b) => a - b), [32, 33, 34, 35, 36]);
  for (const b of bullets) assert.equal(b.widgetText, '•');

  // Items ordonnés (lignes 38-40) : le numéro reste visible (stylé, pas remplacé).
  for (const n of [38, 39, 40]) {
    assert.ok(decos.some((d) => d.cls === 'lp-list-num' && d.line === n), `line ${n} should keep its number`);
    assert.ok(!bullets.some((b) => b.line === n), `line ${n} should not get a bullet`);
  }

  // Items de tâche : toujours la case à cocher, pas de puce en plus.
  const taskLines = decos.filter((d) => d.widget === 'CheckboxWidget').map((d) => d.line).sort((a, b) => a - b);
  assert.deepEqual(taskLines, [42, 43]);
});

test('note embeds are block decorations only: active source, images, inline text and code stay out of the field', () => {
  const doc = [
    '---', '![[FromFrontmatter]]', '---', '# Start', '',
    '![[folder/Note|Alias]]', '![[Other]]', 'Some ![[Inline|raw]] text.',
    '![[photo.PNG|Image]]', '', '    ![[IndentedCode]]', '',
    '````md', '```', '![[LongFence]]', '````', '',
    '`code spans', '![[MultilineCode]]', 'more than one line`', '',
    '<!--', '![[InComment]]', '-->', '',
  ].join('\n');
  const context = {};
  const state = EditorState.create({
    doc, selection: { anchor: doc.indexOf('![[Other]]') },
    extensions: [markdown(), liveEmbedContext.of(context), livePreviewBlockField],
  });
  const widgets = (current) => {
    const blocks = [];
    current.field(livePreviewBlockField).between(0, doc.length, (from, to, deco) => {
      if (deco.widget.constructor.name === 'EmbedWidget') {
        assert.equal(deco.spec.block, true);
        assert.equal(deco.widget.context, context);
        blocks.push(doc.slice(from, to));
      }
    });
    return blocks;
  };
  assert.deepEqual(widgets(state), ['![[folder/Note|Alias]]']);
  assert.deepEqual(widgets(state.update({ selection: { anchor: doc.indexOf('![[folder/') } }).state), ['![[Other]]']);

  const plugin = livePreviewPlugin.create({ state, visibleRanges: [{ from: 0, to: doc.length }] });
  plugin.decorations.between(0, doc.length, (from, to, deco) => {
    assert.ok(to <= state.doc.lineAt(from).to);
    assert.notEqual(deco.widget?.constructor.name, 'EmbedWidget');
    assert.notEqual(state.doc.lineAt(from).number, 8, 'inline note embed must stay literal');
  });
});

test('embed widget requests the raw block line, translates errors and opens canonical link', async () => {
  const calls = [];
  const error = { dataset: { embedError: 'cycle' } };
  const link = { getAttribute: () => 'vault-note:folder/Foo.md' };
  let onClick;
  let html = '';
  const node = {
    isConnected: true,
    set innerHTML(value) { html = value; },
    addEventListener(_, listener) { onClick = listener; },
    querySelectorAll: () => [error],
  };
  const context = {
    render: async (line) => { calls.push(line); return '<div class="note-embed"></div>'; },
    isCurrent: () => true,
    openLink: (anchor) => calls.push(anchor.getAttribute('href')),
  };
  const state = EditorState.create({
    doc: '# Parent\n![[Foo]]',
    extensions: [liveEmbedContext.of(context), livePreviewBlockField],
  });
  state.field(livePreviewBlockField).between(0, state.doc.length, (_, __, deco) => {
    deco.widget.toDOM({
      dom: { ownerDocument: { createElement: () => node } },
      requestMeasure: () => calls.push('measure'),
    });
  });
  await Promise.resolve();
  assert.equal(html, '<div class="note-embed"></div>');
  assert.equal(error.textContent, 'Inclusion circulaire de notes.');
  onClick({ target: { closest: () => link }, preventDefault: () => calls.push('prevent') });
  assert.deepEqual(calls, ['![[Foo]]', 'measure', 'prevent', 'vault-note:folder/Foo.md']);
});

test('diagram embeds live in the block StateField and swap to source under the cursor', () => {
  const drawio = '![[Diagrams/Schéma.drawio|Diagram]]';
  const excalidraw = '![[Sketch.excalidraw]]';
  const excalidrawMarkdown = '![[./Sketch.excalidraw.md|Obsidian]]';
  const doc = [
    '# Active', '', drawio, '', excalidraw, '', excalidrawMarkdown, '', 'Inline ![[Inline.drawio]]',
    '', '```md', '![[Fenced.drawio]]', '```', '', '![[Photo.png]]', '',
  ].join('\n');
  const state = EditorState.create({
    doc, extensions: [markdown(), liveEmbedContext.of({}), livePreviewBlockField],
  });
  const renderedBlocks = (current) => {
    const lines = [];
    current.field(livePreviewBlockField).between(0, doc.length, (from, to, deco) => {
      if (deco.widget?.constructor.name === 'EmbedWidget') {
        assert.equal(deco.spec.block, true);
        lines.push(doc.slice(from, to));
      }
    });
    return lines;
  };
  assert.deepEqual(renderedBlocks(state), [drawio, excalidraw, excalidrawMarkdown]);
  const active = state.update({ selection: { anchor: doc.indexOf(drawio) + 3 } }).state;
  assert.deepEqual(renderedBlocks(active), [excalidraw, excalidrawMarkdown]);
  const editingMarkdown = state.update({ selection: { anchor: doc.indexOf(excalidrawMarkdown) + 3 } }).state;
  assert.deepEqual(renderedBlocks(editingMarkdown), [drawio, excalidraw]);
  const plugin = livePreviewPlugin.create({ state, visibleRanges: [{ from: 0, to: doc.length }] });
  plugin.decorations.between(0, doc.length, (_, __, deco) => {
    assert.notEqual(deco.widget?.constructor.name, 'EmbedWidget');
  });
});

test('embed errors are localized using only text and memoized requests can retry failures', async () => {
  const nodes = ['missing', 'cycle', 'depth', 'invalid', 'other'].map((embedError) => ({ dataset: { embedError } }));
  translateEmbedErrors({ querySelectorAll: () => nodes }, (key) => `<${key}>`);
  assert.deepEqual(nodes.map((node) => node.textContent), [
    '<embedMissing>', '<embedCycle>', '<embedDepth>', '<embedInvalid>', undefined,
  ]);
  let calls = 0;
  const render = memoizeEmbedRenderer(async (line) => {
    if (++calls === 1) throw new Error('offline');
    return line;
  });
  const first = render('![[A]]');
  assert.equal(render('![[A]]'), first);
  await assert.rejects(first, /offline/);
  assert.equal(await render('![[A]]'), '![[A]]');
  assert.equal(await render('![[A]]'), '![[A]]');
  assert.equal(calls, 2);
});

test('external edits preserve selection positions outside the changed span', () => {
  const before = 'First\nSecond\nThird';
  const after = 'First\nReplaced\nThird';
  const state = EditorState.create({ doc: before, selection: { anchor: before.indexOf('Third') + 2 } });
  const next = state.update({ changes: externalDocumentChange(before, after) }).state;
  assert.equal(next.doc.toString(), after);
  assert.equal(next.selection.main.head, after.indexOf('Third') + 2);
});

test('img-gallery fences become gallery widgets outside the cursor, code blocks otherwise', () => {
  const doc = ['# Photos', '', '```img-gallery', 'path: 2_images', 'type: vertical', '```', '', '```js', 'x()', '```', 'end'].join('\n');
  const hydrated = [];
  const released = [];
  const context = {
    hydrateGallery: (el, source) => hydrated.push([el, source]),
    releaseGallery: (el) => released.push(el),
  };
  const widgetsOf = (state) => {
    const found = [];
    state.field(livePreviewBlockField).between(0, state.doc.length, (from, to, deco) => {
      found.push([deco.widget.constructor.name, state.doc.sliceString(from, to).split('\n')[0]]);
    });
    return found;
  };
  const withContext = EditorState.create({
    doc, selection: { anchor: doc.length },
    extensions: [markdown(), liveEmbedContext.of(context), livePreviewBlockField],
  });
  assert.deepEqual(widgetsOf(withContext), [['GalleryWidget', '```img-gallery'], ['CodeBlockWidget', '```js']]);

  const inside = withContext.update({ selection: { anchor: doc.indexOf('path:') } }).state;
  assert.deepEqual(widgetsOf(inside), [['CodeBlockWidget', '```js']], 'source shown under the cursor');

  const withoutContext = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown(), livePreviewBlockField] });
  assert.deepEqual(widgetsOf(withoutContext), [['CodeBlockWidget', '```img-gallery'], ['CodeBlockWidget', '```js']]);

  withContext.field(livePreviewBlockField).between(0, doc.length, (_, __, deco) => {
    if (deco.widget.constructor.name !== 'GalleryWidget') return;
    const listeners = [];
    const node = { addEventListener: (...args) => listeners.push(args) };
    const dom = deco.widget.toDOM({ dom: { ownerDocument: { createElement: () => node } }, requestMeasure() {} });
    assert.equal(dom, node);
    assert.equal(node.className, 'lp-gallery img-gallery-block');
    assert.equal(listeners[0][0], 'load');
    deco.widget.destroy(dom);
  });
  assert.deepEqual(hydrated.map(([, source]) => source), ['path: 2_images\ntype: vertical']);
  assert.equal(released.length, 1);
});

test('Live Preview renders math and mermaid outside the active block, source inside', () => {
  const doc = 'Intro $e=mc^2$ et `$code$` et $5 ou $6\n\n- puce $a_1$ _b_\n\n$$\n\\frac{a}{b}\n$$\n\n```mermaid\ngraph TD\nA-->B\n```\n\n    $indent$\n\nFin';
  const widgetsAt = (pos) => {
    const state = EditorState.create({
      doc, selection: EditorSelection.cursor(pos), extensions: [markdown(), livePreviewBlockField],
    });
    const plugin = livePreviewPlugin.create({ state, visibleRanges: [{ from: 0, to: doc.length }] });
    const found = [];
    const collect = (from, to, deco) => {
      if (deco.widget) found.push({ name: deco.widget.constructor.name, text: doc.slice(from, to), tex: deco.widget.tex });
    };
    plugin.decorations.between(0, doc.length, collect);
    state.field(livePreviewBlockField).between(0, doc.length, collect);
    return found;
  };
  const outside = widgetsAt(doc.length);
  const math = outside.filter((w) => w.name === 'MathWidget').map((w) => w.text);
  assert.deepEqual(math.sort(), ['$$\n\\frac{a}{b}\n$$', '$a_1$', '$e=mc^2$'].sort());
  assert.equal(outside.filter((w) => w.name === 'MermaidWidget').length, 1);
  assert.ok(!outside.some((w) => w.name === 'CodeBlockWidget' && w.text.includes('mermaid')));

  const inLine = widgetsAt(doc.indexOf('mc^2'));
  assert.ok(!inLine.some((w) => w.text === '$e=mc^2$'), 'cursor in the paragraph shows the source');
  const inBlock = widgetsAt(doc.indexOf('frac'));
  assert.ok(!inBlock.some((w) => w.text.startsWith('$$')), 'cursor in $$ block shows the source');
  const inMermaid = widgetsAt(doc.indexOf('A-->B'));
  assert.ok(!inMermaid.some((w) => w.name === 'MermaidWidget'));
});

test('Live Preview code widget keeps the fence language so Python blocks get highlighted', () => {
  const widgetFor = (fence) => {
    const doc = `${fence}\ndef f(): return len([1])\n\`\`\`\n\nfin`;
    const state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown(), livePreviewBlockField] });
    let widget;
    state.field(livePreviewBlockField).between(0, doc.length, (_, __, deco) => {
      if (deco.widget?.constructor.name === 'CodeBlockWidget') widget = deco.widget;
    });
    return widget;
  };
  const render = (widget) => {
    const made = [];
    const createElement = (tag) => {
      const node = {
        tag, className: '', children: [], textContent: '',
        appendChild(child) { this.children.push(child); },
        querySelectorAll: () => [],
      };
      made.push(node);
      return node;
    };
    const previous = globalThis.document;
    globalThis.document = { createElement };
    try { widget.toDOM(); } finally { globalThis.document = previous; }
    return made.find((node) => node.tag === 'code');
  };
  const code = render(widgetFor('```python'));
  assert.equal(code.className, 'language-python');
  assert.equal(code.textContent, 'def f(): return len([1])');
  assert.equal(render(widgetFor('```"><img')).className, '', 'unsafe info strings add no class');
});
