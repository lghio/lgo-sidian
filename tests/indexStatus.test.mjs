import test from 'node:test';
import assert from 'node:assert/strict';
import { createIndexStatusView } from '../src/js/indexStatus.js';
import { MESSAGES } from '../src/js/messages.js';

const ready = (n = 0, recentFiles = []) => ({
  state: 'ready',
  markdown: n,
  pdf: { indexed: n, completed: n, pending: n, failed: n, ocrUnavailable: n, ocrLimited: n },
  images: { indexed: n, completed: n, pending: n, failed: n, unavailable: n, notApplicable: n },
  recentFiles,
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

function mount() {
  const element = () => ({
    textContent: '', hidden: false, dataset: {}, children: [], attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value); },
    removeAttribute(name) { this.attributes.delete(name); delete this[name]; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(_, fn) { this.click = fn; },
  });
  const groups = Object.fromEntries(['markdown', 'pdf', 'images'].map((group) => [group, element()]));
  const results = {
    ...element(), querySelector: (selector) => groups[selector.match(/"([^"]+)"/)[1]],
  };
  const status = element(), engine = element(), refresh = element(), reindex = element();
  const recent = element(), recentFiles = element(), recentMessage = element();
  const progress = element(), progressBar = element(), progressLabel = element();
  const elements = {
    '#indexStatus': status, '#indexCounts': results, '#indexOcrStatus': engine,
    '#indexRefreshBtn': refresh, '#indexReindexBtn': reindex,
    '#indexRecent': recent, '#indexRecentFiles': recentFiles, '#indexRecentMessage': recentMessage,
    '#indexProgress': progress, '#indexProgressBar': progressBar, '#indexProgressLabel': progressLabel,
  };
  const panel = {
    ...element(), ownerDocument: { createElement: element }, querySelector: (selector) => elements[selector],
  };
  const calls = [];
  const request = (name) => (root) => new Promise((resolve, reject) => calls.push({ name, root, resolve, reject }));
  // Fake timer: callbacks are collected and only run on demand, so polling never adds surprise calls.
  const timers = new Map();
  let timerId = 0;
  const busy = [];
  let lang = 'fr';
  const view = createIndexStatusView({
    panel, t: (key) => MESSAGES[key][lang === 'en' ? 1 : 0], getLang: () => lang,
    getIndexStatus: request('status'), getOcrStatus: request('ocr'), reindexCurrentVault: request('reindex'),
    setTimer: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimer: (id) => timers.delete(id),
    onBusyChange: (value) => busy.push(value),
  });
  return {
    panel, status, results, engine, refresh, reindex, calls, recent, recentFiles, recentMessage,
    progress, progressBar, progressLabel, timers, busy,
    runTimers: () => {
      const due = [...timers.values()];
      timers.clear();
      for (const { fn } of due) fn();
    },
    set: (rootPath, vaultEpoch = 1, visible = true, suspended = false) =>
      view.setContext({ rootPath, vaultEpoch, visible, suspended }),
    language: (value) => { lang = value; view.refreshLocale(); },
    values: () => Object.fromEntries(Object.values(groups).flatMap(({ children }) => children
      .filter(({ dataset }) => dataset.indexCount).map((node) => [node.dataset.indexCount, node.textContent]))),
  };
}

test('indexing without a vault does not call anything; unavailable is distinct from a zero snapshot', async () => {
  const ui = mount();
  ui.set('fixture', 1, false);
  ui.set('');
  assert.equal(ui.panel.dataset.state, 'no-vault');
  assert.equal(ui.refresh.attributes.get('aria-disabled'), 'true');
  assert.equal(ui.reindex.attributes.get('aria-disabled'), 'true');
  assert.equal(ui.engine.hidden, true);
  ui.refresh.click();
  ui.reindex.click();
  assert.deepEqual(ui.calls, []);

  ui.set('fixture');
  assert.equal(ui.panel.dataset.state, 'loading');
  assert.deepEqual(ui.calls.map(({ name, root }) => [name, root]), [['status', 'fixture'], ['ocr', undefined]]);
  ui.calls[0].resolve({ state: 'unavailable' });
  ui.calls[1].resolve({ engine: 'none', languages: [] });
  await settle();
  assert.equal(ui.panel.dataset.state, 'unavailable');
  assert.equal(ui.results.hidden, true);
  assert.equal(ui.recent.hidden, true);
  assert.ok(Object.values(ui.values()).every((value) => value === ''));

  ui.refresh.click();
  ui.calls[2].resolve(ready());
  ui.calls[3].resolve({ engine: 'windows', languages: ['fr-FR'], maxFileMb: 25 });
  await settle();
  assert.equal(ui.panel.dataset.state, 'ready');
  assert.equal(ui.results.hidden, false);
  assert.equal(ui.recentMessage.textContent, MESSAGES.indexRecentEmpty[0]);
  assert.deepEqual(ui.values(), {
    'markdown.indexed': '0',
    'pdf.indexed': '0', 'pdf.completed': '0', 'pdf.pending': '0', 'pdf.failed': '0',
    'pdf.ocrUnavailable': '0', 'pdf.ocrLimited': '0',
    'images.indexed': '0', 'images.completed': '0', 'images.pending': '0', 'images.failed': '0',
    'images.unavailable': '0', 'images.notApplicable': '0',
  });
  ui.set('fixture');
  ui.language('en');
  assert.equal(ui.calls.length, 4, 'same visible context and language changes do not refetch');
  assert.match(ui.engine.textContent, /OCR engine: Windows \(fr-FR\)/);
});

test('status errors are localized and retryable; OCR failure does not hide usable counts', async () => {
  const ui = mount();
  ui.set('fixture');
  ui.calls[0].reject(new Error('private fixture path'));
  ui.calls[1].reject(new Error('private fixture engine path'));
  await settle();
  assert.equal(ui.panel.dataset.state, 'error');
  assert.equal(ui.status.textContent, MESSAGES.indexError[0]);
  assert.equal(ui.refresh.textContent, MESSAGES.indexRetry[0]);
  assert.equal(ui.engine.textContent, MESSAGES.ocrStatusUnavailable[0]);

  ui.refresh.click();
  ui.calls[2].resolve(ready(7));
  await settle();
  assert.equal(ui.results.hidden, false);
  assert.equal(ui.values()['pdf.ocrLimited'], '7');
  assert.equal(ui.engine.textContent, MESSAGES.ocrStatusLoading[0]);
  ui.calls[3].reject(new Error('not presented'));
  await settle();
  assert.equal(ui.panel.dataset.state, 'ready');
  assert.equal(ui.values()['images.notApplicable'], '7');
  assert.equal(ui.engine.textContent, MESSAGES.ocrStatusUnavailable[0]);

  ui.refresh.click();
  ui.calls[4].resolve({ state: 'ready', markdown: 0 });
  ui.calls[5].resolve({});
  await settle();
  assert.equal(ui.panel.dataset.state, 'error', 'invalid snapshots are not empty indexes');
  assert.equal(ui.results.hidden, true);
  assert.equal(ui.engine.textContent, MESSAGES.ocrStatusUnavailable[0]);
});

test('late aggregate and OCR results cannot cross root, epoch, visibility or a newer refresh', async () => {
  const ui = mount();
  ui.set('A', 1);
  ui.set('B', 1); // root-only change
  ui.set('B', 2); // same-root reopen
  ui.set('B', 2, false); // switch away/close
  assert.equal(ui.panel.dataset.state, 'idle');
  assert.equal(ui.calls.length, 6);
  for (const offset of [0, 2, 4]) {
    ui.calls[offset].resolve(ready(90 + offset));
    ui.calls[offset + 1].resolve({ engine: 'windows', languages: ['stale'] });
  }
  await settle();
  assert.equal(ui.panel.dataset.state, 'idle');
  assert.equal(ui.engine.textContent, '');
  assert.equal(ui.results.hidden, true);

  ui.set('B', 2);
  ui.refresh.click();
  ui.calls[8].resolve(ready(8, ['Current.md']));
  ui.calls[9].resolve({ engine: 'onnx', languages: ['fr'] });
  ui.calls[6].reject(new Error('late status failure'));
  ui.calls[7].resolve({ engine: 'windows', languages: ['stale'] });
  await settle();
  assert.equal(ui.panel.dataset.state, 'ready');
  assert.equal(ui.values()['markdown.indexed'], '8');
  assert.deepEqual(ui.recentFiles.children.map((item) => item.textContent), ['Current.md']);
  assert.match(ui.engine.textContent, /ONNX.*\(fr\)/);
});

test('recent files are plain paths in server order; legacy and malformed responses remain distinct', async () => {
  const ui = mount();
  ui.set('fixture');
  const respond = async (data) => {
    const [status, ocr] = ui.calls.slice(-2);
    status.resolve(data);
    ocr.resolve({ engine: 'none' });
    await settle();
  };
  const paths = ['Dossier/Été & automne.md', ...Array.from({ length: 9 }, (_, i) => `${9 - i}.pdf`)];
  await respond(ready(10, paths));
  assert.deepEqual(ui.recentFiles.children.map((item) => item.textContent), paths);
  assert.equal(ui.recentMessage.hidden, true);
  for (const files of [undefined, ['../private.md'], ['C:/private.md'], ['é'.repeat(2049) + '.md'],
    ['dup.md', 'dup.md'], [...paths, '11.md']]) {
    ui.refresh.click();
    assert.deepEqual(ui.recentFiles.children, []);
    await respond({ ...ready(1), recentFiles: files });
    assert.equal(ui.results.hidden, false, 'counts are still usable');
    assert.equal(ui.recentMessage.textContent, MESSAGES.indexRecentUnavailable[0]);
  }
  ui.refresh.click();
  await respond(ready(1, []));
  assert.equal(ui.recentMessage.textContent, MESSAGES.indexRecentLegacy[0]);
  ui.language('en');
  assert.equal(ui.recentMessage.textContent, MESSAGES.indexRecentLegacy[1]);
});

test('only the rebuild button writes; failures can retry and a live rebuild refreshes after completion', async () => {
  const ui = mount();
  ui.set('fixture');
  ui.reindex.click();
  ui.reindex.click();
  ui.refresh.click();
  assert.equal(ui.panel.dataset.state, 'reindexing');
  assert.deepEqual(ui.calls.map(({ name }) => name), ['status', 'ocr', 'reindex']);
  ui.calls[2].reject(new Error('raw rebuild error'));
  await settle();
  assert.equal(ui.status.textContent, MESSAGES.indexReindexError[0]);
  assert.equal(ui.reindex.attributes.get('aria-disabled'), 'false');
  ui.reindex.click();
  ui.calls[3].resolve();
  await settle();
  assert.deepEqual(ui.calls.map(({ name }) => name), ['status', 'ocr', 'reindex', 'reindex', 'status', 'ocr']);
  ui.calls[4].resolve(ready(3));
  ui.calls[5].resolve({ engine: 'none' });
  ui.calls[0].resolve(ready(100));
  ui.calls[1].reject(new Error('obsolete'));
  await settle();
  assert.equal(ui.values()['markdown.indexed'], '3');
});

test('a hidden or old-vault rebuild cannot refresh; reopening while it runs waits for fresh counts', async () => {
  const ui = mount();
  ui.set('A', 1);
  ui.reindex.click();
  ui.set('A', 1, false);
  ui.calls[2].resolve();
  await settle();
  assert.equal(ui.calls.length, 3);

  ui.set('A', 1);
  ui.reindex.click();
  ui.set('A', 1, false);
  ui.set('A', 1);
  assert.equal(ui.panel.dataset.state, 'reindexing');
  assert.equal(ui.calls.length, 6);
  ui.calls[5].resolve();
  await settle();
  assert.deepEqual(ui.calls.slice(6).map(({ name, root }) => [name, root]), [['status', 'A'], ['ocr', undefined]]);

  ui.reindex.click();
  ui.set('A', 1, true, true);
  ui.set('B', 2, true, true);
  assert.equal(ui.calls.length, 9, 'no network while switching vaults');
  ui.set('B', 2);
  ui.calls[8].resolve();
  await settle();
  assert.deepEqual(ui.calls.slice(9).map(({ name, root }) => [name, root]), [['status', 'B'], ['ocr', undefined]]);
  ui.calls[9].resolve(ready(2));
  ui.calls[10].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.values()['markdown.indexed'], '2');
});

const extracting = (pdfPending, imagePending) => {
  const base = ready(0);
  return {
    ...base,
    pdf: { ...base.pdf, indexed: 4, pending: pdfPending },
    images: { ...base.images, indexed: 6, notApplicable: 1, unavailable: 1, pending: imagePending },
  };
};
const progressText = (done, total, lang = 0) =>
  MESSAGES.indexExtractionProgress[lang].replace('{done}', done).replace('{total}', total);

test('a rebuild shows an indeterminate progress bar, a busy button and hides it once counts are back', async () => {
  const ui = mount();
  ui.set('fixture');
  ui.calls[0].resolve(ready(0));
  ui.calls[1].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.progress.hidden, true);
  assert.equal(ui.reindex.textContent, MESSAGES.reindex[0]);

  ui.reindex.click();
  assert.equal(ui.panel.dataset.state, 'reindexing');
  assert.equal(ui.progress.hidden, false);
  assert.equal('value' in ui.progressBar, false, 'indeterminate while the rebuild runs');
  assert.equal(ui.progressLabel.textContent, MESSAGES.indexRebuildingHint[0]);
  assert.equal(ui.reindex.textContent, MESSAGES.indexRebuilding[0]);
  assert.equal(ui.panel.attributes.get('aria-busy'), 'true');
  assert.deepEqual(ui.busy, [true]);
  ui.language('en');
  assert.equal(ui.reindex.textContent, 'Rebuilding…');
  assert.equal(ui.progressLabel.textContent, MESSAGES.indexRebuildingHint[1]);
  ui.language('fr');

  ui.calls[2].resolve();
  await settle();
  assert.deepEqual(ui.busy, [true, false]);
  ui.calls[3].resolve(ready(0));
  ui.calls[4].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.panel.dataset.state, 'ready');
  assert.equal(ui.progress.hidden, true);
  assert.equal(ui.progressLabel.textContent, '');
  assert.equal(ui.reindex.textContent, MESSAGES.reindex[0]);
  assert.equal(ui.panel.attributes.get('aria-busy'), 'false');
  assert.equal(ui.timers.size, 0, 'nothing pending, nothing to poll');
});

test('the toolbar busy signal follows the rebuild even after leaving the tab', async () => {
  const ui = mount();
  ui.set('fixture');
  ui.reindex.click();
  ui.set('fixture', 1, false);
  assert.equal(ui.panel.dataset.state, 'idle');
  assert.deepEqual(ui.busy, [true]);
  ui.calls[2].reject(new Error('fixture'));
  await settle();
  assert.deepEqual(ui.busy, [true, false]);
});

test('pending extraction shows done/total and polls counts silently until nothing is pending', async () => {
  const ui = mount();
  ui.set('fixture');
  ui.calls[0].resolve(extracting(2, 3));
  ui.calls[1].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.panel.dataset.state, 'ready');
  assert.equal(ui.status.textContent, MESSAGES.indexReady[0]);
  assert.equal(ui.progress.hidden, false);
  assert.equal(ui.progressBar.max, 8);
  assert.equal(ui.progressBar.value, 3);
  assert.equal(ui.progressLabel.textContent, progressText(3, 8));
  assert.equal(ui.panel.attributes.get('aria-busy'), 'false', 'counts stay usable during extraction');
  assert.deepEqual([...ui.timers.values()].map(({ ms }) => ms), [2000]);

  ui.runTimers();
  assert.deepEqual(ui.calls.slice(2).map(({ name, root }) => [name, root]), [['status', 'fixture']]);
  assert.equal(ui.panel.dataset.state, 'ready', 'a poll never goes through loading');
  assert.equal(ui.results.hidden, false);
  assert.equal(ui.values()['pdf.pending'], '2');
  ui.calls[2].resolve(extracting(0, 1));
  await settle();
  assert.equal(ui.values()['pdf.pending'], '0');
  assert.equal(ui.progressBar.value, 7);
  assert.equal(ui.progressLabel.textContent, progressText(7, 8));
  assert.equal(ui.timers.size, 1);
  ui.language('en');
  assert.equal(ui.progressLabel.textContent, progressText(7, 8, 1));

  ui.runTimers();
  ui.calls[3].resolve(extracting(0, 0));
  await settle();
  assert.equal(ui.progress.hidden, true);
  assert.equal(ui.timers.size, 0);
  assert.deepEqual(ui.calls.map(({ name }) => name), ['status', 'ocr', 'status', 'status']);

  // A failed poll keeps the last counts and stops polling.
  ui.refresh.click();
  ui.calls[4].resolve(extracting(1, 0));
  ui.calls[5].resolve({ engine: 'none' });
  await settle();
  ui.runTimers();
  ui.calls[6].reject(new Error('fixture'));
  await settle();
  assert.equal(ui.panel.dataset.state, 'ready');
  assert.equal(ui.values()['pdf.pending'], '1');
  assert.equal(ui.timers.size, 0);
});

test('polling stops when hidden and ignores late results after a vault change or manual refresh', async () => {
  const ui = mount();
  ui.set('A', 1);
  ui.calls[0].resolve(extracting(2, 3));
  ui.calls[1].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.timers.size, 1);
  ui.set('A', 1, false);
  assert.equal(ui.timers.size, 0, 'hiding the panel cancels the poll');
  ui.set('A', 1, true, true);
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.calls.length, 2);

  ui.set('A', 1);
  ui.calls[2].resolve(extracting(2, 3));
  ui.calls[3].resolve({ engine: 'none' });
  await settle();
  ui.runTimers();
  assert.equal(ui.calls[4].name, 'status');
  ui.set('B', 2);
  assert.equal(ui.timers.size, 0);
  ui.calls[4].resolve(extracting(0, 0));
  await settle();
  assert.equal(ui.panel.dataset.state, 'loading', 'a late poll for A is ignored');
  ui.calls[5].resolve(extracting(1, 1));
  ui.calls[6].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.values()['pdf.pending'], '1');
  assert.equal(ui.timers.size, 1);

  ui.runTimers();
  ui.refresh.click();
  assert.equal(ui.timers.size, 0);
  ui.calls[7].resolve(extracting(0, 0));
  ui.calls[8].resolve(extracting(1, 2));
  ui.calls[9].resolve({ engine: 'none' });
  await settle();
  assert.equal(ui.values()['images.pending'], '2', 'the manual refresh wins over the in-flight poll');
  assert.equal(ui.timers.size, 1);

  ui.reindex.click();
  assert.equal(ui.timers.size, 0, 'a rebuild stops polling');
  assert.equal(ui.progressLabel.textContent, MESSAGES.indexRebuildingHint[0]);
});
