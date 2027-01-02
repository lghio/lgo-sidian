import { iconMarkup } from './formatToolbar.js';
import { getLanguage, t } from './i18n.js';
import { MESSAGES } from './messages.js';
import { MODES, MODE_ICONS } from './modes.js';
import { commandShortcutLabel, isMacPlatform, matchesCommand } from './shortcuts.js';

const normalize = (value) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const modeCommands = MODES.map((mode) => `mode-${mode}`);

export function isSwitcherShortcut(event) {
  return matchesCommand(event, 'switcher');
}

function score(text, term) {
  const start = text.indexOf(term);
  if (term === text) return 100;
  if (start === 0) return 80;
  if (start > 0) return 60 - Math.min(start, 20);

  // Ordered subsequence, favoring shorter gaps (e.g. 'prjt' matches 'projet').
  let last = -1;
  let first = -1;
  for (const char of term) {
    last = text.indexOf(char, last + 1);
    if (last < 0) return -Infinity;
    if (first < 0) first = last;
  }
  return 30 - Math.min(29, last - first + 1 - term.length + first);
}

export function switcherResults(query, notes, commands, translate = t, limit = 30) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const items = [
    ...commands.map(({ id, labelKey }) => ({
      id: `command:${id}`, command: id, label: translate(labelKey), detail: translate('switcherCommand'),
      hints: MESSAGES[labelKey] || [translate(labelKey)],
    })),
    ...notes.map(({ relativePath: path, name }) => ({
      id: `note:${path}`, path, label: (name || path.split('/').at(-1)).replace(/\.md$/i, ''),
      detail: path, hints: [path],
    })),
  ];
  return items.map((item) => {
    const fields = [item.label, ...item.hints].map(normalize);
    const rank = terms.reduce((total, term) => total + Math.max(...fields.map((field) => score(field, term))), 0);
    return { item, rank };
  }).filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map(({ item }) => item);
}

export function initQuickSwitcher({ dialog, input, list, status, closeButton, getNotes, getCommands, captureContext, onChoose }) {
  const doc = dialog.ownerDocument;
  let items = [];
  let options = [];
  let active = -1;
  let previousFocus = null;
  let context;

  function highlight(index, scroll = false) {
    active = items.length ? (index + items.length) % items.length : -1;
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === active)));
    const option = options[active];
    if (option) {
      input.setAttribute('aria-activedescendant', option.id);
      if (scroll) option.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function render(retainSelection = false) {
    const previous = retainSelection ? items[active]?.id : null;
    items = switcherResults(input.value, getNotes(), getCommands());
    options = [];
    list.replaceChildren();
    status.textContent = items.length ? '' : t('switcherEmpty');
    const groupStart = input.value.trim() ? -1 : items.findIndex((item) => item.command === modeCommands[0]);
    const grouped = groupStart >= 0 && modeCommands.every((id, i) => items[groupStart + i]?.command === id);
    let group;
    for (const [index, item] of items.entries()) {
      if (grouped && index === groupStart) {
        group = doc.createElement('div');
        group.className = 'switcher-mode-group';
        group.setAttribute('role', 'group');
        const title = doc.createElement('div');
        title.id = 'switcherModeTitle';
        title.className = 'switcher-mode-title';
        title.textContent = t('helpModes');
        group.setAttribute('aria-labelledby', title.id);
        group.append(title);
        list.append(group);
      }
      const option = doc.createElement('div');
      option.id = `switcher-option-${index}`;
      option.className = 'search-result';
      option.setAttribute('role', 'option');
      const label = doc.createElement('span');
      label.className = 'search-result-title';
      label.textContent = item.label;
      const modeIndex = modeCommands.indexOf(item.command);
      if (modeIndex >= 0) label.insertAdjacentHTML('afterbegin', iconMarkup(MODE_ICONS[MODES[modeIndex]]));
      const head = doc.createElement('span');
      head.className = 'switcher-head';
      head.append(label);
      const shortcut = item.command
        ? commandShortcutLabel(item.command, { mac: isMacPlatform(doc.defaultView?.navigator), lang: getLanguage() })
        : null;
      if (shortcut) {
        // Visuel (⌘/⇧ sur macOS) masqué aux lecteurs d’écran, remplacé par un texte explicite.
        const keys = doc.createElement('kbd');
        keys.className = 'switcher-shortcut';
        keys.setAttribute('aria-hidden', 'true');
        keys.textContent = shortcut.text;
        const spoken = doc.createElement('span');
        spoken.className = 'visually-hidden';
        spoken.textContent = ` (${t('switcherShortcut').replace('{keys}', shortcut.spoken)})`;
        head.append(keys, spoken);
        option.setAttribute('aria-keyshortcuts', shortcut.aria);
      }
      const detail = doc.createElement('span');
      detail.className = 'search-result-path';
      detail.textContent = item.detail;
      option.append(head, detail);
      option.addEventListener('click', () => choose(index));
      options.push(option);
      const parent = group && index < groupStart + MODES.length ? group : list;
      parent.append(option);
    }
    highlight(Math.max(0, items.findIndex((item) => item.id === previous)), retainSelection);
    if (!retainSelection) list.scrollTop = 0;
  }

  function close() {
    if (!dialog.open) return;
    dialog.close();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    // Native close normally restores focus. If it didn't, do so *before*
    // dispatching the action, never from a later 'close' event.
    if (doc.activeElement === doc.body || dialog.contains(doc.activeElement)) {
      previousFocus?.focus({ preventScroll: true });
    }
    previousFocus = null;
    context = undefined;
  }

  function choose(index) {
    const item = items[index];
    if (!dialog.open || !item) return;
    const snapshot = context;
    close();
    void onChoose(item, snapshot);
  }

  function open() {
    if (dialog.open || doc.querySelector('dialog[open]')) return;
    previousFocus = doc.activeElement;
    context = captureContext?.();
    input.value = '';
    render();
    dialog.showModal();
    input.setAttribute('aria-expanded', 'true');
    input.focus();
  }

  input.addEventListener('input', () => render());
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlight(active + (event.key === 'ArrowDown' ? 1 : -1), true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    }
  });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  closeButton.addEventListener('click', close);
  doc.defaultView.addEventListener('keydown', (event) => {
    if (!isSwitcherShortcut(event) || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) open();
  }, true);

  return { close, refresh: () => { if (dialog.open) render(true); } };
}
