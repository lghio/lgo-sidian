// Vue latérale « Diagrammes » : galerie de miniatures (défaut), liste ou arborescence.
// Le DOM est construit ici ; la logique (types, filtres, tri, groupes, sources des
// miniatures) est dans sidebarModel.js. Aucun moteur Excalidraw/draw.io n'est chargé
// pour une vignette : exports voisins, images du vault ou rendu Mermaid partagé.
import {
  BLOCK_DROP_MIME, DIAGRAM_FAMILIES, buildDiagramTree, countTreeItems, diagramDragText, diagramTitle, extractMermaidBlock,
  filterCatalog, normalizeCatalog, readDiagramViewPrefs, sortCatalog, thumbnailSource,
  writeDiagramViewPrefs,
} from './sidebarModel.js';
import { createThumbnailLoader } from '../thumbnails.js';
import { brandIconSvg } from './brandIcons.js';
import { readSidebarPref, setTreeBranch, syncSidebarDirection, writeSidebarPref } from '../sidebarControls.js';

const REFRESH_DELAY = 800;
const REVERSE_KEY = 'diagramView.reverseSort';
const KIND_LABEL = Object.freeze({
  excalidraw: 'diagramKindExcalidraw', excalidrawMd: 'diagramKindExcalidrawMd',
  drawio: 'diagramKindDrawio', drawioSvg: 'diagramKindDrawioSvg', drawioPng: 'diagramKindDrawioPng',
  mermaid: 'diagramKindMermaid',
});

export function createDiagramSidebar({
  list, bar, chips, t, storage = globalThis.localStorage,
  listDiagrams, readNote, readAttachment, renderMermaid,
  getRoot, getFilter, getImageFiles, isActive, isCurrentPath,
  open, menuEntries, bindMenu, dragMime, formatDate, renameField, requestRender,
}) {
  const prefs = readDiagramViewPrefs(storage);
  let reversed = readSidebarPref(storage, REVERSE_KEY) === 'true';
  const collapsed = new Set();
  const filterClosed = new Set();
  let currentFilter = '';
  let tree = null;
  const layoutGroup = bar.querySelector('#diagramLayout');
  const sortGroup = bar.querySelector('#diagramSort');
  const direction = bar.querySelector('#diagramSortDirection');
  let renaming = null;
  let catalog = null; // null : jamais chargé pour ce vault
  let loadedRoot = '';
  let stale = true;
  let loading = null;
  let failed = false;
  let timer = 0;
  let token = 0;

  // Miniatures (module partagé thumbnails.js) : clé (chemin + dates) → URL blob,
  // révoquées quand l'entrée disparaît du catalogue ou change de date.
  const thumbnails = createThumbnailLoader({
    observerRoot: list,
    rootMargin: '120px',
    getScope: getRoot,
    load: async (source) => {
      const root = getRoot();
      if (source.type === 'image') {
        const { type, bytes } = await readAttachment(source.path, root);
        return new Blob([bytes], { type });
      }
      if (source.type === 'mermaid') {
        const note = await readNote(source.path, root);
        const code = extractMermaidBlock(note.content, source.line);
        const svg = code ? await renderMermaid(code) : null;
        return svg ? new Blob([svg], { type: 'image/svg+xml' }) : null;
      }
      return null;
    },
  });

  function familyIcon(family, className = 'diagram-icon') {
    const icon = document.createElement('span');
    icon.className = className;
    icon.dataset.family = family;
    icon.setAttribute('aria-hidden', 'true');
    const logo = brandIconSvg(family);
    if (logo) icon.append(logo);
    else icon.textContent = '◇';
    return icon;
  }

  for (const chip of chips.querySelectorAll('[data-family]')) {
    const logo = brandIconSvg(chip.dataset.family);
    if (logo && !chip.querySelector('.brand-icon')) chip.prepend(logo);
  }

  function thumbnail(entry, files) {
    const host = document.createElement('span');
    host.className = 'diagram-thumb';
    host.dataset.family = entry.family;
    host.append(familyIcon(entry.family, 'diagram-thumb-icon'));
    return thumbnails.attach(host, thumbnailSource(entry, files));
  }

  function badge(text, className, title) {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    if (title) span.title = title;
    return span;
  }

  function renderItem(entry, { gallery, files, showFolder }) {
    const li = document.createElement('li');
    li.className = gallery ? 'diagram-card' : 'diagram-line';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'note-item diagram-item';
    btn.title = entry.relativePath;
    btn.dataset.path = entry.relativePath;
    btn.setAttribute('aria-current', String(isCurrentPath(entry.relativePath)));
    if (gallery) btn.append(thumbnail(entry, files));
    else btn.append(familyIcon(entry.family));
    const text = document.createElement('span');
    text.className = 'diagram-text';
    const name = document.createElement('span');
    name.className = 'diagram-name';
    name.textContent = diagramTitle(entry);
    const sub = document.createElement('span');
    sub.className = 'note-sub diagram-sub';
    const folder = entry.relativePath.includes('/') ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/')) : '';
    sub.textContent = [t(KIND_LABEL[entry.kind]), showFolder && folder, !gallery && formatDate(entry.modifiedAt)]
      .filter(Boolean).join(' · ');
    text.append(name, sub);
    btn.append(text);
    if (entry.mermaidBlocks > 1) {
      btn.append(badge(`×${entry.mermaidBlocks}`, 'diagram-badge', t('diagramMermaidBlocks').replace('{n}', entry.mermaidBlocks)));
    }
    if (entry.referenceCount) {
      btn.append(badge(`↩ ${entry.referenceCount}`, 'diagram-badge diagram-refs',
        t('diagramReferenceCount').replace('{n}', entry.referenceCount)));
    }
    btn.draggable = true;
    btn.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData(dragMime, entry.relativePath);
      event.dataTransfer.setData(BLOCK_DROP_MIME, diagramDragText(entry));
      event.dataTransfer.setData('text/plain', diagramDragText(entry));
      event.dataTransfer.effectAllowed = 'copyLink';
    });
    btn.addEventListener('click', (event) => {
      if (event.ctrlKey && !event.metaKey && /Mac/.test(navigator.platform)) return;
      open(entry, { newTab: event.button === 0 && !event.altKey && (event.ctrlKey || event.metaKey) });
    });
    li.append(btn);
    bindMenu(li, btn, diagramTitle(entry), menuEntries(entry));
    btn.addEventListener('keydown', (event) => {
      if (event.key !== 'F2' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      startRename(entry.relativePath);
    });
    if (renaming === entry.relativePath) {
      btn.hidden = true;
      const field = renameField(entry, () => {
        renaming = null;
        render();
        list.querySelector(`.diagram-item[data-path="${CSS.escape(entry.relativePath)}"]`)?.focus({ preventScroll: true });
      });
      li.insertBefore(field, btn);
      queueMicrotask(() => { field.focus(); field.select?.(); });
    }
    return li;
  }

  function startRename(path) {
    if (!catalog?.some((entry) => entry.relativePath === path)) return;
    renaming = path;
    render();
  }

  function message(key) {
    const li = document.createElement('li');
    li.className = 'note-list-empty';
    li.textContent = t(key);
    return li;
  }

  function treeFolds() {
    return currentFilter ? filterClosed : collapsed;
  }

  function renderTree(node, options) {
    const nodes = [];
    for (const folder of node.folders) {
      const li = document.createElement('li');
      li.className = 'diagram-folder';
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'tree-folder diagram-folder-head';
      const open = !treeFolds().has(folder.path);
      head.setAttribute('aria-expanded', String(open));
      const arrow = document.createElement('span');
      arrow.className = 'tree-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '▶';
      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = folder.name;
      const count = document.createElement('span');
      count.className = 'tree-count';
      count.textContent = String(countTreeItems(folder));
      head.append(arrow, label, count);
      const group = document.createElement('ul');
      group.className = 'tree-group';
      group.hidden = !open;
      head.addEventListener('click', () => {
        const wasOpen = head.getAttribute('aria-expanded') === 'true';
        setTreeBranch(treeFolds(), folder.path, !wasOpen, true);
        head.setAttribute('aria-expanded', String(!wasOpen));
        group.hidden = wasOpen;
      });
      group.append(...renderTree(folder, options));
      li.append(head, group);
      nodes.push(li);
    }
    for (const entry of node.items) nodes.push(renderItem(entry, options));
    return nodes;
  }

  function syncBar() {
    bar.hidden = chips.hidden = !isActive();
    for (const button of layoutGroup.querySelectorAll('[data-layout]')) {
      button.setAttribute('aria-pressed', String(button.dataset.layout === prefs.layout));
    }
    for (const button of sortGroup.querySelectorAll('[data-sort]')) {
      button.setAttribute('aria-pressed', String(button.dataset.sort === prefs.sort));
    }
    syncSidebarDirection(direction, t, prefs.sort, reversed);
    for (const chip of chips.querySelectorAll('[data-family]')) {
      chip.setAttribute('aria-pressed', String(prefs.families.includes(chip.dataset.family)));
    }
  }

  function render() {
    syncBar();
    list.classList.add('diagram-view');
    list.dataset.layout = prefs.layout;
    thumbnails.detach(list);
    list.replaceChildren();
    tree = null;
    const filter = getFilter().trim().toLowerCase();
    if (filter !== currentFilter) {
      currentFilter = filter;
      filterClosed.clear();
    }
    const root = getRoot();
    if (root !== loadedRoot) {
      thumbnails.reset();
      catalog = null;
      loadedRoot = root;
      stale = true;
    }
    if (stale && !loading) void refresh();
    if (!catalog) {
      list.append(message(failed ? 'diagramListError' : 'diagramLoadingList'));
      return;
    }
    const shown = sortCatalog(filterCatalog(catalog, { query: filter, families: prefs.families }), prefs.sort, reversed);
    if (!shown.length) {
      list.append(message(catalog.length ? 'diagramNoMatch' : 'diagramEmptyView'));
      return;
    }
    const files = getImageFiles();
    const gallery = prefs.layout === 'gallery';
    if (prefs.layout === 'tree') {
      tree = buildDiagramTree(shown);
      list.append(...renderTree(tree, { gallery: false, files, showFolder: false }));
      return;
    }
    list.append(...shown.map((entry) => renderItem(entry, { gallery, files, showFolder: true })));
  }

  function setAllExpanded(expand) {
    if (!tree) return;
    const visit = (node) => {
      for (const folder of node.folders) {
        setTreeBranch(treeFolds(), folder.path, expand, true);
        visit(folder);
      }
    };
    visit(tree);
    render();
  }

  // Relit le catalogue (un seul appel au cœur), puis invalide les miniatures périmées.
  function refresh() {
    if (loading) { stale = true; return loading; }
    const root = getRoot();
    if (!root) return Promise.resolve();
    stale = false;
    const mine = ++token;
    loading = (async () => {
      try {
        const entries = normalizeCatalog(await listDiagrams(root));
        if (mine !== token || root !== getRoot()) return;
        failed = false;
        catalog = entries;
        const files = getImageFiles();
        thumbnails.prune(entries.map((entry) => thumbnailSource(entry, files).key));
      } catch {
        if (mine === token) failed = true;
      } finally {
        if (mine === token) loading = null;
      }
      if (mine === token && isActive()) {
        render();
        if (stale) schedule();
      }
    })();
    return loading;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      if (isActive()) void refresh();
    }, REFRESH_DELAY);
  }

  /** Watcher / sauvegarde : rafraîchit (debounce) si la vue est affichée, sinon au retour. */
  function invalidate() {
    stale = true;
    if (isActive()) schedule();
  }

  /** Les pièces jointes peuvent finir de charger après le catalogue. */
  function refreshThumbnails() {
    if (catalog && isActive() && prefs.layout === 'gallery') render();
  }

  /** La vue n'est plus affichée : libère l'observateur et les classes de la liste. */
  function release() {
    bar.hidden = chips.hidden = true;
    clearTimeout(timer);
    thumbnails.detach(list);
    list.classList.remove('diagram-view');
    delete list.dataset.layout;
  }

  /** Changement de vault : plus aucune miniature ni catalogue de l'ancien. */
  function reset() {
    clearTimeout(timer);
    token += 1;
    loading = null;
    catalog = null;
    failed = false;
    stale = true;
    renaming = null;
    tree = null;
    collapsed.clear();
    filterClosed.clear();
    loadedRoot = getRoot();
    thumbnails.reset();
  }

  function setPrefs(change) {
    Object.assign(prefs, change);
    writeDiagramViewPrefs(storage, prefs);
    if (isActive()) requestRender();
  }

  layoutGroup.addEventListener('click', (event) => {
    const button = event.target.closest('[data-layout]');
    if (button) setPrefs({ layout: button.dataset.layout });
  });
  sortGroup.addEventListener('click', (event) => {
    const button = event.target.closest('[data-sort]');
    if (button) setPrefs({ sort: button.dataset.sort });
  });
  direction.addEventListener('click', () => {
    reversed = !reversed;
    writeSidebarPref(storage, REVERSE_KEY, String(reversed));
    if (isActive()) render();
  });
  for (const chip of chips.querySelectorAll('[data-family]')) {
    chip.addEventListener('click', () => {
      const { family } = chip.dataset;
      const families = prefs.families.includes(family)
        ? prefs.families.filter((item) => item !== family)
        : DIAGRAM_FAMILIES.filter((item) => item === family || prefs.families.includes(item));
      setPrefs({ families });
    });
  }
  return {
    render, refresh, invalidate, refreshThumbnails, release, reset, startRename, setAllExpanded,
    isTree: () => prefs.layout === 'tree',
    entries: () => catalog ?? [],
  };
}
