// Hydratation des blocs de requêtes `tasks` dans l'aperçu (modes lecture et
// split). Le DOM est construit exclusivement via createElement/textContent :
// aucune chaîne issue des notes (descriptions, tags, chemins, requêtes) n'est
// jamais interprétée comme du HTML.

import { t } from './i18n.js';

// Emojis des champs de date, comme dans les lignes de tâches.
const DATE_FIELD_EMOJI = [
  ['start', '🛫'],
  ['scheduled', '⏳'],
  ['due', '📅'],
  ['created', '➕'],
  ['done', '✅'],
  ['cancelled', '❌'],
];

/** Balise de titre d'un groupe : h4, h5 puis h6 (comme Obsidian Tasks). */
export function headingTagFor(level) {
  if (level <= 1) return 'h4';
  if (level === 2) return 'h5';
  return 'h6';
}

/** Pastilles d'une tâche : dates, priorité, récurrence. */
export function chipsFor(task) {
  const chips = [];
  const dates = task?.dates || {};
  for (const [field, emoji] of DATE_FIELD_EMOJI) {
    const date = dates[field];
    if (date && (date.state === 'valid' || date.state === 'invalid')) {
      chips.push(`${emoji} ${date.value}`);
    }
  }
  if (task?.priority && task.priority !== 'none') chips.push(task.priority);
  if (task?.isRecurring) chips.push(`🔁 ${task.recurrenceRule || ''}`.trim());
  return chips;
}

/** Message « X sur Y tâches » ; chaîne vide si tout est affiché. */
export function formatTotals(result, translate = t) {
  const shown = Number(result?.shown ?? 0);
  const total = Number(result?.totalBeforeLimit ?? 0);
  if (result?.truncated) {
    return translate('tasksTruncated')
      .replace('{shown}', String(shown))
      .replace('{total}', String(total));
  }
  if (shown < total) {
    return translate('tasksShownOf')
      .replace('{shown}', String(shown))
      .replace('{total}', String(total));
  }
  return '';
}

function appendText(parent, text, doc) {
  parent.appendChild(doc.createTextNode(text));
}

function renderTaskRow(task, onOpenNote, doc) {
  const item = doc.createElement('li');
  item.className = 'tasks-item';
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'tasks-item-button';
  button.title = `${task.relativePath}:${task.line}`;
  button.setAttribute('aria-label', task.description || task.rawLine || '');
  button.addEventListener('click', () => onOpenNote?.(task.relativePath, task.line));

  const checkbox = doc.createElement('span');
  checkbox.className = `tasks-checkbox${task.done ? ' is-done' : ''}`;
  checkbox.textContent = task.done ? '✓' : '';
  checkbox.setAttribute('aria-hidden', 'true');

  const description = doc.createElement('span');
  description.className = 'tasks-description';
  description.textContent = task.description || '';

  button.append(checkbox, description);
  item.appendChild(button);

  const chips = chipsFor(task);
  if (chips.length) {
    const meta = doc.createElement('span');
    meta.className = 'tasks-meta';
    for (const chip of chips) {
      const chipNode = doc.createElement('span');
      chipNode.className = 'tasks-chip';
      chipNode.textContent = chip;
      meta.appendChild(chipNode);
    }
    item.appendChild(meta);
  }
  return item;
}

function renderTaskList(parent, result, taskIndexes, onOpenNote, doc) {
  const list = doc.createElement('ul');
  list.className = 'tasks-list';
  for (const index of taskIndexes) {
    const task = result.tasks[index];
    if (task) list.appendChild(renderTaskRow(task, onOpenNote, doc));
  }
  parent.appendChild(list);
}

function renderGroups(parent, result, groups, options, doc) {
  const { onOpenNote, showGroupCount } = options;
  const list = doc.createElement('ul');
  list.className = 'tasks-group-list';
  for (const group of groups) {
    const item = doc.createElement('li');
    item.className = 'tasks-group';
    const heading = doc.createElement(headingTagFor(group.level));
    heading.className = 'tasks-group-heading';
    if (group.relativePath && onOpenNote) {
      const link = doc.createElement('button');
      link.type = 'button';
      link.className = 'tasks-group-link';
      link.title = group.relativePath;
      link.textContent = group.label;
      link.addEventListener('click', () => onOpenNote(group.relativePath, 1));
      heading.appendChild(link);
    } else {
      appendText(heading, group.label, doc);
    }
    // Compteur affiché seulement sur les groupes les plus bas (comme Tasks).
    if (showGroupCount && !group.children?.length) {
      const count = doc.createElement('span');
      count.className = 'tasks-group-count';
      count.textContent = ` (${group.count})`;
      heading.appendChild(count);
    }
    item.appendChild(heading);
    if (group.children?.length) {
      renderGroups(item, result, group.children, options, doc);
    } else {
      renderTaskList(item, result, group.tasks, onOpenNote, doc);
    }
    list.appendChild(item);
  }
  parent.appendChild(list);
}

/**
 * Rend un résultat de requête dans un conteneur, en nœuds DOM sûrs.
 * `doc` est injectable pour les tests (comme `appendSnippet` de search.js).
 */
export function renderTasksResult(container, result, options = {}, doc = document) {
  const { onOpenNote = null, showGroupCount = Boolean(result?.showGroupCount) } = options;
  container.textContent = '';
  const root = doc.createElement('div');
  root.className = 'tasks-result';

  if (result?.explanation) {
    const explanation = doc.createElement('pre');
    explanation.className = 'tasks-explanation';
    explanation.textContent = result.explanation;
    root.appendChild(explanation);
  }

  for (const warning of result?.warnings || []) {
    const node = doc.createElement('div');
    node.className = 'tasks-warning';
    node.textContent = warning.message || '';
    root.appendChild(node);
  }

  if (!result || !result.tasks?.length) {
    const empty = doc.createElement('div');
    empty.className = 'tasks-empty';
    empty.textContent = t('tasksEmpty');
    root.appendChild(empty);
  } else if (result.groups?.length) {
    renderGroups(root, result, result.groups, { onOpenNote, showGroupCount }, doc);
  } else {
    renderTaskList(root, result, result.tasks.map((_, index) => index), onOpenNote, doc);
  }

  const totals = formatTotals(result);
  if (totals) {
    const footer = doc.createElement('div');
    footer.className = 'tasks-total';
    footer.textContent = totals;
    root.appendChild(footer);
  }

  container.appendChild(root);
}

function renderState(container, className, message, doc = document) {
  container.textContent = '';
  const node = doc.createElement('div');
  node.className = className;
  node.textContent = message;
  container.appendChild(node);
}

/**
 * Contrôleur des blocs `tasks` de l'aperçu.
 *
 * - `hydrate(rootEl)` : remplace chaque bloc de code `tasks` rendu par comrak
 *   par un conteneur vivant et lance la requête ;
 * - `refresh()` : relance les requêtes des blocs déjà affichés (après CRUD).
 *
 * `queryTasks(query)` et `onOpenNote(relativePath, line)` sont injectés pour
 * rester testables ; l'appelant vérifie l'époque du vault dans queryTasks.
 */
export function initTasks({ queryTasks, onOpenNote, isEnabled = () => true }) {
  const sources = new WeakMap();
  async function hydrateBlock(container, query) {
    if (!isEnabled()) return;
    const token = (container.__tasksToken || 0) + 1;
    container.__tasksToken = token;
    const isCurrent = () => isEnabled() && container.__tasksToken === token && container.isConnected;
    renderState(container, 'tasks-loading', t('tasksLoading'));

    let result;
    try {
      result = await queryTasks(query);
    } catch (error) {
      if (!isCurrent()) return;
      const message = String(error?.message || error || '').trim();
      renderState(
        container,
        'tasks-error',
        message || t('tasksUnavailable'),
      );
      return;
    }
    if (!isCurrent()) return;
    renderTasksResult(container, result, {
      onOpenNote: (...args) => { if (isCurrent()) onOpenNote(...args); },
      showGroupCount: Boolean(result?.showGroupCount),
    });
  }

  function hydrate(rootEl) {
    if (!rootEl || !isEnabled()) return;
    for (const code of rootEl.querySelectorAll('pre > code.language-tasks')) {
      const pre = code.parentElement;
      const query = (code.textContent || '').trim();
      const container = document.createElement('div');
      container.className = 'tasks-block';
      container.dataset.tasksQuery = query;
      sources.set(container, pre);
      pre.replaceWith(container);
      if (query) {
        void hydrateBlock(container, query);
      } else {
        renderState(container, 'tasks-error', t('tasksEmptyQuery'));
      }
    }
  }

  function refresh() {
    if (!isEnabled()) return;
    for (const container of document.querySelectorAll('.tasks-block[data-tasks-query]')) {
      const query = container.dataset.tasksQuery;
      if (query) void hydrateBlock(container, query);
    }
  }

  function restore(rootEl) {
    for (const container of rootEl.querySelectorAll('.tasks-block')) {
      const pre = sources.get(container);
      if (!pre) continue;
      container.replaceWith(pre);
      sources.delete(container);
    }
  }

  return { hydrate, refresh, restore };
}
