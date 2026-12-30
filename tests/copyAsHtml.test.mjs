import test from 'node:test';
import assert from 'node:assert/strict';
import { copyMarkdownAsHtml } from '../src/js/copyAsHtml.js';

class FakeBlob {
  constructor(parts, { type }) {
    this.type = type;
    this.content = parts.join('');
  }
}

class FakeClipboardItem {
  constructor(formats) {
    this.formats = formats;
  }
}

function fakeBrowser(write = ([item]) => Promise.all(Object.values(item.formats))) {
  const writes = [];
  const fallbacks = [];
  const clipboard = {
    write(items) {
      assert.equal(this, clipboard);
      writes.push(items);
      return write(items);
    },
    writeText(text) {
      fallbacks.push(text);
      return Promise.resolve();
    },
  };
  return {
    browser: { isSecureContext: true, navigator: { clipboard }, ClipboardItem: FakeClipboardItem, Blob: FakeBlob },
    writes,
    fallbacks,
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const markdown = '  **Café**\r\n\n';
const html = '<p><strong>Café</strong></p>\n';
const notAllowed = () => Object.assign(new Error('Clipboard permission refused'), { name: 'NotAllowedError' });
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test('writes both promised Blob formats in the calling turn and waits for confirmation', async () => {
  const rendered = deferred();
  const consumed = deferred();
  const confirmation = deferred();
  const { browser, writes, fallbacks } = fakeBrowser(async ([item]) => {
    consumed.resolve(await Promise.all(Object.values(item.formats)));
    await confirmation.promise;
  });
  const inputs = [];
  let settled = false;
  const copied = copyMarkdownAsHtml({
    markdown, browser,
    render(input) { inputs.push(input); return rendered.promise; },
  }).then((result) => { settled = true; return result; });

  assert.equal(writes.length, 1);
  assert.equal(writes[0].length, 1);
  const [item] = writes[0];
  assert.ok(item instanceof FakeClipboardItem);
  assert.deepEqual(Object.keys(item.formats), ['text/html', 'text/plain']);
  assert.ok(Object.values(item.formats).every((data) => data instanceof Promise));

  rendered.resolve(html);
  const [rich, plain] = await consumed.promise;
  assert.ok(rich instanceof FakeBlob);
  assert.ok(plain instanceof FakeBlob);
  assert.deepEqual([rich.type, rich.content], ['text/html', html]);
  assert.deepEqual([plain.type, plain.content], ['text/plain', markdown]);
  assert.deepEqual(inputs, [markdown]);
  assert.equal(settled, false);
  confirmation.resolve();
  assert.deepEqual(await copied, { ok: true });
  assert.equal(writes.length, 1);
  assert.deepEqual(fallbacks, []);
});

test('empty input or unavailable and uncertain browser contexts do not render or write', async () => {
  const { browser, writes, fallbacks } = fakeBrowser();
  let renders = 0;
  const render = () => { renders++; return html; };
  for (const empty of [undefined, null, '', ' \n\t', 123]) {
    assert.deepEqual(await copyMarkdownAsHtml({ markdown: empty, browser, render }), { ok: false, reason: 'empty' });
  }
  for (const unavailable of [
    null,
    { ...browser, isSecureContext: false },
    { ...browser, isSecureContext: undefined },
    { ...browser, navigator: undefined },
    { ...browser, navigator: { clipboard: { writeText: browser.navigator.clipboard.writeText } } },
    { ...browser, get navigator() { throw new Error('Unavailable'); } },
    { ...browser, ClipboardItem: undefined },
    { ...browser, Blob: undefined },
  ]) {
    assert.deepEqual(await copyMarkdownAsHtml({ markdown, browser: unavailable, render }), { ok: false, reason: 'unavailable' });
  }
  assert.equal(renders, 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(fallbacks, []);
});

test('synchronous refusal leaves no render, retry or unhandled media rejection', async () => {
  let renders = 0;
  const render = () => { renders++; return html; };
  const unsupported = fakeBrowser();
  unsupported.browser.ClipboardItem = class {
    constructor() { throw new TypeError('ClipboardItem unsupported'); }
  };
  assert.deepEqual(await copyMarkdownAsHtml({ markdown, render, browser: unsupported.browser }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(unsupported.writes, []);

  const denied = fakeBrowser(() => { throw notAllowed(); });
  assert.deepEqual(await copyMarkdownAsHtml({ markdown, render, browser: denied.browser }), { ok: false, reason: 'denied' });
  assert.equal(denied.writes.length, 1);
  assert.deepEqual(denied.fallbacks, []);

  const unconfirmed = fakeBrowser(() => undefined);
  assert.deepEqual(await copyMarkdownAsHtml({ markdown, render, browser: unconfirmed.browser }), { ok: false, reason: 'unavailable' });
  await nextTurn();
  assert.equal(renders, 0);
});

test('a clipboard API that immediately reports being unavailable does not start rendering', async () => {
  const unsupported = Object.assign(new Error('Clipboard unavailable'), { name: 'NotSupportedError' });
  const { browser, writes, fallbacks } = fakeBrowser(() => Promise.reject(unsupported));
  let renders = 0;
  const render = () => { renders++; return html; };
  assert.deepEqual(await copyMarkdownAsHtml({ markdown, browser, render }), { ok: false, reason: 'unavailable' });
  assert.equal(renders, 0);
  assert.equal(writes.length, 1);
  assert.deepEqual(fallbacks, []);
});

test('permission refusal outruns a pending renderer even when neither media promise is consumed', async () => {
  const writing = deferred();
  const started = deferred();
  const rendered = deferred();
  const { browser, writes, fallbacks } = fakeBrowser(() => writing.promise);
  const copied = copyMarkdownAsHtml({
    markdown, browser,
    render() { started.resolve(); return rendered.promise; },
  });
  await started.promise;
  writing.reject(notAllowed());
  assert.deepEqual(await copied, { ok: false, reason: 'denied' });
  rendered.reject(new Error('Late render rejection'));
  await nextTurn();
  assert.equal(writes.length, 1);
  assert.deepEqual(fallbacks, []);
});

test('invalid or rejected rendering never releases plain text or retries the write', async () => {
  const missing = fakeBrowser();
  assert.deepEqual(await copyMarkdownAsHtml({ markdown, browser: missing.browser }), { ok: false, reason: 'render' });
  assert.deepEqual(missing.writes, []);

  for (const render of [
    () => ({ html }),
    () => { throw new Error('Render failed'); },
    async () => { throw new Error('Async render failed'); },
  ]) {
    const { browser, writes, fallbacks } = fakeBrowser(async ([item]) => {
      try { await Promise.all(Object.values(item.formats)); }
      catch { throw notAllowed(); }
    });
    assert.deepEqual(await copyMarkdownAsHtml({ markdown, render, browser }), { ok: false, reason: 'render' });
    assert.equal(writes.length, 1);
    const media = await Promise.allSettled(Object.values(writes[0][0].formats));
    assert.deepEqual(media.map(({ status }) => status), ['rejected', 'rejected']);
    assert.deepEqual(fallbacks, []);
  }
});

test('stale or uncertain vault context stops copying before or during rendering', async () => {
  const { browser, writes } = fakeBrowser();
  let renders = 0;
  const render = () => { renders++; return html; };
  for (const isCurrent of [() => false, () => undefined, () => { throw new Error('Context unknown'); }]) {
    assert.deepEqual(await copyMarkdownAsHtml({ markdown, render, isCurrent, browser }), { ok: false, reason: 'stale' });
  }
  assert.deepEqual(writes, []);

  let current = true;
  const isCurrent = () => current;
  const beforeRender = copyMarkdownAsHtml({ markdown, render, isCurrent, browser });
  current = false;
  assert.deepEqual(await beforeRender, { ok: false, reason: 'stale' });
  assert.equal(renders, 0);

  current = true;
  const rendered = deferred();
  const started = deferred();
  const duringRender = copyMarkdownAsHtml({
    markdown, browser, isCurrent,
    render() { started.resolve(); return rendered.promise; },
  });
  await started.promise;
  current = false;
  rendered.resolve(html);
  assert.deepEqual(await duringRender, { ok: false, reason: 'stale' });
  assert.equal(writes.length, 2);
  const media = await Promise.allSettled(Object.values(writes[1][0].formats));
  assert.deepEqual(media.map(({ status }) => status), ['rejected', 'rejected']);
});
