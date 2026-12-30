import { createEditor } from '../../src/js/editor.js';

let edits = 0;
const editor = createEditor(document.getElementById('editor'), { onChange: () => edits++ });
window.spellcheckFixture = { editor, edits: () => edits };
