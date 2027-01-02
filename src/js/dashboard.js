import {
  DASHBOARD_CATEGORIES, DASHBOARD_PAGE_SIZE, canOpenDashboardFile, dashboardPage, dashboardShortcuts,
  filterDashboard, invalidDashboardDateRange, prepareDashboardCatalog, sortDashboard,
} from './dashboardCatalog.js';
import { DASHBOARD_MESSAGES } from './dashboardMessages.js';
import { canThumbnail, createThumbnailLoader, thumbnailKey } from './thumbnails.js';

const QUICK_LIMIT = 5;
const MAX_AGE = 30_000;
const INVALIDATION_DELAY = 250;
/** Miniatures d'images de la vue d'ensemble : par paquets (« Afficher plus »). */
export const DASHBOARD_IMAGE_STEP = 12;
const IMAGE_ICON = '\u25A3';
const DEFAULTS = {
  query: '', category: '', source: '', sort: 'modifiedAt', direction: 'desc',
  includeTags: '', excludeTags: '', dateField: 'modifiedAt', dateFrom: '', dateTo: '',
  propertyName: '', propertyValue: '',
};
const ADVANCED_FILTERS = ['includeTags', 'excludeTags', 'dateFrom', 'dateTo', 'propertyName', 'propertyValue'];
let nextPanelId = 0;

export function isDashboardAccessRefusal(error) {
  return error?.status === 401 || error?.status === 403 || error?.code === 'VAULT_CHANGED' ||
    /^VAULT_CHANGED(?:$|:)/.test(error?.message ?? String(error));
}

/**
 * Mount in an empty <section id="dashboard-panel" hidden></section>; import
 * css/dashboard.css in the parent. Inject transport.listDashboard(expectedRoot).
 *
 * setContext receives a full snapshot: { visible, rootPath, vaultEpoch, bookmarks, recentOpened }.
 * The last two are arrays of vault-relative paths, in display order (latest
 * first for recentOpened). The parent owns visibility policy, history, file
 * opening/errors and calls invalidate() after catalog-changing events.
 * onOpen receives the original catalog file and a boolean newTab.
 * readImage(relativePath, expectedRoot) → Promise<Blob|null> (optional): image thumbnails,
 * read lazily (IntersectionObserver) through the usual attachment transport.
 */
export function createDashboard({
  panel, listDashboard, onOpen, getLang = () => 'fr', canOpenDiagrams = () => false, readImage = null,
  now = Date.now,
}) {
  const doc = panel.ownerDocument;
  const id = `lgo-dashboard-${++nextPanelId}`;
  const labels = [];
  let language;
  let number;
  let percent;
  let dateTime;
  let collator;
  let visible = false;
  let session = { rootPath: '', vaultEpoch: 0 };
  let catalog;
  let loadedAt;
  let pending;
  let timer;
  let dirty = true;
  let failure = '';
  let needsRender = true;
  let bookmarkPaths = [];
  let openedPaths = [];
  let shortcuts = {};
  let view = 'overview';
  let page = 1;
  let sorted = [];
  let imageLimit = DASHBOARD_IMAGE_STEP;
  // Lecture paresseuse et séquentielle, bornée en mémoire ; jamais au chargement.
  const thumbs = readImage ? createThumbnailLoader({
    doc, getScope: () => session, maxEntries: 120,
    load: async (source) => {
      if (!visible || source.view !== view || !catalog) return null;
      const scope = session;
      try {
        return await readImage(source.path, scope.rootPath);
      } catch (error) {
        if (scope === session && isDashboardAccessRefusal(error)) rejectAccess();
        return null;
      }
    },
  }) : null;

  function tr(key, values = {}) {
    return DASHBOARD_MESSAGES[key][language === 'en' ? 1 : 0]
      .replace(/\{(\w+)\}/g, (_, name) => values[name]);
  }

  function el(tag, className = '', text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function label(tag, key, className = '') {
    const node = el(tag, className);
    labels.push(() => { node.textContent = tr(key); });
    return node;
  }

  function button(key, action) {
    const node = label('button', key, 'dashboard-button');
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function statusLine() {
    const node = el('p', 'dashboard-status');
    node.setAttribute('role', 'status');
    return node;
  }

  function setStatus(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  const heading = label('h2', 'title');
  heading.id = `${id}-title`;
  heading.tabIndex = -1;
  const loadStatus = statusLine();
  const retry = button('retry', () => { focus(); refresh(); });
  const refreshButton = button('refresh', refresh);
  const overview = el('div', 'dashboard-screen');
  overview.id = `${id}-overview`;
  const navigator = el('div', 'dashboard-screen');
  navigator.id = `${id}-navigator`;
  const showOverview = button('overview', () => changeView('overview'));
  showOverview.setAttribute('aria-controls', overview.id);
  const showNavigator = button('navigator', () => changeView('navigator'));
  showNavigator.setAttribute('aria-controls', navigator.id);
  const views = el('div', 'dashboard-actions');
  views.append(showOverview, showNavigator, refreshButton);
  panel.classList.add('dashboard');
  panel.setAttribute('aria-labelledby', heading.id);
  panel.hidden = true;
  panel.replaceChildren(heading, views, loadStatus, retry, overview, navigator);

  const totals = el('dl', 'dashboard-meta');
  const totalFiles = addTotal('totalFiles');
  const totalFolders = addTotal('totalFolders');
  const breakdown = el('ul', 'dashboard-chart');
  breakdown.setAttribute('role', 'list');
  labels.push(() => { breakdown.setAttribute('aria-label', tr('breakdown')); });
  const categoryBars = DASHBOARD_CATEGORIES.map((category) => {
    const item = el('li');
    const trigger = el('button', 'dashboard-button dashboard-bar');
    trigger.type = 'button';
    trigger.setAttribute('aria-controls', navigator.id);
    trigger.addEventListener('click', () => browse({ category }));
    const caption = el('span', 'dashboard-bar-caption');
    const name = label('span', category);
    const quantity = el('span');
    caption.append(name, quantity);
    const graph = el('progress');
    graph.setAttribute('aria-hidden', 'true');
    trigger.append(caption, graph);
    item.append(trigger);
    breakdown.append(item);
    return { category, quantity, graph, trigger };
  });
  overview.append(label('h3', 'stats'), totals, breakdown);

  const quickGrid = el('div', 'dashboard-quick-grid');
  const quickSections = [
    ['modified', 'noModified', {}],
    ['opened', 'noOpened', { source: 'opened' }],
    ['bookmarks', 'noBookmarks', { source: 'bookmarks' }],
  ].map(([key, emptyKey, filters]) => {
    const section = el('section', 'dashboard-quick');
    const title = label('h3', key);
    const empty = label('p', emptyKey, 'dashboard-status');
    const list = el('ul', 'dashboard-list');
    const all = button('showAll', () => browse(filters));
    labels.push(() => { all.setAttribute('aria-label', `${tr('showAll')} — ${tr(key)}`); });
    section.append(title, empty, list, all);
    quickGrid.append(section);
    return { key, empty, list, all };
  });
  overview.append(quickGrid);

  const imageSection = el('section', 'dashboard-quick dashboard-images');
  const imageCount = el('p', 'dashboard-status');
  const imageGrid = el('ul', 'dashboard-list dashboard-image-grid');
  const imageActions = el('div', 'dashboard-actions');
  const imageMore = button('showMoreImages', () => {
    imageLimit += DASHBOARD_IMAGE_STEP;
    renderImages();
  });
  const imageAll = button('showAll', () => browse({ category: 'images' }));
  labels.push(() => { imageAll.setAttribute('aria-label', `${tr('showAll')} — ${tr('images')}`); });
  imageActions.append(imageMore, imageAll);
  imageSection.append(label('h3', 'imageGallery'), imageCount, imageGrid, imageActions);
  overview.append(imageSection);

  const controls = {};
  function field(key, options, type = 'text', labelKey = key) {
    const wrapper = el('label', `dashboard-field dashboard-field-${key}`);
    const control = el(options ? 'select' : 'input');
    if (options) {
      for (const [value, optionLabel = value] of options) {
        const option = label('option', optionLabel);
        option.value = value;
        control.append(option);
      }
    } else {
      control.type = type;
    }
    control.value = DEFAULTS[key];
    control.addEventListener(options ? 'change' : 'input', () => {
      if (key === 'sort') controls.direction.value = ['name', 'relativePath'].includes(control.value) ? 'asc' : 'desc';
      page = 1;
      renderResults();
    });
    controls[key] = control;
    wrapper.append(label('span', labelKey), control);
    return wrapper;
  }

  const primary = el('div', 'dashboard-fields');
  primary.append(
    field('query', null, 'search'),
    field('category', [['', 'allCategories'], ...DASHBOARD_CATEGORIES.map((key) => [key])]),
    field('source', [['', 'allFiles'], ['bookmarks'], ['opened']]),
    field('sort', [
      ['modifiedAt'], ['createdAt'], ['name', 'sortName'], ['relativePath', 'sortPath'],
      ['sizeBytes'], ['incoming'], ['outgoing'],
    ]),
    field('direction', [['desc'], ['asc']]),
  );
  const advanced = el('details', 'dashboard-advanced');
  const advancedLabel = el('summary');
  const advancedFields = el('div', 'dashboard-fields');
  advancedFields.append(
    field('includeTags'),
    field('excludeTags'),
    field('dateField', [['modifiedAt'], ['createdAt']]),
    field('dateFrom', null, 'date'),
    field('dateTo', null, 'date'),
    field('propertyName'),
    field('propertyValue'),
  );
  const tagHint = label('p', 'tagHint', 'dashboard-status');
  tagHint.id = `${id}-tags-hint`;
  controls.includeTags.setAttribute('aria-describedby', tagHint.id);
  controls.excludeTags.setAttribute('aria-describedby', tagHint.id);
  advanced.append(advancedLabel, tagHint, advancedFields);
  const reset = button('reset', () => {
    const { sort, direction } = controls;
    setFilters({ sort: sort.value, direction: direction.value });
    renderResults();
    controls.query.focus();
  });
  const resultStatus = statusLine();
  resultStatus.id = `${id}-results`;
  controls.dateFrom.setAttribute('aria-errormessage', resultStatus.id);
  controls.dateTo.setAttribute('aria-errormessage', resultStatus.id);
  const resultList = el('ul', 'dashboard-list dashboard-results');
  const pager = el('div', 'dashboard-actions dashboard-pager');
  const previous = button('previous', () => {
    if (page > 1) { page -= 1; renderPage(); }
  });
  const pageNumber = el('span');
  const next = button('next', () => {
    if (page * DASHBOARD_PAGE_SIZE < sorted.length) { page += 1; renderPage(); }
  });
  pager.append(previous, pageNumber, next);
  navigator.append(label('h3', 'navigator'), primary, advanced, reset, resultStatus, resultList, pager);

  function addTotal(key) {
    const item = el('div');
    const value = el('dd');
    item.append(label('dt', key), value);
    totals.append(item);
    return value;
  }

  function addMetric(list, key, value) {
    const item = el('div');
    const description = el('dd');
    if (typeof value === 'string') description.textContent = value;
    else if (value) description.append(value);
    item.append(el('dt', '', tr(key)), description);
    list.append(item);
  }

  function formattedDate(stamp) {
    if (!Number.isFinite(stamp)) return el('span', '', tr('unknown'));
    const time = el('time', '', dateTime.format(stamp));
    time.dateTime = new Date(stamp).toISOString();
    return time;
  }

  function openAction(file) {
    return (event) => onOpen(file, Boolean(event.ctrlKey || event.metaKey));
  }

  // Vignette (icône de repli tant que l'image n'est pas lue, ou si elle ne peut pas l'être).
  function thumbnail(file) {
    const host = el('span', 'dashboard-thumb');
    host.setAttribute('aria-hidden', 'true');
    host.append(el('span', 'dashboard-thumb-icon', IMAGE_ICON));
    if (!thumbs || !canThumbnail(file)) {
      host.setAttribute('data-state', 'fallback');
      return host;
    }
    return thumbs.attach(host, { type: 'image', key: thumbnailKey(file), path: file.relativePath, view });
  }

  function imageTile(entry) {
    const { file } = entry;
    const item = el('li', 'dashboard-image');
    const openable = canOpenDashboardFile(file, { diagrams: canOpenDiagrams() });
    const tile = el(openable ? 'button' : 'div', 'dashboard-image-tile');
    tile.title = file.relativePath;
    if (openable) {
      tile.type = 'button';
      tile.setAttribute('aria-label', `${tr('open')} ${file.name} — ${file.relativePath}`);
      tile.addEventListener('click', openAction(file));
    }
    tile.append(thumbnail(file), el('span', 'dashboard-image-name', file.name));
    item.append(tile);
    return item;
  }

  function renderImages() {
    const images = sortDashboard(catalog.entries.filter((entry) => entry.category === 'images'), 'modifiedAt', 'desc', collator);
    const shown = images.slice(0, imageLimit);
    thumbs?.detach(imageGrid);
    imageGrid.replaceChildren(...shown.map(imageTile));
    imageSection.hidden = images.length === 0;
    imageCount.textContent = tr('imageCount', { shown: number.format(shown.length), total: number.format(images.length) });
    imageMore.hidden = images.length <= shown.length;
  }

  function fileRow(entry, compact = false, showModified = false) {
    const { file, category } = entry;
    const row = el('li', 'dashboard-file');
    const head = el('div', 'dashboard-file-head');
    const openable = canOpenDashboardFile(file, { diagrams: canOpenDiagrams() });
    if (openable) {
      const open = el('button', 'dashboard-button dashboard-open', file.name);
      open.type = 'button';
      open.setAttribute('aria-label', `${tr('open')} ${file.name} — ${file.relativePath}`);
      open.addEventListener('click', openAction(file));
      head.append(open);
      // Un diagramme natif s'ouvre dans la fenêtre Diagrammes : pas d'onglet.
      if (file.kind !== 'diagram') {
        const newTab = el('button', 'dashboard-button', tr('newTab'));
        newTab.type = 'button';
        newTab.setAttribute('aria-label', `${tr('newTab')} — ${file.relativePath}`);
        newTab.addEventListener('click', () => onOpen(file, true));
        head.append(newTab);
      }
    } else {
      head.append(el('strong', '', file.name));
    }
    const path = el('p', 'dashboard-path', file.relativePath);
    const type = el('span', 'dashboard-category', tr(category));
    const line = el('div', 'dashboard-file-sub');
    line.append(type);
    if (!openable) line.append(el('span', '', tr('listOnly')));
    row.append(head, path, line);
    if (!compact && category === 'images') {
      // Le bouton « Ouvrir » reste la cible clavier ; la vignette est un raccourci souris.
      const thumb = thumbnail(file);
      if (openable) thumb.addEventListener('click', openAction(file));
      row.className += ' has-thumb';
      row.replaceChildren(thumb, ...row.children);
    }
    if (compact && !showModified) return row;

    const facts = el('dl', 'dashboard-meta');
    addMetric(facts, 'modifiedAt', formattedDate(entry.modifiedAt));
    if (!compact) {
      addMetric(facts, 'createdAt', formattedDate(entry.createdAt));
      addMetric(facts, 'sizeBytes', `${number.format(file.sizeBytes)} ${tr('bytes')}`);
      if (file.kind === 'note') {
        addMetric(facts, 'incoming', number.format(file.incoming));
        addMetric(facts, 'outgoing', number.format(file.outgoing));
      }
    }
    row.append(facts);
    if (compact) return row;

    const hasProperties = Object.keys(file.properties).length > 0;
    if (file.tags.length || hasProperties) {
      const details = el('details', 'dashboard-properties');
      details.append(el('summary', '', tr('details')));
      // Only build the metadata text when expanded; never insert catalog HTML.
      details.addEventListener('toggle', () => {
        if (!details.open || details.childElementCount > 1) return;
        const metadata = el('dl');
        if (file.tags.length) addMetric(metadata, 'tags', file.tags.map((tag) => `#${tag}`).join(', '));
        if (hasProperties) addMetric(metadata, 'properties', el('pre', '', JSON.stringify(file.properties, null, 2)));
        details.append(metadata);
      });
      row.append(details);
    }
    return row;
  }

  function renderOverview() {
    const total = catalog.entries.length;
    totalFiles.textContent = number.format(total);
    totalFolders.textContent = number.format(catalog.folderCount);
    for (const { category, quantity, graph, trigger } of categoryBars) {
      const count = catalog.counts[category];
      const distribution = `${number.format(count)} (${percent.format(total ? count / total : 0)})`;
      quantity.textContent = distribution;
      trigger.setAttribute('aria-label', `${tr(category)} — ${distribution}`);
      graph.max = total || 1;
      graph.value = count;
    }
    for (const { key, list, empty, all } of quickSections) {
      const entries = key === 'modified'
        ? sortDashboard(catalog.entries, 'modifiedAt', 'desc', collator)
        : [...shortcuts[key]];
      list.replaceChildren(...entries.slice(0, QUICK_LIMIT).map((entry) => fileRow(entry, true, key === 'modified')));
      list.hidden = entries.length === 0;
      empty.hidden = entries.length > 0;
      all.hidden = entries.length <= QUICK_LIMIT;
    }
    renderImages();
  }

  function renderPage() {
    const current = dashboardPage(sorted, page);
    page = current.page;
    thumbs?.detach(resultList);
    resultList.replaceChildren(...current.entries.map((entry) => fileRow(entry)));
    const invalid = invalidDashboardDateRange({ dateFrom: controls.dateFrom.value, dateTo: controls.dateTo.value });
    controls.dateFrom.setAttribute('aria-invalid', String(invalid));
    controls.dateTo.setAttribute('aria-invalid', String(invalid));
    setStatus(resultStatus, invalid ? tr('invalidDates') : sorted.length === 0 ? tr('noResults') : tr('range', {
      first: number.format(current.start + 1),
      last: number.format(current.start + current.entries.length),
      total: number.format(sorted.length),
    }));
    pager.hidden = current.pageCount <= 1;
    previous.setAttribute('aria-disabled', String(page <= 1));
    next.setAttribute('aria-disabled', String(page >= current.pageCount));
    pageNumber.textContent = tr('page', { page: number.format(page), pages: number.format(current.pageCount) });
  }

  function renderResults() {
    if (!catalog) return;
    const values = Object.fromEntries(Object.entries(controls).map(([key, node]) => [key, node.value]));
    advancedLabel.textContent = tr(ADVANCED_FILTERS.some((key) => values[key]) ? 'advancedActive' : 'advanced');
    sorted = sortDashboard(filterDashboard(catalog, values, shortcuts), values.sort, values.direction, collator);
    renderPage();
  }

  function renderAvailability() {
    views.hidden = !catalog;
    retry.hidden = !failure;
    overview.hidden = !catalog || view !== 'overview';
    navigator.hidden = !catalog || view !== 'navigator';
    showOverview.setAttribute('aria-pressed', String(view === 'overview'));
    showNavigator.setAttribute('aria-pressed', String(view === 'navigator'));
    const busy = pending || timer !== undefined;
    const status = !session.rootPath ? 'noVault'
      : failure === 'accessDenied' ? failure
      : busy ? catalog ? 'updating' : 'loading'
      : failure && catalog ? 'staleError' : failure;
    setStatus(loadStatus, status ? tr(status) : '');
  }

  function renderView() {
    needsRender = false;
    renderAvailability();
    if (!catalog) return;
    if (view === 'overview') renderOverview();
    else renderResults();
  }

  function changeView(nextView) {
    if (view === nextView) return;
    pauseThumbnails();
    view = nextView;
    renderView();
    panel.scrollTop = 0;
  }

  function setFilters(overrides = {}) {
    for (const [key, node] of Object.entries(controls)) node.value = overrides[key] ?? DEFAULTS[key];
    page = 1;
  }

  function browse(filters) {
    pauseThumbnails();
    setFilters(filters);
    advanced.open = false;
    view = 'navigator';
    renderView();
    controls.query.focus();
  }

  function refreshShortcuts() {
    if (!catalog) return;
    shortcuts = {
      bookmarks: dashboardShortcuts(catalog, bookmarkPaths, true),
      opened: dashboardShortcuts(catalog, openedPaths),
    };
  }

  function updateLanguage() {
    const nextLanguage = /^en(?:-|$)/i.test(getLang()) ? 'en' : 'fr';
    if (language === nextLanguage) return false;
    language = nextLanguage;
    panel.lang = language;
    number = new Intl.NumberFormat(language);
    percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
    dateTime = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
    collator = new Intl.Collator(language, { numeric: true, sensitivity: 'base' });
    for (const translate of labels) translate();
    return true;
  }

  function pauseThumbnails() {
    thumbs?.detach(imageGrid, { preserve: true });
    thumbs?.detach(resultList, { preserve: true });
  }

  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function purgeCatalog() {
    // Detach before reset to release all DOM references to cached blob URLs.
    thumbs?.detach(imageGrid);
    thumbs?.detach(resultList);
    thumbs?.reset();
    catalog = loadedAt = undefined;
    shortcuts = {};
    sorted = [];
    imageGrid.replaceChildren();
    resultList.replaceChildren();
    for (const { list } of quickSections) list.replaceChildren();
    for (const value of [totalFiles, totalFolders, imageCount, resultStatus, pageNumber]) value.textContent = '';
    for (const { quantity, graph, trigger } of categoryBars) {
      quantity.textContent = '';
      graph.max = 1;
      graph.value = 0;
      trigger.removeAttribute('aria-label');
    }
    needsRender = true;
  }

  function rejectAccess() {
    if (!session.rootPath) return;
    const first = failure !== 'accessDenied';
    cancelTimer();
    dirty = true; // Also supersedes a read that started before the refusal.
    failure = 'accessDenied';
    if (first) purgeCatalog();
    renderAvailability();
  }

  async function load(request, expectedRoot) {
    try {
      const result = await listDashboard(expectedRoot);
      if (pending !== request || dirty) return;
      catalog = prepareDashboardCatalog(result);
      loadedAt = now();
      thumbs?.prune(catalog.entries.filter((entry) => entry.category === 'images').map((entry) => thumbnailKey(entry.file)));
      refreshShortcuts();
      needsRender = true;
    } catch (error) {
      if (pending !== request) return;
      if (isDashboardAccessRefusal(error)) rejectAccess();
      else if (!dirty) failure = 'loadError';
    } finally {
      if (pending === request) {
        pending = null;
        if (visible) {
          if (needsRender && catalog) renderView();
          loadIfNeeded();
          renderAvailability();
        }
      }
    }
  }

  function loadIfNeeded() {
    if (!visible || !session.rootPath || pending || timer !== undefined || !dirty || failure === 'accessDenied') return;
    dirty = false;
    failure = '';
    const request = {};
    pending = request;
    renderAvailability();
    void load(request, session.rootPath);
  }

  function invalidate({ resync = false } = {}) {
    dirty = true;
    if (resync && failure === 'accessDenied') failure = '';
    if (!visible || !session.rootPath || failure === 'accessDenied') return;
    cancelTimer();
    timer = setTimeout(() => {
      timer = undefined;
      loadIfNeeded();
    }, INVALIDATION_DELAY);
    renderAvailability();
  }

  function refresh() {
    if (!visible || (pending && !dirty)) return;
    cancelTimer();
    failure = '';
    dirty = true;
    loadIfNeeded();
    renderAvailability();
  }

  function focus() {
    if (visible) heading.focus();
  }

  function samePaths(a, b) {
    return a.length === b.length && a.every((path, i) => path === b[i]);
  }

  function setContext({ rootPath = '', vaultEpoch = 0, visible: shown = false, bookmarks = [], recentOpened = [] } = {}) {
    const sessionChanged = session.rootPath !== rootPath || session.vaultEpoch !== vaultEpoch;
    const wasVisible = visible;
    visible = shown;
    panel.hidden = !visible;
    if (wasVisible && !visible) {
      pauseThumbnails();
      cancelTimer();
    }
    if (sessionChanged) {
      session = { rootPath, vaultEpoch };
      cancelTimer();
      purgeCatalog();
      imageLimit = DASHBOARD_IMAGE_STEP;
      pending = null;
      failure = '';
      dirty = true;
      view = 'overview';
      setFilters();
      advanced.open = false;
      panel.scrollTop = 0;
    }
    const pathsChanged = !samePaths(bookmarkPaths, bookmarks) || !samePaths(openedPaths, recentOpened);
    if (pathsChanged) {
      bookmarkPaths = [...bookmarks];
      openedPaths = [...recentOpened];
      refreshShortcuts();
    }
    const translated = updateLanguage();
    needsRender ||= pathsChanged || translated;
    if (sessionChanged) renderAvailability();
    if (!visible) return;
    if (needsRender) renderView();
    else if (!wasVisible && catalog) thumbs?.resume(view === 'overview' ? imageGrid : resultList);
    // Age is checked on activation only, not by a timer or unrelated context updates.
    if (!wasVisible && !pending && (!catalog || now() - loadedAt >= MAX_AGE || failure)) dirty = true;
    loadIfNeeded();
    renderAvailability();
  }

  updateLanguage();
  renderAvailability();
  return {
    setContext,
    invalidate,
    rejectAccess,
    focus,
    refreshLocale() {
      if (updateLanguage()) {
        if (visible) renderView();
        else needsRender = true;
      }
    },
  };
}
