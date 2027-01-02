import { describeOcrStatus } from './ocrSettings.js';

const counts = {
  markdown: { indexed: 'indexMarkdownCount' },
  pdf: {
    indexed: 'indexIndexed', completed: 'indexCompleted', pending: 'indexPending', failed: 'indexFailed',
    ocrUnavailable: 'indexOcrUnavailable', ocrLimited: 'indexOcrLimited',
  },
  images: {
    indexed: 'indexIndexed', completed: 'indexCompleted', pending: 'indexPending', failed: 'indexFailed',
    unavailable: 'indexOcrUnavailable', notApplicable: 'indexOcrNotApplicable',
  },
};
const statusKeys = {
  'no-vault': 'indexNoVault', loading: 'indexLoading', unavailable: 'indexUnavailable',
  ready: 'indexReady', error: 'indexError', reindexing: 'searchIndexing', 'reindex-error': 'indexReindexError',
};
const sameVault = (a, b) => a.rootPath === b.rootPath && a.vaultEpoch === b.vaultEpoch;
const countOf = (data, group, key) => group === 'markdown' ? data.markdown : data[group]?.[key];
const isReady = (data) => data?.state === 'ready' && Object.entries(counts).every(([group, fields]) =>
  Object.keys(fields).every((key) => {
    const value = countOf(data, group, key);
    return Number.isSafeInteger(value) && value >= 0;
  }));
const utf8 = new TextEncoder();
const safePath = (path) => typeof path === 'string' && path.length <= 4096
  && utf8.encode(path).length <= 4096 && !/[\\:\u0000-\u001f\u007f]/u.test(path)
  && path.split('/').every((part) => part && part !== '.' && part !== '..');
const validRecent = (files) => Array.isArray(files) && files.length <= 10
  && files.every(safePath) && new Set(files).size === files.length;

// Background PDF/OCR extraction keeps running after a rebuild; its counts are re-read at this pace.
export const INDEX_POLL_MS = 2000;
const pendingOf = (data) => data.pdf.pending + data.images.pending;
// Attachments that need extraction: indexed PDFs and images, minus images that OCR will never process.
const extractionProgress = (data) => {
  const pending = pendingOf(data);
  const total = Math.max(pending,
    data.pdf.indexed + data.images.indexed - data.images.notApplicable - data.images.unavailable);
  return { done: total - pending, total };
};

export function createIndexStatusView({
  panel, t, getLang, getIndexStatus, getOcrStatus, reindexCurrentVault,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id), onBusyChange = () => {},
}) {
  const status = panel.querySelector('#indexStatus');
  const progress = panel.querySelector('#indexProgress');
  const progressBar = panel.querySelector('#indexProgressBar');
  const progressLabel = panel.querySelector('#indexProgressLabel');
  const results = panel.querySelector('#indexCounts');
  const engine = panel.querySelector('#indexOcrStatus');
  const recent = panel.querySelector('#indexRecent');
  const recentFiles = panel.querySelector('#indexRecentFiles');
  const recentMessage = panel.querySelector('#indexRecentMessage');
  const refreshButton = panel.querySelector('#indexRefreshBtn');
  const reindexButton = panel.querySelector('#indexReindexBtn');
  const fields = Object.entries(counts).flatMap(([group, labels]) => {
    const list = results.querySelector(`[data-index-group="${group}"]`);
    return Object.entries(labels).map(([key, labelKey]) => {
      const label = panel.ownerDocument.createElement('dt');
      const value = panel.ownerDocument.createElement('dd');
      value.dataset.indexCount = `${group}.${key}`;
      list.append(label, value);
      return { group, key, labelKey, label, value };
    });
  });

  let context = { rootPath: '', vaultEpoch: 0, visible: false, suspended: false };
  let generation = 0;
  let state = 'idle';
  let data;
  let shownRecent;
  let ocr;
  let ocrLoading = false;
  let rebuild;
  let pollTimer = null;
  let busy = false;
  const canLoad = () => context.visible && !context.suspended && Boolean(context.rootPath);
  const ownRebuild = () => rebuild && sameVault(rebuild, context) ? rebuild : null;
  const currentRequest = () => {
    const snapshot = context;
    const ticket = ++generation;
    return () => ticket === generation && sameVault(snapshot, context) && canLoad();
  };

  function syncBusy() {
    // The toolbar indicator follows the rebuild itself, even if this tab was closed meanwhile.
    const next = Boolean(rebuild);
    if (next === busy) return;
    busy = next;
    onBusyChange(busy);
  }

  function renderProgress(format) {
    const rebuilding = state === 'reindexing';
    const extracting = state === 'ready' && data && pendingOf(data) > 0;
    progress.hidden = !rebuilding && !extracting;
    panel.setAttribute('aria-busy', String(rebuilding));
    let label = '';
    if (rebuilding) {
      progressBar.removeAttribute('value');
      label = t('indexRebuildingHint');
    } else if (extracting) {
      const { done, total } = extractionProgress(data);
      progressBar.max = total;
      progressBar.value = done;
      label = t('indexExtractionProgress')
        .replace('{done}', format.format(done)).replace('{total}', format.format(total));
    }
    if (progressLabel.textContent !== label) progressLabel.textContent = label;
  }

  function render() {
    panel.dataset.state = state;
    const message = statusKeys[state] ? t(statusKeys[state]) : '';
    if (status.textContent !== message) status.textContent = message;
    results.hidden = !data;
    results.setAttribute('aria-busy', String(state === 'loading' || state === 'reindexing'));
    const format = new Intl.NumberFormat(getLang());
    renderProgress(format);
    for (const { group, key, labelKey, label, value } of fields) {
      label.textContent = t(labelKey);
      value.textContent = data ? format.format(countOf(data, group, key)) : '';
    }
    recent.hidden = !data;
    const files = validRecent(data?.recentFiles) ? data.recentFiles : undefined;
    if (shownRecent !== files) {
      shownRecent = files;
      recentFiles.replaceChildren(...(files ?? []).map((path) => {
        const item = panel.ownerDocument.createElement('li');
        item.dir = 'auto';
        item.textContent = path;
        return item;
      }));
    }
    recentFiles.hidden = !files?.length;
    recentMessage.hidden = !data || !recentFiles.hidden;
    recentMessage.textContent = recentMessage.hidden ? '' : t(!files ? 'indexRecentUnavailable'
      : data.markdown + data.pdf.indexed + data.images.indexed > 0 ? 'indexRecentLegacy' : 'indexRecentEmpty');
    engine.hidden = !canLoad() || state === 'reindexing' || state === 'reindex-error';
    const engineText = engine.hidden ? '' : ocrLoading ? t('ocrStatusLoading') : describeOcrStatus(ocr, t);
    if (engine.textContent !== engineText) engine.textContent = engineText;
    refreshButton.textContent = t(state === 'error' ? 'indexRetry' : 'indexRefresh');
    reindexButton.textContent = t(state === 'reindexing' ? 'indexRebuilding' : 'reindex');
    const disabled = String(!canLoad() || state === 'reindexing');
    refreshButton.setAttribute('aria-disabled', disabled);
    reindexButton.setAttribute('aria-disabled', disabled);
    syncBusy();
  }

  function stopPolling() {
    if (pollTimer === null) return;
    clearTimer(pollTimer);
    pollTimer = null;
  }

  // Silent counts refresh while background extraction is pending: no 'loading' state, no OCR query.
  // Any refresh, rebuild or context change bumps `generation`, which stops the loop.
  function schedulePoll() {
    stopPolling();
    if (state !== 'ready' || !data || pendingOf(data) === 0 || !canLoad()) return;
    const ticket = generation;
    const snapshot = context;
    const isCurrent = () => ticket === generation && sameVault(snapshot, context) && canLoad();
    pollTimer = setTimer(async () => {
      pollTimer = null;
      if (!isCurrent()) return;
      let result;
      try { result = await getIndexStatus(snapshot.rootPath); } catch { /* keep the last counts */ }
      if (!isCurrent() || !isReady(result)) return;
      data = result;
      render();
      schedulePoll();
    }, INDEX_POLL_MS);
  }

  function reset(next) {
    stopPolling();
    state = next;
    data = ocr = undefined;
    ocrLoading = next === 'loading';
    render();
  }

  async function refresh() {
    if (!canLoad()) return;
    const isCurrent = currentRequest();
    const pending = ownRebuild();
    if (pending) {
      // A tab reopened during an explicit rebuild reads fresh data only after it settles.
      reset('reindexing');
      await pending.done;
      if (!isCurrent()) return;
    }
    const { rootPath } = context;
    reset('loading');
    await Promise.all([loadCounts(), loadOcr()]);

    async function loadCounts() {
      let result;
      try { result = await getIndexStatus(rootPath); } catch { /* localized below */ }
      if (!isCurrent()) return;
      data = isReady(result) ? result : undefined;
      state = data ? 'ready' : result?.state === 'unavailable' ? 'unavailable' : 'error';
      render();
      schedulePoll();
    }

    async function loadOcr() {
      let result;
      try { result = await getOcrStatus(); } catch { /* engine status is optional */ }
      if (!isCurrent()) return;
      const knownEngine = ['onnx', 'windows', 'none'].includes(result?.engine);
      ocr = knownEngine && (result.languages == null || Array.isArray(result.languages)) ? result : undefined;
      ocrLoading = false;
      render();
    }
  }

  async function reindex() {
    if (!canLoad() || ownRebuild()) return;
    const isCurrent = currentRequest();
    reset('reindexing');
    const task = rebuild = { ...context, done: runRebuild() };
    syncBusy();
    const succeeded = await task.done;
    if (rebuild === task) rebuild = undefined;
    syncBusy();
    if (!isCurrent()) return;
    if (succeeded) await refresh();
    else reset('reindex-error');
  }

  async function runRebuild() {
    try {
      await reindexCurrentVault();
      return true;
    } catch {
      return false;
    }
  }

  function setContext({ rootPath, vaultEpoch, visible, suspended = false }) {
    const next = { rootPath, vaultEpoch, visible, suspended };
    if (sameVault(context, next) && context.visible === visible && context.suspended === suspended) return;
    context = next;
    generation += 1;
    stopPolling();
    if (canLoad()) void refresh();
    else reset(!visible ? 'idle' : !rootPath ? 'no-vault' : 'loading');
  }

  refreshButton.addEventListener('click', () => { if (state !== 'reindexing') void refresh(); });
  reindexButton.addEventListener('click', () => void reindex());
  render();
  return { setContext, refreshLocale: render };
}
