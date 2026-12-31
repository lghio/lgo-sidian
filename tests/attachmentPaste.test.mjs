import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachmentFolder, attachmentLinksText, attachmentSaveErrorKey, createAttachmentSettings,
  embedLinkTarget, normalizeAttachmentSubfolder, pastedImageName, pickImageFiles, sanitizeAttachmentName,
  DEFAULT_PASTE_PATTERN, createPasteNameSettings, expandPasteName, formatPasteDate, frontmatterImageNameKey, uniquePasteName,
} from '../src/js/attachmentPaste.js';

const file = (name, type, size = 3) => ({ name, type, size });
const transfer = (files, text = '') => ({ files, getData: (type) => (type === 'text/plain' ? text : '') });

test('paste rename pattern expands date, note name and frontmatter key', () => {
  const date = new Date(2026, 2, 7, 9, 5, 4);
  assert.equal(formatPasteDate('YYYY_MM_DD-HH[h]mm', date), '2026_03_07-09h05');
  assert.equal(formatPasteDate('YY-M-D H:m:s [MM]', date), '26-3-7 9:5:4 MM');
  assert.equal(expandPasteName(DEFAULT_PASTE_PATTERN, { date, fileName: 'Réunion.md' }), '2026_03_07-09h05-Réunion');
  assert.equal(expandPasteName('{{imageNameKey}}-{{DATE}}', { date, imageNameKey: 'proj' }), 'proj-20260307090504');
  assert.equal(expandPasteName('a/b:{{fileName}}', { date, fileName: 'x#y.md' }), 'a-b-x-y');
  assert.equal(expandPasteName('{{imageNameKey}}', { date }), 'image');
  assert.equal(frontmatterImageNameKey('---\ntitle: T\nimageNameKey: "projet"\n---\nimageNameKey: no'), 'projet');
  assert.equal(frontmatterImageNameKey('imageNameKey: body only'), '');
});

test('pasted names get -1, -2 suffixes; drops keep their name', () => {
  assert.equal(uniquePasteName('n', 'png', []), 'n.png');
  assert.equal(uniquePasteName('n', 'png', ['N.png', 'n-1.png']), 'n-2.png');
  const two = pickImageFiles(transfer([file('a.png', 'image/png'), file('b.jpg', 'image/jpeg'), file('c.png', 'image/png')]),
    { pasteStem: 'shot', taken: ['shot.png'] });
  assert.deepEqual(two.files.map((entry) => entry.name), ['shot-1.png', 'shot.jpg', 'shot-2.png']);
  const dropped = pickImageFiles(transfer([file('a.png', 'image/png')]), { kind: 'drop', pasteStem: 'shot' });
  assert.deepEqual(dropped.files.map((entry) => entry.name), ['a.png']);
});

test('paste pattern setting persists, resets to default and rejects long patterns', () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  const settings = createPasteNameSettings(storage);
  assert.equal(settings.get(), DEFAULT_PASTE_PATTERN);
  assert.deepEqual(settings.set('{{fileName}}'), { changed: true, persisted: true });
  assert.equal(createPasteNameSettings(storage).get(), '{{fileName}}');
  assert.deepEqual(settings.set('x'.repeat(201)), { changed: false, invalid: true });
  settings.set('  ');
  assert.equal(settings.get(), DEFAULT_PASTE_PATTERN);
  assert.equal(data.size, 0);
});

test('pasted images get Obsidian-style local timestamp names', () => {
  const date = new Date(2026, 11, 31, 4, 5, 6);
  assert.equal(pastedImageName(date), 'Pasted image 20261231040506.png');
  assert.equal(pastedImageName(date, 'image/jpeg'), 'Pasted image 20261231040506.jpg');
  assert.equal(pastedImageName(date, 'image/webp'), 'Pasted image 20261231040506.webp');
});

test('dropped names are kept but cleaned for the vault and wiki links', () => {
  assert.equal(sanitizeAttachmentName('Photo été.JPG'), 'Photo été.JPG');
  assert.equal(sanitizeAttachmentName('a[1]#b|c^d.png'), 'a-1--b-c-d.png');
  assert.equal(sanitizeAttachmentName('../../x.png'), '-..-x.png');
  assert.equal(sanitizeAttachmentName('.hidden.png'), 'hidden.png');
  assert.equal(sanitizeAttachmentName('scan', 'image/png'), 'scan.png');
  assert.equal(sanitizeAttachmentName('', 'image/gif'), 'image.gif');
  const long = sanitizeAttachmentName(`${'é'.repeat(300)}.png`);
  assert.ok(new TextEncoder().encode(long).length <= 200 && long.endsWith('.png'));
});

test('pickImageFiles keeps supported images, counts rejected ones and defers to text paste', () => {
  const now = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(pickImageFiles(transfer([]), { now }), null);
  assert.equal(pickImageFiles(transfer([file('image.png', 'image/png')], 'cells'), { now }), null);
  const pasted = pickImageFiles(transfer([file('image.png', 'image/png')]), { now });
  assert.deepEqual(pasted.files.map((entry) => entry.name), ['Pasted image 20260102030405.png']);
  assert.equal(pasted.rejected, 0);
  const dropped = pickImageFiles(transfer([
    file('a.png', 'image/png'), file('b.svg', 'image/svg+xml'), file('c.pdf', 'application/pdf'), file('d.webp', ''),
  ], 'ignored for drops'), { kind: 'drop', now });
  assert.deepEqual(dropped.files.map((entry) => entry.name), ['a.png', 'd.webp']);
  assert.equal(dropped.rejected, 2);
});

test('destination folder follows the setting (note folder by default)', () => {
  assert.equal(attachmentFolder(undefined, 'Projets/2026/Note.md'), 'Projets/2026');
  assert.equal(attachmentFolder({ mode: 'note' }, 'Note.md'), '');
  assert.equal(attachmentFolder({ mode: 'root' }, 'Projets/Note.md'), '');
  assert.equal(attachmentFolder({ mode: 'folder', folder: 'assets/img' }, 'Projets/Note.md'), 'assets/img');
  assert.equal(attachmentFolder({ mode: 'folder', folder: '../x' }, 'Projets/Note.md'), 'attachments');
  assert.equal(attachmentFolder({ mode: 'bogus' }, 'A/Note.md'), 'A');
  assert.equal(normalizeAttachmentSubfolder(' \\pieces\\jointes/ '), 'pieces/jointes');
  for (const bad of ['', '..', 'a/../b', '.obsidian', 'a//b', 'a:b', 'x.']) {
    assert.equal(normalizeAttachmentSubfolder(bad), null, bad);
  }
});

test('link text is the basename when unique in the vault, else the vault path', () => {
  const paths = ['img/a.png', 'Notes/b.png', 'Other/B.PNG'];
  assert.equal(embedLinkTarget('img/a.png', paths), 'a.png');
  assert.equal(embedLinkTarget('Notes/b.png', paths), 'Notes/b.png');
  assert.equal(embedLinkTarget('c.png', []), 'c.png');
  assert.equal(attachmentLinksText(['img/a.png', 'Notes/b.png'], paths), '![[a.png]]\n![[Notes/b.png]]');
});

test('save errors map to translated keys', () => {
  assert.equal(attachmentSaveErrorKey('unsupported_attachment_type'), 'imagePasteUnsupported');
  assert.equal(attachmentSaveErrorKey({ code: 'attachment_too_large' }), 'imagePasteTooLarge');
  assert.equal(attachmentSaveErrorKey(new Error('attachment_too_large')), 'imagePasteTooLarge');
  assert.equal(attachmentSaveErrorKey(new Error('VAULT_CHANGED: autre')), 'imagePasteVaultChanged');
  assert.equal(attachmentSaveErrorKey(new Error('boom')), 'imagePasteFailed');
});

test('attachment settings are stored locally and reject invalid subfolders', () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const settings = createAttachmentSettings(storage);
  assert.deepEqual(settings.get(), { mode: 'note', folder: 'attachments' });
  assert.deepEqual(settings.set({ mode: 'folder', folder: 'media/img' }), { changed: true, persisted: true });
  assert.equal(settings.set({ folder: '../escape' }).invalid, true);
  assert.deepEqual(createAttachmentSettings(storage).get(), { mode: 'folder', folder: 'media/img' });
  store.set('attachmentFolder.v1', '{broken');
  assert.deepEqual(createAttachmentSettings(storage).get(), { mode: 'note', folder: 'attachments' });
  assert.deepEqual(createAttachmentSettings(null).set({ mode: 'root' }), { changed: true, persisted: false });
});

test('saveAttachment posts raw bytes over HTTP and raw invoke bodies on Tauri', async (t) => {
  const names = ['window', 'localStorage', 'fetch'];
  const originals = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const stub = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true });
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const saved = { relativePath: 'Notes/Pasted image 1.png', name: 'Pasted image 1.png' };
  stub('window', {});
  stub('localStorage', { getItem: () => 'test-only' });
  let status = 201;
  stub('fetch', async (path, options) => {
    assert.equal(path, '/api/attachments?expectedRoot=C%3A%2FVault&folder=Notes&name=Pasted+image.png');
    assert.equal(options.method, 'POST');
    assert.equal(options.body, bytes);
    assert.equal(options.headers['Content-Type'], 'application/octet-stream');
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    return new Response(JSON.stringify(status === 201 ? saved : { code: 'attachment_too_large', error: 'attachment_too_large' }),
      { status });
  });
  const web = await import('../src/js/transport.js?attachment-save-web');
  assert.deepEqual(await web.saveAttachment('Notes', 'Pasted image.png', bytes, 'C:/Vault'), saved);
  status = 413;
  await assert.rejects(() => web.saveAttachment('Notes', 'Pasted image.png', bytes, 'C:/Vault'),
    { status: 413, code: 'attachment_too_large' });

  stub('window', { __TAURI_INTERNALS__: {
    invoke: async (command, args, options) => {
      assert.equal(command, 'save_attachment_cmd');
      assert.equal(args, bytes);
      assert.deepEqual(options.headers, {
        'x-lgo-folder': 'Notes%2F%C3%A9t%C3%A9',
        'x-lgo-name': 'Pasted%20image.png',
        'x-lgo-expected-root': 'C%3A%2FVault',
      });
      return saved;
    },
  } });
  const desktop = await import('../src/js/transport.js?attachment-save-tauri');
  assert.deepEqual(await desktop.saveAttachment('Notes/été', 'Pasted image.png', bytes, 'C:/Vault'), saved);
});
