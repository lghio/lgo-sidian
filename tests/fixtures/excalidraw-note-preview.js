import '../../src/css/style.css';
import { createEditor } from '../../src/js/editor.js';
import { renderMarkdown } from '../../src/js/transport.js';
import { hydrateExcalidrawNotePreview, prepareExcalidrawNotePreview } from '../../src/js/diagrams/previews.js';
import compressed from './atelier-dessin.md?raw';
import json from './rectangle.excalidraw.md?raw';

const editorHost = document.getElementById('fixtureEditor');
const preview = document.getElementById('fixturePreview');
const editor = createEditor(editorHost, {});
const notes = {
  compressed, json,
  invalid: compressed.replace(/^N4Ig.*$/m, 'not a compressed scene'),
  ordinary: compressed.replace('excalidraw-plugin:', 'ordinary-property:'),
};
let version = 0;
let current;

window.fixture = {
  async show(mode, name = 'compressed') {
    const snapshot = ++version;
    const content = notes[name];
    if (name !== current) editor.setValue(content);
    current = name;
    editorHost.hidden = mode === 'view';
    editor.setLivePreview(mode === 'live');
    editor.refresh();
    preview.replaceChildren();
    if (mode !== 'view' && mode !== 'split') return;
    const drawing = prepareExcalidrawNotePreview(content);
    const html = await renderMarkdown(drawing?.markdown ?? content, 'Fixture.md');
    const isCurrent = () => version === snapshot;
    if (!isCurrent()) return;
    preview.innerHTML = html;
    hydrateExcalidrawNotePreview(preview, drawing, isCurrent);
  },
  moveTo(text) {
    editor.moveToLine(editor.getValue().split('\n').findIndex((line) => line.includes(text)));
  },
  source: editor.getValue,
  renderSource: () => renderMarkdown(editor.getValue(), 'Fixture.md'),
};
