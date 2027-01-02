import assert from 'node:assert/strict';
import test from 'node:test';
import { canOpenDashboardFile } from '../src/js/dashboardCatalog.js';
import {
  buildDiagramTree, countTreeItems, diagramDragText, diagramFileKind, diagramLinkText, diagramRenameSuffix,
  diagramRevealTarget, diagramTitle, extractMermaidBlock, filterCatalog, groupByFolder, normalizeCatalog, onlyNativeDiagrams,
  ownLineInsertion, readDiagramViewPrefs, sortCatalog, suggestDiagramPath, thumbnailSource, touchesDiagramView,
  writeDiagramViewPrefs,
} from '../src/js/diagrams/sidebarModel.js';

const at = (day) => new Date(Date.UTC(2026, 1, day)).toISOString();
const raw = [
  { relativePath: 'Flux.drawio', kind: 'drawio', modifiedAt: at(3), referenceCount: 2 },
  { relativePath: 'Plans/Salle.excalidraw', kind: 'excalidraw', modifiedAt: at(5), referenceCount: 0 },
  { relativePath: 'Plans/Croquis.excalidraw.md', kind: 'excalidrawMd', modifiedAt: at(1) },
  { relativePath: 'Plans/Réseau.drawio.svg', kind: 'drawioSvg', modifiedAt: at(2) },
  { relativePath: 'Archive/Vieux/Carte.drawio.png', kind: 'drawioPng', modifiedAt: at(4) },
  { relativePath: 'Notes/Archi 10.md', kind: 'mermaid', modifiedAt: at(6), mermaidBlocks: 3, mermaidLine: 7 },
  { relativePath: 'Notes/Archi 2.md', kind: 'mermaid', modifiedAt: at(6), mermaidBlocks: 1, mermaidLine: 2 },
];
const catalog = normalizeCatalog(raw);
const paths = (entries) => entries.map((entry) => entry.relativePath);

test('recognizes every listed diagram type and excludes derived exports and sidecars', () => {
  assert.equal(diagramFileKind('a.excalidraw'), 'excalidraw');
  assert.equal(diagramFileKind('A/B.Excalidraw.MD'), 'excalidrawMd');
  assert.equal(diagramFileKind('a.drawio'), 'drawio');
  assert.equal(diagramFileKind('a.drawio.svg'), 'drawioSvg');
  assert.equal(diagramFileKind('a.DRAWIO.PNG'), 'drawioPng');
  for (const path of ['a.excalidraw.svg', 'a.excalidraw.png', 'a.sidecar.md', 'x.excalidraw.sidecar.md',
    'a.md', 'a.svg', '.drawio', 'dir.drawio/a.png', '']) {
    assert.equal(diagramFileKind(path), null, path);
  }
});

test('normalizes the core catalog: kind must match the name, duplicates and unknown entries dropped', () => {
  assert.equal(catalog.length, raw.length);
  const mermaid = catalog.find((entry) => entry.relativePath === 'Notes/Archi 10.md');
  assert.deepEqual(mermaid, {
    relativePath: 'Notes/Archi 10.md', kind: 'mermaid', family: 'mermaid', modifiedAt: at(6),
    referenceCount: null, mermaidBlocks: 3, mermaidLine: 7,
  });
  assert.equal(catalog[0].referenceCount, 2);
  assert.equal(catalog[0].family, 'drawio');
  const odd = normalizeCatalog([
    { relativePath: 'x.excalidraw.png', kind: 'excalidraw' }, // dérivé
    { relativePath: 'y.drawio', kind: 'excalidraw' }, // type incohérent
    { relativePath: 'z.excalidraw.md', kind: 'mermaid' }, // note dessin, pas Mermaid
    { relativePath: 'w.sidecar.md', kind: 'mermaid' },
    { relativePath: 'legacy.drawio' }, // ancien serveur sans `kind`
    { relativePath: 'legacy.drawio', kind: 'drawio' },
    { relativePath: 'm.md', kind: 'mermaid' }, // champs absents : 1 bloc, ligne 1
    null, { relativePath: 42 },
  ]);
  assert.deepEqual(odd.map((entry) => [entry.relativePath, entry.kind]), [['legacy.drawio', 'drawio'], ['m.md', 'mermaid']]);
  assert.equal(odd[1].mermaidBlocks, 1);
  assert.equal(odd[1].mermaidLine, 1);
  assert.deepEqual(normalizeCatalog(undefined), []);
});

test('titles drop the type suffix; rename keeps the full compound extension', () => {
  const title = (path) => diagramTitle(catalog.find((entry) => entry.relativePath === path));
  assert.equal(title('Plans/Réseau.drawio.svg'), 'Réseau');
  assert.equal(title('Plans/Croquis.excalidraw.md'), 'Croquis');
  assert.equal(title('Notes/Archi 2.md'), 'Archi 2');
  assert.equal(diagramRenameSuffix(catalog.find((entry) => entry.kind === 'drawioPng')), '.DRAWIO.PNG'.toLowerCase());
  assert.equal(diagramRenameSuffix({ relativePath: 'A.Drawio.SVG', kind: 'drawioSvg' }), '.Drawio.SVG');
  assert.equal(diagramRenameSuffix({ relativePath: 'n.md', kind: 'mermaid' }), '.md');
});

test('text filter (full path, case-insensitive) combines with the type chips', () => {
  assert.deepEqual(paths(filterCatalog(catalog, { query: 'PLANS/' })),
    ['Plans/Salle.excalidraw', 'Plans/Croquis.excalidraw.md', 'Plans/Réseau.drawio.svg']);
  assert.deepEqual(paths(filterCatalog(catalog, { query: 'plans', families: ['drawio'] })), ['Plans/Réseau.drawio.svg']);
  assert.deepEqual(paths(filterCatalog(catalog, { families: ['mermaid'] })), ['Notes/Archi 10.md', 'Notes/Archi 2.md']);
  assert.deepEqual(filterCatalog(catalog, { families: [] }), []);
  assert.equal(filterCatalog(catalog, { query: '   ' }).length, catalog.length);
});

test('sorts by natural name or by date (recent first, name as tie-breaker) without mutating', () => {
  const before = paths(catalog);
  assert.deepEqual(sortCatalog(catalog, 'name').map(diagramTitle),
    ['Archi 2', 'Archi 10', 'Carte', 'Croquis', 'Flux', 'Réseau', 'Salle']);
  assert.deepEqual(sortCatalog(catalog, 'date').map(diagramTitle),
    ['Archi 2', 'Archi 10', 'Salle', 'Carte', 'Flux', 'Réseau', 'Croquis']);
  assert.deepEqual(paths(catalog), before);
});

test('groups by folder (root first) and builds a sorted folder tree', () => {
  const groups = groupByFolder(sortCatalog(catalog, 'name'));
  assert.deepEqual(groups.map((group) => group.folder), ['', 'Archive/Vieux', 'Notes', 'Plans']);
  assert.deepEqual(groups[3].items.map(diagramTitle), ['Croquis', 'Réseau', 'Salle']);
  const tree = buildDiagramTree(catalog);
  assert.deepEqual(paths(tree.items), ['Flux.drawio']);
  assert.deepEqual(tree.folders.map((folder) => folder.name), ['Archive', 'Notes', 'Plans']);
  assert.equal(tree.folders[0].folders[0].path, 'Archive/Vieux');
  assert.equal(countTreeItems(tree), catalog.length);
  assert.equal(countTreeItems(tree.folders[0]), 1);
});

test('thumbnail source never needs a diagram engine and changes key with the dates', () => {
  const entry = (path) => catalog.find((item) => item.relativePath === path);
  const files = new Map([
    ['Plans/Salle.excalidraw.svg', at(9)],
    ['Plans/Croquis.excalidraw.png', at(8)],
    ['Flux.drawio.png', at(7)],
  ]);
  const excalidraw = thumbnailSource(entry('Plans/Salle.excalidraw'), files);
  assert.equal(excalidraw.type, 'image');
  assert.equal(excalidraw.path, 'Plans/Salle.excalidraw.svg');
  assert.equal(thumbnailSource(entry('Plans/Croquis.excalidraw.md'), files).path, 'Plans/Croquis.excalidraw.png');
  assert.equal(thumbnailSource(entry('Flux.drawio'), files).path, 'Flux.drawio.png');
  assert.deepEqual(thumbnailSource(entry('Flux.drawio')), { type: 'icon', family: 'drawio', key: 'icon\u0000drawio' });
  const svg = thumbnailSource(entry('Plans/Réseau.drawio.svg'), files);
  assert.deepEqual([svg.type, svg.path], ['image', 'Plans/Réseau.drawio.svg']);
  assert.equal(thumbnailSource(entry('Archive/Vieux/Carte.drawio.png')).type, 'image');
  const mermaid = thumbnailSource(entry('Notes/Archi 10.md'));
  assert.deepEqual([mermaid.type, mermaid.path, mermaid.line], ['mermaid', 'Notes/Archi 10.md', 7]);
  const newer = new Map(files).set('Plans/Salle.excalidraw.svg', at(10));
  assert.notEqual(thumbnailSource(entry('Plans/Salle.excalidraw'), newer).key, excalidraw.key);
  assert.notEqual(thumbnailSource({ ...entry('Notes/Archi 10.md'), modifiedAt: at(11) }).key, mermaid.key);
});

test('extracts the Mermaid block at the fence line, in quotes, lists and tilde fences', () => {
  const text = [
    '# Titre', // 1
    '```mermaid', // 2
    'graph TD', // 3
    '  A-->B', // 4
    '```', // 5
    '> ```mermaid', // 6
    '> sequenceDiagram', // 7
    '>   A->>B: hi', // 8
    '> ```', // 9
    '- item', // 10
    '  ~~~~ mermaid', // 11
    '  pie', // 12
    '  ~~~', // 13 (trop court : ne ferme pas)
    '  "a" : 1', // 14
    '  ~~~~', // 15
    '```mermaid', // 16
    '```', // 17
  ].join('\r\n');
  assert.equal(extractMermaidBlock(text, 2), 'graph TD\n  A-->B');
  assert.equal(extractMermaidBlock(text, 6), 'sequenceDiagram\n  A->>B: hi');
  assert.equal(extractMermaidBlock(text, 11), 'pie\n~~~\n"a" : 1');
  assert.equal(extractMermaidBlock(text, 16), null); // bloc vide
  assert.equal(extractMermaidBlock(text, 3), null); // pas une clôture
  assert.equal(extractMermaidBlock(text, 99), null);
  assert.equal(extractMermaidBlock('\uFEFF```mermaid\nflowchart LR\n', 1), 'flowchart LR'); // non fermé
  assert.equal(extractMermaidBlock('```Mermaid\nflowchart LR\n```', 1), 'flowchart LR'); // accepté par le catalogue Rust
  assert.equal(extractMermaidBlock('```mermaidx\nA\n```', 1), null);
});

test('drag and copy-link texts follow the embed conventions', () => {
  const entry = (path) => catalog.find((item) => item.relativePath === path);
  assert.equal(diagramDragText(entry('Flux.drawio')), '![[Flux.drawio]]');
  assert.equal(diagramDragText(entry('Plans/Réseau.drawio.svg')), '![[Plans/Réseau.drawio.svg]]');
  // Nom complet : la forme courte serait prise pour un diagramme natif.
  assert.equal(diagramDragText(entry('Plans/Croquis.excalidraw.md')), '![[Plans/Croquis.excalidraw.md]]');
  assert.equal(diagramDragText(entry('Notes/Archi 2.md')), '[[Notes/Archi 2]]');
  assert.equal(diagramLinkText(entry('Flux.drawio')), '[[Flux.drawio]]');
  assert.equal(diagramLinkText(entry('Notes/Archi 2.md')), '[[Notes/Archi 2]]');
});

test('dropped links land on their own line', () => {
  const line = (from, text) => ({ from, to: from + text.length, text });
  assert.deepEqual(ownLineInsertion(line(10, '   '), 12, '![[a.drawio]]'), { from: 10, to: 13, insert: '![[a.drawio]]', cursor: 23 });
  assert.deepEqual(ownLineInsertion(line(10, 'texte'), 10, 'L'), { from: 10, to: 10, insert: 'L\n', cursor: 11 });
  assert.deepEqual(ownLineInsertion(line(10, 'texte'), 12, 'L'), { from: 15, to: 15, insert: '\nL', cursor: 17 });
});

test('suggests a free path for new diagrams (case-insensitive)', () => {
  assert.equal(suggestDiagramPath([], { base: 'Diagramme' }), 'Diagramme.excalidraw');
  assert.equal(suggestDiagramPath(['Plans/diagram.DRAWIO', 'Plans/Diagram 1.drawio'], { folder: 'Plans', format: 'drawio' }),
    'Plans/Diagram 2.drawio');
});

test('view preferences persist and fall back to defaults', () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  assert.deepEqual(readDiagramViewPrefs(storage), { layout: 'gallery', sort: 'name', families: ['mermaid', 'drawio', 'excalidraw'] });
  writeDiagramViewPrefs(storage, { layout: 'tree', sort: 'date', families: ['excalidraw', 'mermaid'] });
  assert.deepEqual(readDiagramViewPrefs(storage), { layout: 'tree', sort: 'date', families: ['mermaid', 'excalidraw'] });
  store.set('diagramView.layout', 'bogus');
  store.set('diagramView.families', '{oops');
  assert.deepEqual(readDiagramViewPrefs(storage), { layout: 'gallery', sort: 'date', families: ['mermaid', 'drawio', 'excalidraw'] });
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(readDiagramViewPrefs(broken).layout, 'gallery');
  assert.doesNotThrow(() => writeDiagramViewPrefs(broken, { layout: 'list', sort: 'name', families: [] }));
});

test('watcher paths: which events refresh the view and which skip the note reload', () => {
  assert.equal(touchesDiagramView(new Set(['a.drawio'])), true);
  assert.equal(touchesDiagramView(['Notes/x.md']), true); // note Mermaid potentielle
  assert.equal(touchesDiagramView(['a.excalidraw.png']), true); // miniature voisine
  assert.equal(touchesDiagramView(['a.pdf', 'b.txt']), false);
  assert.equal(onlyNativeDiagrams(['a.drawio', 'b.Excalidraw']), true);
  assert.equal(onlyNativeDiagrams(['a.drawio', 'b.drawio.svg']), false);
  assert.equal(onlyNativeDiagrams(['a.excalidraw.md']), false);
  assert.equal(onlyNativeDiagrams([]), false);
});

test('"Reveal in Files view" targets only entries listed in the file tree', () => {
  const entry = (path) => catalog.find((item) => item.relativePath === path);
  assert.deepEqual(diagramRevealTarget(entry('Notes/Archi 2.md')), { path: 'Notes/Archi 2.md', attachment: false });
  assert.deepEqual(diagramRevealTarget(entry('Plans/Croquis.excalidraw.md')),
    { path: 'Plans/Croquis.excalidraw.md', attachment: false });
  assert.deepEqual(diagramRevealTarget(entry('Plans/Réseau.drawio.svg')), { path: 'Plans/Réseau.drawio.svg', attachment: true });
  assert.deepEqual(diagramRevealTarget(entry('Archive/Vieux/Carte.drawio.png')),
    { path: 'Archive/Vieux/Carte.drawio.png', attachment: true });
  // Diagrammes natifs : absents de l'arborescence Fichiers.
  assert.equal(diagramRevealTarget(entry('Flux.drawio')), null);
  assert.equal(diagramRevealTarget(entry('Plans/Salle.excalidraw')), null);
  assert.equal(diagramRevealTarget(undefined), null);
});

test('dashboard opens native diagrams only when the diagrams module is enabled', () => {
  const diagram = { relativePath: 'Flux.drawio', kind: 'diagram' };
  assert.equal(canOpenDashboardFile(diagram), false);
  assert.equal(canOpenDashboardFile(diagram, 0), false); // callback de filter()
  assert.equal(canOpenDashboardFile(diagram, { diagrams: true }), true);
  assert.equal(canOpenDashboardFile({ relativePath: 'n.md', kind: 'note' }, { diagrams: false }), true);
});
