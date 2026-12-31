import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diagramFormat, isDiagramPath, decodeDiagramLink, isBlockDiagramEmbed } from '../src/js/diagrams/paths.js';
import { readScene, mergeScene, localRaster, elementRevision } from '../src/js/diagrams/excalidrawModel.js';
import { extractExcalidrawDrawing } from '../src/js/diagrams/excalidrawMarkdown.js';
import {
  cacheMissingDiagramReads, createExcalidrawMarkdownPreviewLoader, hydrateExcalidrawMarkdownPreviews,
} from '../src/js/diagrams/previews.js';
import { MESSAGES } from '../src/js/messages.js';

const rectangleNote = readFileSync(new URL('./fixtures/rectangle.excalidraw.md', import.meta.url), 'utf8');
const frontmatter = '---\nexcalidraw-plugin: parsed\n---\n';
const jsonFence = '```json\n{"type":"excalidraw","elements":[]}\n```\n';
const compressed = `${frontmatter}# Drawing\n\`\`\`compressed-json\nNot decoded.\n\`\`\`\n`;

test('native web preview shares a typed miss across renders, but retries after expiry', async () => {
  const missing = Object.assign(new Error('diagram_not_found'), { status: 404, code: 'diagram_not_found' });
  let time = 0;
  let count = 0;
  const restored = { content: '{}' };
  const fixture = async () => {
    count++;
    if (time === 0) throw missing;
    return restored;
  };
  const read = cacheMissingDiagramReads(fixture, () => time);
  const path = 'Drawing 2024-01-02_03.04.05-.excalidraw';
  const first = read(path);
  assert.equal(read(path), first);
  await assert.rejects(first, (error) => error === missing);
  assert.equal(read(path), first);
  assert.equal(count, 1);
  // A new vault/session has its own cache, even for the same relative path.
  await assert.rejects(cacheMissingDiagramReads(fixture)(path), (error) => error === missing);
  time = 30_000;
  assert.equal(await read(path), restored);
  assert.equal(await read(path), restored);
  assert.equal(count, 4);
});

test('native web preview does not retain auth errors, generic 404s or I/O errors', async () => {
  for (const [status, code] of [[401, undefined], [403, undefined], [404, undefined], [500, 'diagram_unavailable']]) {
    const failure = Object.assign(new Error('fixture'), { status, code });
    let count = 0;
    const read = cacheMissingDiagramReads(async () => { count++; throw failure; });
    for (let i = 0; i < 2; i++) await assert.rejects(read('Drawing.excalidraw'), (error) => error === failure);
    assert.equal(count, 2);
  }
});

test('Obsidian Excalidraw JSON is extracted only from a Drawing section and uses the safe scene model', () => {
  const { json } = extractExcalidrawDrawing(rectangleNote);
  const [shape] = readScene(json).elements;
  assert.deepEqual([shape.type, shape.width, shape.height], ['rectangle', 140, 80]);
  for (const heading of ['# Drawing', '## Drawing ##', 'Drawing\n-------']) {
    const note = `\uFEFF---\ntitle: "A # B"\n'excalidraw-plugin': "raw" # plugin mode\n---\n\n${heading}\n\n%%\n${jsonFence}%%\n`;
    assert.deepEqual(readScene(extractExcalidrawDrawing(note.replaceAll('\n', '\r\n')).json).elements, []);
  }
});

test('unmarked Markdown stays a note, even if it contains a scene and a lookalike marker', () => {
  const body = `# Drawing\n${jsonFence}`;
  for (const header of ['', '\n' + frontmatter, 'excalidraw-plugin: parsed\n', '---\nexcalidraw-plugin: parsed\n',
    '---\nplugin: parsed\n---\n', '---\nexcalidraw-plugin: true\n---\n',
    '---\nexcalidraw-plugin: parsed-extra\n---\n', '---\nexcalidraw-plugin: parsed\nexcalidraw-plugin: raw\n---\n',
    '---\ntitle: |\n  excalidraw-plugin: parsed\n---\n', '---\ntags: [\nexcalidraw-plugin: parsed\n]\n---\n',
    '---\ntitle: "\nexcalidraw-plugin: parsed\n"\n---\n']) {
    assert.equal(extractExcalidrawDrawing(header + body), null, header);
  }
  assert.equal(extractExcalidrawDrawing(rectangleNote + 'é'.repeat(1024 * 1024)), null);
});

test('marked notes reject unrelated, nested, ambiguous and unclosed Drawing fences', () => {
  for (const body of [
    `# Text Elements\n${jsonFence}`, `# Drawing\n## Other\n${jsonFence}`,
    `<!--\n# Drawing\n${jsonFence}-->\n`, `\`\`\`\`md\n# Drawing\n${jsonFence}\`\`\`\`\n`,
    `# Drawing\nProse before an example.\n\n${jsonFence}`, `# Drawing\n${jsonFence.slice(0, -4)}`,
    `# Drawing\n${jsonFence}# Drawing\n${jsonFence}`, '# Drawing\n```\n{}\n```\n',
  ]) {
    assert.deepEqual(extractExcalidrawDrawing(frontmatter + body), { message: 'diagramPreviewUnavailable' }, body);
  }
  const bad = extractExcalidrawDrawing(`${frontmatter}## Drawing\n\`\`\`json\nnot JSON\n\`\`\`\n`);
  assert.throws(() => readScene(bad.json), /^Error: invalid$/);
});

test('Markdown preview loader reads the canonical note once and keeps export advice for unreadable compression', async () => {
  const path = 'Plans/Rectangle 100%.excalidraw.md';
  const seen = [];
  let current = true;
  const load = createExcalidrawMarkdownPreviewLoader(async (name) => {
    seen.push(name);
    return { content: name === path ? compressed : '# Ordinary text' };
  }, () => current);
  const first = load(path);
  assert.equal(load(path), first);
  assert.deepEqual(await first, { message: 'diagramMarkdownExport' });
  assert.equal(await load('Other.excalidraw.md'), null);
  current = false;
  assert.equal(await load('Stale.excalidraw.md'), null);
  assert.deepEqual(seen, [path, 'Other.excalidraw.md']);
  assert.match(MESSAGES.diagramMarkdownExport[0], /exportez.*\.excalidraw/);
  assert.match(MESSAGES.diagramMarkdownExport[1], /export.*\.excalidraw/);
});

test('Markdown hydration keeps the original link, leaves fallback alone and ignores stale renders', async () => {
  function embed(path) {
    const doc = { createElement: (tag) => ({ tag, addEventListener() {} }) };
    const link = { getAttribute: () => `vault-note:${encodeURIComponent(path)}`, ownerDocument: doc, textContent: 'Alias' };
    return {
      firstElementChild: link, ownerDocument: doc, isConnected: true, dataset: {},
      classList: new Set(['note-embed']), children: [link, 'normal rendered body'],
      replaceChildren(...children) { this.children = children; },
    };
  }
  const image = embed('Folder/Rectangle 100%.excalidraw.md'), plain = embed('Plain.excalidraw.md');
  const notice = embed('Compressed.excalidraw.md'), other = embed('Normal.md'), stale = embed('Stale.excalidraw.md');
  const png = 'data:image/png;base64,fixture';
  const seen = [];
  const load = async (path) => {
    seen.push(path);
    if (path === 'Plain.excalidraw.md') return null;
    if (path === 'Compressed.excalidraw.md') return { message: 'diagramMarkdownExport' };
    return { data: png };
  };
  let measured = 0;
  hydrateExcalidrawMarkdownPreviews({ querySelectorAll: () => [image, plain, notice, other] },
    load, () => true, () => measured++);
  let current = true;
  hydrateExcalidrawMarkdownPreviews({ querySelectorAll: () => [stale] }, load, () => current);
  current = false;
  await Promise.resolve();
  assert.deepEqual(seen, ['Folder/Rectangle 100%.excalidraw.md', 'Plain.excalidraw.md',
    'Compressed.excalidraw.md', 'Stale.excalidraw.md']);
  assert.ok(image.classList.has('diagram-embed'));
  assert.equal(image.children[0], image.firstElementChild);
  assert.equal(image.children[1].tag, 'img');
  assert.equal(image.children[1].src, png);
  assert.equal(notice.children[0], notice.firstElementChild);
  assert.match(notice.children[1].textContent, /\.excalidraw/);
  for (const unchanged of [plain, other, stale]) assert.equal(unchanged.children[1], 'normal rendered body');
  assert.equal(measured, 2);
});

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
