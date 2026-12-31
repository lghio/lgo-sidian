import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { livePreviewBlockField, liveEmbedContext } from '../src/js/livePreview.js';
import { translateEmbedErrors } from '../src/js/embeds.js';
import {
  createVaultImageHydrator, isBlockImageEmbed, parseImageEmbed, parseImageSize, releaseVaultImages,
} from '../src/js/vaultImages.js';

test('Obsidian image size syntax: width or WxH, bounded integers only', () => {
  assert.deepEqual(parseImageSize('300'), { width: 300 });
  assert.deepEqual(parseImageSize(' 300x200 '), { width: 300, height: 200 });
  assert.deepEqual(parseImageSize('640X480'), { width: 640, height: 480 });
  for (const invalid of ['', '0', 'abc', '+5', '300x', 'x200', '12px', '99999', '300x200x1', '1.5', null]) {
    assert.equal(parseImageSize(invalid), null, String(invalid));
  }
});

test('block image embeds: wiki and relative Markdown images, alt and size', () => {
  assert.deepEqual(parseImageEmbed('![[Pasted image 1.png]]'), { target: 'Pasted image 1.png', alt: 'Pasted image 1.png' });
  assert.deepEqual(parseImageEmbed('![[Folder/img.JPG|300]]'), { target: 'Folder/img.JPG', alt: 'img.JPG', width: 300 });
  assert.deepEqual(parseImageEmbed('  ![[img.webp|Logo|120x80]]  '), { target: 'img.webp', alt: 'Logo', width: 120, height: 80 });
  assert.deepEqual(parseImageEmbed('![[img.gif|Une légende]]'), { target: 'img.gif', alt: 'Une légende' });
  assert.deepEqual(parseImageEmbed('![Chat|50](media/chat.png)'), { target: 'media/chat.png', alt: 'Chat', width: 50 });
  for (const line of [
    '![[Note]]', '![[Diagram.drawio]]', '    ![[img.png]]', 'Texte ![[img.png]]', '![[img.png]] suite',
    '![x](https://example.com/a.png)', '![x](/abs.png)', '![x](data:image/png;base64,AA)', '![x](doc.pdf)',
  ]) {
    assert.equal(isBlockImageEmbed(line), false, line);
  }
});

test('Live Preview replaces image lines by an embed widget outside the cursor line only', () => {
  const doc = ['Début', '![[pixel.png|40]]', '', '![alt](media/a.png)', '', 'Inline ![[b.png]] here', '',
    '```', '![[c.png]]', '```', ''].join('\n');
  const context = { render: async () => '', isCurrent: () => true, hydrateImages: () => {} };
  const blocks = (state) => {
    const found = [];
    state.field(livePreviewBlockField).between(0, doc.length, (from, to, deco) => {
      if (deco.widget?.constructor.name === 'EmbedWidget') found.push(doc.slice(from, to));
    });
    return found;
  };
  const create = (anchor, ctx = context) => EditorState.create({
    doc, selection: { anchor }, extensions: [markdown(), liveEmbedContext.of(ctx), livePreviewBlockField],
  });
  // The cursor on « Début » keeps the image rendered: an image line is its own block.
  assert.deepEqual(blocks(create(0)), ['![[pixel.png|40]]', '![alt](media/a.png)']);
  assert.deepEqual(blocks(create(doc.indexOf('![[pixel'))), ['![alt](media/a.png)']);
  // Without an image hydrator (no vault context) the source stays visible.
  assert.deepEqual(blocks(create(0, { render: async () => '', isCurrent: () => true })), []);
});

test('missing-file placeholders are localized with their target', () => {
  const nodes = [{ dataset: { embedError: 'missing-file', embedTarget: 'Notes/absent.png' } }];
  translateEmbedErrors({ querySelectorAll: () => nodes }, (key) => `<${key}>`);
  assert.equal(nodes[0].textContent, '<embedFileMissing> Notes/absent.png');
});

function fakeImage(path) {
  const classes = new Set();
  return {
    dataset: { vaultAsset: path },
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    classes,
    addEventListener() {},
    src: '',
  };
}

test('hydrator loads bytes into blob URLs, marks failures and revokes on release', async () => {
  const ok = fakeImage('Notes/pixel.png');
  const bad = fakeImage('Notes/absent.png');
  const root = { querySelectorAll: () => [ok, bad], ownerDocument: { defaultView: {} } };
  const reads = [];
  const hydrator = createVaultImageHydrator({
    read: async (path) => {
      reads.push(path);
      if (path.includes('absent')) throw new Error('not_found');
      return { type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer };
    },
  });
  hydrator.hydrate(root);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(reads, ['Notes/pixel.png', 'Notes/absent.png']);
  assert.match(ok.src, /^blob:/);
  assert.equal(ok.classes.has('is-loading'), false);
  assert.equal(bad.src, '');
  assert.equal(bad.classes.has('is-broken'), true);
  const blob = resolveObjectURL(ok.src);
  assert.equal(blob?.type, 'image/png');
  releaseVaultImages(root);
  assert.equal(resolveObjectURL(ok.src), undefined);

  // A stale render (rehydrated or no longer current) never receives the bytes.
  const late = fakeImage('Notes/late.png');
  let finish;
  const slow = createVaultImageHydrator({ read: () => new Promise((resolve) => { finish = resolve; }) });
  const other = { querySelectorAll: () => [late], ownerDocument: { defaultView: {} } };
  slow.hydrate(other);
  slow.release(other);
  finish({ type: 'image/png', bytes: new ArrayBuffer(1) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(late.src, '');
});
