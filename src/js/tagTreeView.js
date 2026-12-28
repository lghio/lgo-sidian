// Vue « Tags » de la barre latérale : arborescence de tags configurable
// (.lgo-sidian/tag-tree.json). DOM construit par createElement/textContent.
// La vue ne recharge jamais la note ouverte : elle relit seulement l'arbre résolu.
import { t } from './i18n.js';
import { parseStoredStringArray } from './utils.js';
import {
  addNode, canIndent, collectIds, errorCode, errorKey, filterTagTree, indentNode, locate,
  moveNode, newNodeId, normalizeLabel, normalizeTag, outdentNode, removeNode, renameNode, toConfig,
} from './tagTree.js';

const OPEN_KEY = 'tagTreeOpen';
const ADD_FOCUS = 'tag-tree:add';
const TAG_OPTIONS_ID = 'tagTreeTagOptions';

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
  let resolved = null;
  let tags = [];
  let loadError = '';
  let loaded = false;
  let stale = true;
  let saving = false;
  let token = 0;
  let draft = '';
  let renaming = null;
  let renameDraft = '';
  let pendingFocus = null;
  const open = new Set(parseStoredStringArray(localStorage.getItem(OPEN_KEY)));

  const persistOpen = () => {
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...open])); }
    catch { /* L'état de pliage reste en mémoire si le stockage est indisponible. */ }
  };

  function reset() {
    token += 1;
    resolved = null;
    tags = [];
    loadError = '';
    loaded = false;
    stale = true;
    saving = false;
    draft = '';
    renaming = null;
    pendingFocus = null;
  }

  async function reload() {
    const root = deps.getRoot();
    if (!root) return;
    // Pendant un enregistrement, la relecture attend sa fin (sinon elle
    // invaliderait la réponse de l'enregistrement).
    if (saving) {
      stale = true;
      return;
    }
    const mine = ++token;
    stale = false;
    const [treeResult, tagsResult] = await Promise.allSettled([deps.getTagTree(root), deps.listTags(root)]);
    if (mine !== token || root !== deps.getRoot()) return;
    if (treeResult.status === 'fulfilled') {
      resolved = treeResult.value;
      loadError = '';
    } else {
      resolved = null;
      loadError = errorKey(treeResult.reason);
    }
    if (tagsResult.status === 'fulfilled') tags = tagsResult.value;
    loaded = true;
    deps.requestRender();
  }

  /** Marque la vue périmée ; la recharge immédiatement si elle est affichée. */
  function invalidate(visible) {
    stale = true;
    if (visible) void reload();
  }

  function ensureFresh() {
    if (stale) void reload();
  }

  async function apply(nextNodes, focusKey) {
    const root = deps.getRoot();
    if (!resolved || saving || deps.isLocked() || !root) return;
    const mine = ++token;
    saving = true;
    pendingFocus = focusKey;
    deps.requestRender();
    try {
      const result = await deps.saveTagTree(toConfig(nextNodes), root);
      if (mine !== token || root !== deps.getRoot()) return;
      resolved = result;
      loadError = '';
    } catch (error) {
      if (mine !== token || root !== deps.getRoot()) return;
      if (errorCode(error) === 'tag_tree_corrupt') {
        resolved = null;
        loadError = errorKey(error);
      } else {
        deps.onError(t(errorKey(error)));
      }
    } finally {
      if (mine === token) {
        saving = false;
        if (stale) void reload();
        deps.requestRender();
      }
    }
  }

  const configNodes = () => toConfig(resolved?.nodes).nodes;

  function edit(operation, focusKey) {
    const current = configNodes();
    const next = operation(current);
    if (next !== current) void apply(next, focusKey);
  }

  function submitAdd() {
    const tag = normalizeTag(draft);
    if (!tag) {
      deps.onError(t('tagTreeInvalidTag'));
      return;
    }
    const current = configNodes();
    const id = newNodeId(collectIds(current));
    const label = normalizeLabel(draft.trim().replace(/^#/, '')) || tag;
    const next = addNode(current, { id, label, tag });
    if (next === current) {
      deps.onError(t('tagTreeLimit'));
      return;
    }
    draft = '';
    open.add(id);
    persistOpen();
    void apply(next, ADD_FOCUS);
  }

  // Après suppression : focus sur le nœud voisin, sinon le champ d'ajout.
  function focusAfterRemoval(id) {
    const found = locate(configNodes(), id);
    if (!found) return ADD_FOCUS;
    const neighbour = found.list[found.index + 1] || found.list[found.index - 1];
    return neighbour ? `${neighbour.id}:toggle` : ADD_FOCUS;
  }

  function actionButton(key, symbol, label, disabled, focusKey, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tag-node-action';
    const text = `${t(key)} : ${label}`;
    button.title = text;
    button.setAttribute('aria-label', text);
    button.dataset.focusKey = focusKey;
    button.textContent = symbol;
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
          pendingFocus = `${node.id}:toggle`;
          deps.requestRender();
          return;
        }
        const current = configNodes();
        const next = renameNode(current, node.id, label);
        if (next === current) {
          pendingFocus = `${node.id}:toggle`;
          deps.requestRender();
        } else {
          void apply(next, `${node.id}:toggle`);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        renaming = null;
        pendingFocus = `${node.id}:toggle`;
        deps.requestRender();
      }
    });
    input.addEventListener('blur', () => {
      if (renaming !== node.id || !input.isConnected) return;
      renaming = null;
      deps.requestRender();
    });
    return input;
  }

  function renderNode(node, siblings, index, forceOpen, editable, all) {
    const li = document.createElement('li');
    li.className = 'tag-node';
    const row = document.createElement('div');
    row.className = 'tag-node-row';
    const expanded = forceOpen || open.has(node.id);
    const group = document.createElement('ul');
    group.className = 'tree-group';
    group.hidden = !expanded;

    if (renaming === node.id) {
      row.appendChild(renderRename(node));
    } else {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'tree-folder';
      toggle.title = `#${node.tag}`;
      toggle.dataset.focusKey = `${node.id}:toggle`;
      toggle.setAttribute('aria-expanded', String(expanded));
      const arrow = document.createElement('span');
      arrow.className = 'tree-arrow';
      arrow.textContent = '▶';
      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = node.label;
      const count = document.createElement('span');
      count.className = 'tree-count';
      count.textContent = String(node.count ?? 0);
      toggle.append(arrow, label, count);
      toggle.addEventListener('click', () => {
        const wasOpen = open.has(node.id);
        if (wasOpen) open.delete(node.id);
        else open.add(node.id);
        persistOpen();
        toggle.setAttribute('aria-expanded', String(!wasOpen));
        group.hidden = wasOpen;
      });
      row.appendChild(toggle);
    }

    const actions = document.createElement('span');
    actions.className = 'tag-node-actions';
    const id = node.id;
    const name = node.label;
    const located = locate(all, id);
    const depth = located?.depth ?? 1;
    const position = located?.index ?? index;
    const siblingCount = located?.list.length ?? siblings.length;
    actions.append(
      actionButton('tagTreeRename', '✎', name, !editable, `${id}:rename`, () => {
        renaming = id;
        renameDraft = name;
        pendingFocus = `${id}:rename-input`;
        deps.requestRender();
      }),
      actionButton('tagTreeMoveUp', '↑', name, !editable || position === 0, `${id}:up`,
        () => edit((nodes) => moveNode(nodes, id, -1), `${id}:up`)),
      actionButton('tagTreeMoveDown', '↓', name, !editable || position === siblingCount - 1, `${id}:down`,
        () => edit((nodes) => moveNode(nodes, id, 1), `${id}:down`)),
      actionButton('tagTreeOutdent', '⇤', name, !editable || depth === 1, `${id}:outdent`,
        () => edit((nodes) => outdentNode(nodes, id), `${id}:outdent`)),
      actionButton('tagTreeIndent', '⇥', name, !editable || !canIndent(all, id), `${id}:indent`,
        () => edit((nodes) => {
          const next = indentNode(nodes, id);
          const parent = locate(nodes, id);
          if (next !== nodes && parent) {
            open.add(parent.list[parent.index - 1].id);
            persistOpen();
          }
          return next;
        }, `${id}:indent`)),
      actionButton('tagTreeDelete', '✕', name, !editable, `${id}:delete`, () => {
        const focus = focusAfterRemoval(id);
        open.delete(id);
        persistOpen();
        edit((nodes) => removeNode(nodes, id), focus);
      }),
    );
    row.appendChild(actions);

    const children = node.children || [];
    children.forEach((child, i) => {
      group.appendChild(renderNode(child, children, i, forceOpen, editable, all));
    });
    for (const note of node.notes || []) group.appendChild(deps.renderNote(note));
    if (!children.length && !(node.notes || []).length) {
      const empty = document.createElement('li');
      empty.className = 'note-list-empty';
      empty.textContent = t('tagTreeNoNotes');
      group.appendChild(empty);
    }
    li.append(row, group);
    return li;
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
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.disabled = !editable;
    input.dataset.focusKey = ADD_FOCUS;
    input.addEventListener('input', () => { draft = input.value; });
    const options = document.createElement('datalist');
    options.id = TAG_OPTIONS_ID;
    for (const entry of tags) {
      const option = document.createElement('option');
      option.value = `#${entry.tag}`;
      option.label = `#${entry.tag} (${entry.count})`;
      options.appendChild(option);
    }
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
    li.appendChild(form);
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
  function render(list, query) {
    const active = document.activeElement;
    const focusKey = pendingFocus ?? (list.contains(active) ? active?.dataset?.focusKey : null);
    pendingFocus = null;
    list.replaceChildren();
    if (!deps.getRoot()) return;
    ensureFresh();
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
    } else if (!loaded || !resolved) {
      list.appendChild(emptyItem('tagTreeLoading'));
    } else {
      const editable = !saving && !deps.isLocked();
      list.appendChild(renderAddForm(editable));
      const all = configNodes();
      const nodes = filterTagTree(resolved.nodes || [], query);
      if (!all.length) list.appendChild(emptyItem('tagTreeEmpty'));
      else if (!nodes.length) list.appendChild(emptyItem('tagTreeNoMatch'));
      const forceOpen = Boolean(String(query ?? '').trim());
      nodes.forEach((node, i) => list.appendChild(renderNode(node, nodes, i, forceOpen, editable, all)));
    }
    if (!focusKey) return;
    const target = [...list.querySelectorAll('[data-focus-key]')].find((el) => el.dataset.focusKey === focusKey);
    const fallbackId = focusKey.split(':')[0];
    const fallback = [...list.querySelectorAll('[data-focus-key]')]
      .find((el) => el.dataset.focusKey === `${fallbackId}:toggle`);
    const element = target && !target.disabled ? target : fallback;
    element?.focus();
  }

  return { render, reload, reset, invalidate };
}
