const STALE = Symbol('stale');
const RENDER_FAILED = Symbol('render');
const fail = (reason) => ({ ok: false, reason });

/** Copie un instantané Markdown via un rendu HTML sûr et une garde de contexte synchrone. */
export async function copyMarkdownAsHtml({
  markdown, render, isCurrent = () => true, browser = globalThis,
} = {}) {
  if (typeof markdown !== 'string' || !markdown.trim()) return fail('empty');

  let clipboard, write, ClipboardItem, Blob;
  try {
    if (browser?.isSecureContext !== true) return fail('unavailable');
    clipboard = browser.navigator?.clipboard;
    write = clipboard?.write;
    ({ ClipboardItem, Blob } = browser);
  } catch {
    return fail('unavailable');
  }
  if (typeof write !== 'function' || typeof ClipboardItem !== 'function' || typeof Blob !== 'function') {
    return fail('unavailable');
  }

  const current = () => {
    try { return isCurrent() === true; }
    catch { return false; }
  };
  if (!current()) return fail('stale');
  if (typeof render !== 'function') return fail('render');

  let startRender, skipRender;
  const media = new Promise((resolve, reject) => {
    startRender = resolve;
    skipRender = reject;
  }).then(async () => {
    if (!current()) throw STALE;
    let html;
    try { html = await render(markdown); }
    catch { html = null; }
    if (!current()) throw STALE;
    if (typeof html !== 'string') throw RENDER_FAILED;
    return {
      html: new Blob([html], { type: 'text/html' }),
      plain: new Blob([markdown], { type: 'text/plain' }),
    };
  });
  const formats = {
    'text/html': media.then(({ html }) => html),
    'text/plain': media.then(({ plain }) => plain),
  };
  // L'API peut refuser l'écriture sans observer les promesses du ClipboardItem.
  for (const data of Object.values(formats)) data.catch(() => {});

  try {
    const written = write.call(clipboard, [new ClipboardItem(formats)]);
    if (typeof written?.then !== 'function') throw new TypeError('Clipboard write must return a promise');
    const confirmation = Promise.resolve(written);
    // Garder le geste utilisateur et laisser passer un refus immédiat avant le rendu.
    confirmation.catch(skipRender);
    queueMicrotask(startRender);
    await Promise.all([media, confirmation]);
    return { ok: true };
  } catch (error) {
    skipRender(error);
    if (error === STALE) return fail('stale');
    if (error === RENDER_FAILED) return fail('render');
    if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return fail('denied');
    return fail('unavailable');
  }
}
