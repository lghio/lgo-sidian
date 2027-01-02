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

export function createIndexStatusView({ panel, t, getLang, getIndexStatus, getOcrStatus, reindexCurrentVault }) {
  const status = panel.querySelector('#indexStatus');
  const results = panel.querySelector('#indexCounts');
  const engine = panel.querySelector('#indexOcrStatus');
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
  let ocr;
  let ocrLoading = false;
  let rebuild;
  const canLoad = () => context.visible && !context.suspended && Boolean(context.rootPath);
  const ownRebuild = () => rebuild && sameVault(rebuild, context) ? rebuild : null;
  const currentRequest = () => {
    const snapshot = context;
    const ticket = ++generation;
    return () => ticket === generation && sameVault(snapshot, context) && canLoad();
  };

  function render() {
    panel.dataset.state = state;
    const message = statusKeys[state] ? t(statusKeys[state]) : '';
    if (status.textContent !== message) status.textContent = message;
    results.hidden = !data;
    results.setAttribute('aria-busy', String(state === 'loading'));
    const format = new Intl.NumberFormat(getLang());
    for (const { group, key, labelKey, label, value } of fields) {
      label.textContent = t(labelKey);
      value.textContent = data ? format.format(countOf(data, group, key)) : '';
    }
    engine.hidden = !canLoad() || state === 'reindexing' || state === 'reindex-error';
    const engineText = engine.hidden ? '' : ocrLoading ? t('ocrStatusLoading') : describeOcrStatus(ocr, t);
    if (engine.textContent !== engineText) engine.textContent = engineText;
    refreshButton.textContent = t(state === 'error' ? 'indexRetry' : 'indexRefresh');
    const disabled = String(!canLoad() || state === 'reindexing');
    refreshButton.setAttribute('aria-disabled', disabled);
    reindexButton.setAttribute('aria-disabled', disabled);
  }

  function reset(next) {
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
    const succeeded = await task.done;
    if (rebuild === task) rebuild = undefined;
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
    if (canLoad()) void refresh();
    else reset(!visible ? 'idle' : !rootPath ? 'no-vault' : 'loading');
  }

  refreshButton.addEventListener('click', () => { if (state !== 'reindexing') void refresh(); });
  reindexButton.addEventListener('click', () => void reindex());
  render();
  return { setContext, refreshLocale: render };
}
