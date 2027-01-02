// Vue « Tags » de la barre latérale : arborescence de tags configurable
// (.lgo-sidian/tag-tree.json). DOM construit par createElement/textContent.
// La vue ne recharge jamais la note ouverte : elle relit seulement l'arbre résolu.
import { getLanguage, t } from './i18n.js';
import { parseStoredStringArray } from './utils.js';
import {
  addNode, canIndent, collectIds, errorCode, errorKey, filterTagTree, formatTagQuery, indentNode,
  locate, MAX_LABEL_CHARS, moveNode, newNodeId, normalizeLabel, normalizeTagQuery, outdentNode,
  removeNode, renameNode, toConfig,
} from './tagTree.js';

const OPEN_KEY = 'tagTreeOpen';
const ADD_FOCUS = 'tag-tree:add';
const TAG_OPTIONS_ID = 'tagTreeTagOptions';
const SUGGESTIONS_STATUS_ID = 'tagTreeSuggestionsStatus';
const VIEW_MESSAGES = {
  tagTreeNodeActions: ['Actions du nœud', 'Node actions'],
  tagTreeRemoveFromView: ['Retirer de la vue', 'Remove from view'],
  tagTreeSuggestionsUnavailable: [
    'Suggestions de tags indisponibles. Vous pouvez saisir un tag manuellement.',
    'Tag suggestions are unavailable. You can enter a tag manually.',
  ],
};
const viewText = (key) => VIEW_MESSAGES[key][getLanguage() === 'en' ? 1 : 0];

/**
 * @param {object} deps
 * @param {(root: string) => Promise<object>} deps.getTagTree
 * @param {(tree: object, root: string) => Promise<object>} deps.saveTagTree
 * @param {(root: string) => Promise<Array>} deps.listTags
 * @param {() => string} deps.getRoot
 * @param {() => boolean} deps.isLocked
 * @param {(note: {relativePath: string, name: string}) => HTMLLIElement} deps.renderNote
 * @param {() => void} deps.requestRender  Re-rendu de la liste latérale.
 * @param {(message: string) => void} deps.onError
 */
export function createTagTreeView(deps) {
  let rootPath = deps.getRoot();
  let resolved = null;
  let tags = [];
  let suggestionsUnavailable = false;
  let updateSuggestions = null;
  let loadError = '';
  let stale = true;
  let saving = false;
  let token = 0;
  let suggestionsToken = 0;
  let draft = '';
  let renaming = null;
  let renameDraft = '';
  let actionsFor = null;
  let pendingFocus = null;
  let currentFilter = '';
  const filterClosed = new Set();
  const open = new Set(parseStoredStringArray(localStorage.getItem(OPEN_KEY)));

  const persistOpen = () => {
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...open])); }
    catch { /* L'état de pliage reste en mémoire si le stockage est indisponible. */ }
  };

  function reset() {
    rootPath = deps.getRoot();
    token += 1;
    suggestionsToken += 1;
    resolved = null;
    tags = [];
    suggestionsUnavailable = false;
    updateSuggestions = null;
    loadError = '';
    stale = true;
    saving = false;
    draft = '';
    renaming = null;
    renameDraft = '';
    actionsFor = null;
    pendingFocus = null;
    currentFilter = '';
    filterClosed.clear();
  }

  async function loadTree(root, mine) {
    let result;
    let error = '';
    try {
      result = await Promise.resolve().then(() => deps.getTagTree(root));
    } catch (reason) {
      error = errorKey(reason);
    }
    if (mine !== token || root !== deps.getRoot()) return;
    resolved = result ?? null;
    loadError = error;
    deps.requestRender();
  }

  async function loadSuggestions(root, mine) {
    let result;
    let unavailable = false;
    try {
      result = await Promise.resolve().then(() => deps.listTags(root));
    } catch {
      unavailable = true;
    }
    if (mine !== suggestionsToken || root !== deps.getRoot()) return;
    tags = result ?? [];
    suggestionsUnavailable = unavailable;
    // Ne reconstruit ni l'arbre ni le champ en cours de saisie.
    updateSuggestions?.();
  }

  async function reload() {
    if (rootPath !== deps.getRoot()) reset();
    if (!rootPath) return;
    // Pendant un enregistrement, la relecture attend sa fin.
    if (saving) {
      stale = true;
      return;
    }
    stale = false;
    const tree = loadTree(rootPath, ++token);
    void loadSuggestions(rootPath, ++suggestionsToken);
    return tree;
  }

  /** Marque la vue périmée ; la recharge immédiatement si elle est affichée. */
  function invalidate(visible) {
    stale = true;
    suggestionsToken += 1;
    if (!saving) token += 1;
    if (visible) void reload();
  }

  function canEdit() {
    return resolved && rootPath === deps.getRoot() && !saving && !deps.isLocked();
  }

  async function apply(nextNodes, focusKeys, onSaved) {
    if (!canEdit()) return;
    const root = rootPath;
    const mine = ++token;
    saving = true;
    deps.requestRender();
    const focusDuringSave = document.activeElement?.dataset?.focusKey;
    try {
      const result = await deps.saveTagTree(toConfig(nextNodes), root);
      if (mine !== token || root !== deps.getRoot()) return;
      resolved = result;
      loadError = '';
      onSaved?.();
      if (focusDuringSave && document.activeElement?.dataset?.focusKey === focusDuringSave) {
        pendingFocus = focusKeys;
      }
    } catch (error) {
      if (mine !== token || root !== deps.getRoot()) return;
      if (errorCode(error) === 'tag_tree_corrupt') {
        resolved = null;
        loadError = errorKey(error);
      } else {
        deps.onError(t(errorKey(error)));
      }
    } finally {
      if (mine === token && root === deps.getRoot()) {
        saving = false;
        if (stale) void reload();
        deps.requestRender();
      }
    }
  }

  const configNodes = () => toConfig(resolved?.nodes).nodes;

  function edit(operation, focusKey) {
    if (!canEdit()) return;
    const current = configNodes();
    const next = operation(current);
    if (next !== current) void apply(next, [focusKey]);
  }

  function submitAdd() {
    if (!canEdit()) return;
    const submitted = draft;
    const tag = normalizeTagQuery(submitted);
    if (!tag) {
      deps.onError(t('tagTreeInvalidTag'));
      return;
    }
    const current = configNodes();
    const id = newNodeId(collectIds(current));
    const text = submitted.trim();
    const name = /[,\s]/u.test(text) ? formatTagQuery(tag) : text.replace(/^#/, '');
    const chars = [...name];
    const label = normalizeLabel(chars.length > MAX_LABEL_CHARS
      ? `${chars.slice(0, MAX_LABEL_CHARS - 1).join('')}…`
      : name);
    if (!label) {
      deps.onError(t('tagTreeInvalidLabel'));
      return;
    }
    const next = addNode(current, { id, label, tag });
    if (next === current) {
      deps.onError(t('tagTreeLimit'));
      return;
    }
    void apply(next, [ADD_FOCUS], () => {
      if (draft === submitted) draft = '';
      open.add(id);
      persistOpen();
    });
  }

  function removeFromView(id, parentId) {
    if (!canEdit()) return;
    const current = configNodes();
    const found = locate(current, id);
    if (!found) return;
    const { list, index } = found;
    const neighbours = [...list[index].children, list[index + 1], list[index - 1]];
    const focusKeys = neighbours.filter(Boolean).map((node) => `${node.id}:toggle`);
    if (parentId) focusKeys.push(`${parentId}:toggle`);
    focusKeys.push(ADD_FOCUS);
    void apply(removeNode(current, id), focusKeys, () => {
      if (open.delete(id)) persistOpen();
      filterClosed.delete(id);
      if (actionsFor === id) actionsFor = null;
    });
  }

  function actionButton(text, label, disabled, focusKey, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn tag-tree-action';
    button.setAttribute('aria-label', `${text} : ${label}`);
    button.dataset.focusKey = focusKey;
    button.textContent = text;
    button.disabled = disabled;
    button.addEventListener('click', run);
    return button;
  }

  function renderRename(node) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tag-node-rename';
    input.value = renameDraft;
    input.maxLength = 120;
    input.setAttribute('aria-label', `${t('tagTreeRename')} : ${node.label}`);
    input.dataset.focusKey = `${node.id}:rename-input`;
    input.addEventListener('input', () => { renameDraft = input.value; });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        renaming = null;
        const label = normalizeLabel(renameDraft);
        if (!label) {
          deps.onError(t('tagTreeInvalidLabel'));
          pendingFocus = [`${node.id}:toggle`];
          deps.requestRender();
          return;
        }
        const current = configNodes();
        const next = renameNode(current, node.id, label);
        if (next === current) {
          pendingFocus = [`${node.id}:toggle`];
          deps.requestRender();
        } else {
          void apply(next, [`${node.id}:toggle`]);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        renaming = null;
        pendingFocus = [`${node.id}:toggle`];
        deps.requestRender();
      }
    });
    input.addEventListener('blur', () => queueMicrotask(() => {
      // Une reconstruction peut retirer puis refocaliser le champ.
      if (renaming !== node.id || !input.isConnected || document.activeElement === input) return;
      renaming = null;
      deps.requestRender();
    }));
    return input;
  }

  function renderNode(node, parentId, filtered, editable, sortNotes) {
    const li = document.createElement('li');
    li.className = 'tag-node';
    const row = document.createElement('div');
    row.className = 'tag-node-row';
    const id = node.id;
    const name = node.label;
    const expanded = () => filtered ? !filterClosed.has(id) : open.has(id);
    let group = null;

    function renderGroup() {
      if (!expanded()) {
        group?.remove();
        group = null;
        return;
      }
      group = document.createElement('ul');
      group.className = 'tree-group';
      for (const child of node.children || []) {
        group.appendChild(renderNode(child, id, filtered, editable, sortNotes));
      }
      for (const note of sortNotes(node.notes || [])) {
        const item = deps.renderNote(note);
        item.querySelectorAll('button, a[href]').forEach((el, i) => {
          el.dataset.focusKey = `${id}:note:${i}:${note.relativePath}`;
        });
        group.appendChild(item);
      }
      if (!group.childElementCount) {
        group.appendChild(emptyItem(node.tag.includes(',') ? 'tagTreeNoNotesForAll' : 'tagTreeNoNotes'));
      }
      li.appendChild(group);
    }

    if (renaming === id) {
      row.appendChild(renderRename(node));
    } else {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'tree-folder';
      toggle.title = formatTagQuery(node.tag);
      toggle.dataset.focusKey = `${id}:toggle`;
      toggle.setAttribute('aria-expanded', String(expanded()));
      const arrow = document.createElement('span');
      arrow.className = 'tree-arrow';
      arrow.textContent = '▶';
      arrow.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = node.label;
      const count = document.createElement('span');
      count.className = 'tree-count';
      count.textContent = String(node.count ?? 0);
      toggle.append(arrow, label, count);
      toggle.addEventListener('click', () => {
        if (filtered) {
          if (expanded()) filterClosed.add(id);
          else filterClosed.delete(id);
        } else {
          if (expanded()) open.delete(id);
          else open.add(id);
          persistOpen();
        }
        toggle.setAttribute('aria-expanded', String(expanded()));
        renderGroup();
      });
      row.appendChild(toggle);
    }

    const showActions = actionsFor === id;
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'btn tag-tree-more';
    more.textContent = '⋮';
    more.title = `${viewText('tagTreeNodeActions')} : ${name}`;
    more.setAttribute('aria-label', more.title);
    more.setAttribute('aria-expanded', String(showActions));
    more.dataset.focusKey = `${id}:actions`;
    const toggleActions = () => {
      actionsFor = showActions ? null : id;
      pendingFocus = [`${id}:actions`];
      deps.requestRender();
    };
    const closeOnEscape = (event) => {
      if (!showActions || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      toggleActions();
    };
    more.addEventListener('click', toggleActions);
    more.addEventListener('keydown', closeOnEscape);
    row.appendChild(more);
    li.appendChild(row);
    if (showActions) {
      const actions = renderActions(id, name, parentId, editable);
      actions.id = `tag-tree-actions-${id}`;
      more.setAttribute('aria-controls', actions.id);
      actions.addEventListener('keydown', closeOnEscape);
      li.appendChild(actions);
    }
    renderGroup();
    return li;
  }

  function renderActions(id, name, parentId, editable) {
    const actions = document.createElement('div');
    actions.className = 'tag-tree-actions';
    // Les actions s'appuient sur les vrais frères, même lorsque le filtre les masque.
    const all = configNodes();
    const { depth, index, list } = locate(all, id);
    actions.append(
      actionButton(t('tagTreeRename'), name, !editable, `${id}:rename`, () => {
        actionsFor = null;
        renaming = id;
        renameDraft = name;
        pendingFocus = [`${id}:rename-input`];
        deps.requestRender();
      }),
      actionButton(t('tagTreeMoveUp'), name, !editable || index === 0, `${id}:up`,
        () => edit((nodes) => moveNode(nodes, id, -1), `${id}:up`)),
      actionButton(t('tagTreeMoveDown'), name, !editable || index === list.length - 1, `${id}:down`,
        () => edit((nodes) => moveNode(nodes, id, 1), `${id}:down`)),
      actionButton(t('tagTreeOutdent'), name, !editable || depth === 1, `${id}:outdent`,
        () => edit((nodes) => outdentNode(nodes, id), `${id}:outdent`)),
      actionButton(t('tagTreeIndent'), name, !editable || !canIndent(all, id), `${id}:indent`,
        () => edit((nodes) => {
          const next = indentNode(nodes, id);
          const parent = locate(nodes, id);
          if (next !== nodes && parent) {
            const parentId = parent.list[parent.index - 1].id;
            open.add(parentId);
            filterClosed.delete(parentId);
            persistOpen();
          }
          return next;
        }, `${id}:indent`)),
      actionButton(viewText('tagTreeRemoveFromView'), name, !editable, `${id}:remove`,
        () => removeFromView(id, parentId)),
    );
    return actions;
  }

  function renderAddForm(editable) {
    const li = document.createElement('li');
    li.className = 'tag-tree-add';
    const form = document.createElement('form');
    form.className = 'tag-tree-add-form';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tag-tree-add-input';
    input.value = draft;
    input.placeholder = t('tagTreeAddPlaceholder');
    input.setAttribute('aria-label', t('tagTreeAddPlaceholder'));
    input.setAttribute('list', TAG_OPTIONS_ID);
    input.setAttribute('aria-describedby', SUGGESTIONS_STATUS_ID);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.disabled = deps.isLocked();
    input.dataset.focusKey = ADD_FOCUS;
    const options = document.createElement('datalist');
    options.id = TAG_OPTIONS_ID;
    const status = document.createElement('div');
    status.id = SUGGESTIONS_STATUS_ID;
    status.className = 'tag-tree-suggestions-status';
    status.setAttribute('role', 'status');
    const suggestionPrefix = () => {
      const before = draft.match(/^.*[,\s]/u)?.[0] ?? '';
      return !before || draft[before.length] === '#' ? `${before}#` : before;
    };
    let prefix;
    function renderSuggestions() {
      prefix = suggestionPrefix();
      const entries = document.createDocumentFragment();
      for (const entry of tags) {
        const option = document.createElement('option');
        option.value = `${prefix}${entry.tag}`;
        option.label = `#${entry.tag} (${entry.count})`;
        entries.appendChild(option);
      }
      options.replaceChildren(entries);
      status.textContent = suggestionsUnavailable ? viewText('tagTreeSuggestionsUnavailable') : '';
    }
    renderSuggestions();
    input.addEventListener('input', () => {
      draft = input.value;
      if (suggestionPrefix() !== prefix) renderSuggestions();
    });
    updateSuggestions = () => { if (form.isConnected) renderSuggestions(); };
    const add = document.createElement('button');
    add.type = 'submit';
    add.className = 'btn tag-tree-add-btn';
    add.textContent = t('tagTreeAdd');
    add.disabled = !editable;
    add.dataset.focusKey = 'tag-tree:add-btn';
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      submitAdd();
    });
    form.append(input, options, add);
    li.append(form, status);
    return li;
  }

  function emptyItem(key, role) {
    const li = document.createElement('li');
    li.className = 'note-list-empty';
    if (role) li.setAttribute('role', role);
    li.textContent = t(key);
    return li;
  }

  /** Rendu synchrone dans la liste latérale (filtre appliqué). */
  function render(list, query, sortNotes = (notes) => notes) {
    if (rootPath !== deps.getRoot()) reset();
    const filter = String(query ?? '').trim().toLowerCase();
    if (filter !== currentFilter) {
      currentFilter = filter;
      filterClosed.clear();
    }
    const active = document.activeElement;
    const activeKey = list.contains(active) ? active.dataset.focusKey : null;
    const selection = activeKey && typeof active.selectionStart === 'number'
      ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
    const id = activeKey?.split(':')[0];
    const focusKeys = pendingFocus ?? (activeKey
      ? [activeKey, `${id}:actions`, `${id}:toggle`, ADD_FOCUS] : []);
    pendingFocus = null;
    updateSuggestions = null;
    list.replaceChildren();
    if (!rootPath) return;
    if (stale && !saving) void reload();
    if (loadError) {
      const li = emptyItem(loadError, 'alert');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn tag-tree-retry';
      retry.textContent = t('tagTreeRetry');
      retry.dataset.focusKey = 'tag-tree:retry';
      retry.addEventListener('click', () => void reload());
      li.append(document.createElement('br'), retry);
      list.appendChild(li);
    } else if (!resolved) {
      list.appendChild(emptyItem('tagTreeLoading'));
    } else {
      const editable = canEdit();
      list.appendChild(renderAddForm(editable));
      const all = resolved.nodes || [];
      const nodes = filterTagTree(all, filter);
      if (!all.length) list.appendChild(emptyItem('tagTreeEmpty'));
      else if (!nodes.length) list.appendChild(emptyItem('tagTreeNoMatch'));
      for (const node of nodes) list.appendChild(renderNode(node, null, Boolean(filter), editable, sortNotes));
    }
    if (!focusKeys.length) return;
    const targets = [...list.querySelectorAll('[data-focus-key]')];
    for (const key of focusKeys) {
      const element = targets.find((el) => el.dataset.focusKey === key && !el.disabled);
      if (!element) continue;
      element.focus({ preventScroll: key === activeKey });
      if (key === activeKey && selection) element.setSelectionRange(...selection);
      break;
    }
  }

  function setAllExpanded(expand) {
    if (!resolved) return;
    if (currentFilter) {
      filterClosed.clear();
      if (!expand) collectIds(filterTagTree(resolved.nodes, currentFilter), filterClosed);
    } else {
      for (const id of collectIds(resolved.nodes)) {
        if (expand) open.add(id);
        else open.delete(id);
      }
      persistOpen();
    }
    deps.requestRender();
  }

  return { render, reload, reset, invalidate, setAllExpanded };
}
