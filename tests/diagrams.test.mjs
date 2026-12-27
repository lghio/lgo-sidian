import test from 'node:test';
import assert from 'node:assert/strict';
import { diagramFormat, isDiagramPath, decodeDiagramLink, isBlockDiagramEmbed } from '../src/js/diagrams/paths.js';
import { readScene, mergeScene, localRaster, elementRevision } from '../src/js/diagrams/excalidrawModel.js';

test('diagram paths round-trip Unicode and literal percent signs through canonical links', () => {
  const path = 'Notes FR/Schéma 100%.DRAWIO';
  assert.equal(diagramFormat(path), 'drawio');
  assert.equal(diagramFormat('Croquis.Excalidraw'), 'excalidraw');
  assert.equal(isDiagramPath(path), true);
  assert.equal(decodeDiagramLink(`vault-diagram:${encodeURIComponent(path)}`), path);
  assert.equal(decodeDiagramLink('vault-diagram:Notes%20FR/Sch%C3%A9ma%20100%25.DRAWIO'), path);
  assert.equal(decodeDiagramLink('vault-note:Sch%C3%A9ma.drawio'), null);
  assert.equal(decodeDiagramLink('vault-diagram:Sch%C3.drawio'), null);
});

test('diagram paths reject private, ambiguous and oversized components', () => {
  for (const path of [
    '.obsidian/Plan.drawio', '/Plan.drawio', 'Folder//Plan.drawio', 'Folder\\Plan.drawio',
    'Folder /Plan.drawio', 'A.tmp.md/Plan.drawio', 'LPT¹.drawio', 'AUX/Plan.drawio',
    'Plan#Part.drawio', 'Plan[part].drawio', 'Note.md', 'Plan.drawio.', 'X\u001f.drawio',
    `${'é'.repeat(125)}.drawio`, `${`${'a'.repeat(250)}/`.repeat(17)}Plan.drawio`,
  ]) {
    assert.equal(isDiagramPath(path), false, path);
    assert.equal(decodeDiagramLink(`vault-diagram:${encodeURIComponent(path)}`), null, path);
  }
  assert.equal(isDiagramPath(`${'a'.repeat(248)}.drawio`), true);
  assert.equal(isDiagramPath(`${'a'.repeat(249)}.drawio`), false);
});

test('frontend path gate matches the vault exclusions on any path component', () => {
  const privatePaths = ['NODE_MODULES/Plan.drawio', 'Folder/target/Plan.drawio', 'Thumbs.db/Plan.drawio'];
  assert.deepEqual(privatePaths.filter(isDiagramPath), []);
});

test('diagram embed detection is block-only and does not take over notes or raster embeds', () => {
  assert.equal(isBlockDiagramEmbed('   ![[Folder/Schéma.DRAWIO|Alias]]\t'), true);
  assert.equal(isBlockDiagramEmbed('![[Croquis.excalidraw]]'), true);
  for (const line of ['    ![[Plan.drawio]]', 'text ![[Plan.drawio]]', '![[Plan.drawio]] text',
    '[[Plan.drawio]]', '![[Note.md]]', '![[photo.png]]']) {
    assert.equal(isBlockDiagramEmbed(line), false, line);
  }
});

test('Excalidraw model keeps unknown data on save without exposing it to the graphical engine', () => {
  const omitted = { id: 'future', type: 'future-shape', data: [1, 2] };
  const original = {
    id: 'box', type: 'rectangle', x: 200_000, width: 90, height: 42,
    link: 'https://example.invalid/fixture', customData: { original: 1 },
  };
  const input = {
    type: 'excalidraw', version: 2, source: 'fixture', futureMetadata: 'keep',
    elements: [omitted, original], appState: { futureState: true, viewBackgroundColor: '#abc' },
    files: { invalid: { mimeType: 'image/png', dataURL: 'not a raster data URL' } },
  };
  const scene = readScene(JSON.stringify(input));
  assert.deepEqual(scene.omitted, [omitted]);
  assert.equal(scene.elements.length, 1);
  assert.equal(scene.elements[0].x, 100_000);
  assert.equal(scene.elements[0].link, null);
  assert.equal(scene.elements[0].customData, undefined);
  assert.deepEqual(Object.keys(scene.files), []);
  assert.equal(scene.appState.futureState, undefined);
  const output = JSON.parse(mergeScene(scene, {
    elements: [{ ...scene.elements[0], x: 20 }],
    appState: { viewBackgroundColor: '#fff' }, files: {},
  }));
  assert.equal(output.futureMetadata, 'keep');
  assert.equal(output.source, 'fixture');
  assert.deepEqual(output.elements[0], omitted);
  assert.equal(output.elements[1].x, 20);
  assert.equal(output.elements[1].link, original.link);
  assert.deepEqual(output.elements[1].customData, original.customData);
  assert.equal(output.appState.futureState, true);
  assert.deepEqual(output.files, input.files);
});

test('Excalidraw model rejects malformed scenes and out-of-budget elements and rasters', () => {
  const doc = (elements) => JSON.stringify({ type: 'excalidraw', elements });
  assert.throws(() => readScene('{'), /^Error: invalid$/);
  assert.throws(() => readScene(doc([null])), /^Error: invalid$/);
  const box = { type: 'rectangle', id: 'box' };
  assert.throws(() => readScene(doc([box, box])), /^Error: invalid$/);
  assert.throws(() => readScene(doc(Array(1601).fill(box))), /^Error: limit$/);
  assert.throws(() => readScene(doc([{ type: 'line', id: 'line', points: Array(50_001).fill([0, 0]) }])),
    /^Error: limit$/);
  assert.equal(localRaster('data:image/png;base64,aGVsbG8=', 'image/png'), null);
  assert.equal(localRaster('data:image/svg+xml;base64,PHN2Zy8+', 'image/svg+xml'), null);
});

test('Excalidraw rejects a duplicate ID even if the first element is opaque to the editor', () => {
  const content = JSON.stringify({ type: 'excalidraw', elements: [
    { id: 'same-id', type: 'future-shape', customData: { keep: true } },
    { id: 'same-id', type: 'rectangle', width: 40, height: 25 },
  ] });
  assert.throws(() => readScene(content), /^Error: invalid$/);
});

test('Excalidraw preserves original coordinates of elements not edited in the projection', () => {
  const original = { id: 'box', type: 'rectangle', x: 200_000, width: 90, height: 42 };
  const scene = readScene(JSON.stringify({ type: 'excalidraw', elements: [original] }));
  const baseline = new Map([['box', elementRevision(scene.elements[0])]]);
  const output = JSON.parse(mergeScene(scene, {
    elements: [...scene.elements, { id: 'new-box', type: 'rectangle' }], appState: {}, files: {},
  }, baseline));
  assert.deepEqual(output.elements[0], original);
  assert.equal(output.elements[1].id, 'new-box');
});
