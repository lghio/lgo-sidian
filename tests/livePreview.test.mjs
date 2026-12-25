import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EditorState, EditorSelection } from '@codemirror/state';
import { livePreviewPlugin } from '../src/js/livePreview.js';

const sample = readFileSync(new URL('../vault/Exemple de rendu.md', import.meta.url), 'utf8');

function decorationsAt(pos) {
  const state = EditorState.create({
    doc: sample,
    selection: EditorSelection.cursor(pos),
  });
  const plugin = livePreviewPlugin.create({ state, visibleRanges: [{ from: 0, to: sample.length }] });
  const found = [];
  plugin.decorations.between(0, sample.length, (from, to, deco) => {
    found.push({ from, to, cls: deco.spec?.class, widget: deco.widget?.constructor?.name, line: state.doc.lineAt(from).number });
  });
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
  assert.ok(widgets.some((w) => w.widget === 'FrontmatterWidget'));
  assert.ok(widgets.some((w) => w.widget === 'TableWidget'));
  assert.equal(widgets.filter((w) => w.widget === 'CodeBlockWidget').length, 2);
  assert.equal(widgets.filter((w) => w.widget === 'CheckboxWidget').length, 2);
  assert.ok(widgets.some((w) => w.widget === 'HtmlWidget'));
});

test('frontmatter shows raw YAML when cursor is inside it, and is hidden when cursor moves below', () => {
  const inside = decorationsAt(10);
  assert.ok(!inside.some((d) => d.widget === 'FrontmatterWidget'));

  const below = decorationsAt(sample.indexOf('# Titre niveau 1'));
  assert.ok(below.some((d) => d.widget === 'FrontmatterWidget'));
});

test('active heading shows raw markdown, other headings render styled', () => {
  const pos = sample.indexOf('## Titre niveau 2') + 3;
  const decos = decorationsAt(pos);
  const h2 = sample.slice(0, pos).split('\n').length;
  assert.ok(!decos.some((d) => d.line === h2 && d.cls === 'lp-h2'), 'active H2 should stay raw');
  assert.ok(decos.some((d) => d.cls === 'lp-h1'), 'inactive H1 should be styled');
  assert.ok(decos.some((d) => d.cls === 'lp-h3'), 'inactive H3 should be styled');
});
