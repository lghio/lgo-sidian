// Vue latérale « Plan de la note » : rendu dans la liste de la barre latérale,
// navigation clic/Entrée/flèches, titre courant mis en évidence (curseur en
// Édition/Live/Split, défilement de l'aperçu en Lecture).
import { activeHeadingIndex, extractHeadings, headingDepths, outlineKey } from './outline.js';

export function createOutlineView({
  list, preview, previewPane, editor, t, getLanguage,
  getText, hasNote, getNoteKey, getFilter, getMode, canNavigate,
}) {
  let cache = { text: null, headings: [] };
  let visible = [];
  let activeIndex = -1;

  const headingsFor = (text) => {
    if (cache.text !== text) cache = { text, headings: extractHeadings(text) };
    return cache.headings;
  };

  // Titres de premier niveau de l'aperçu, dans l'ordre du document source.
  const previewHeadings = () => [...preview.children].filter((el) => /^H[1-6]$/.test(el.tagName));

  function previewHeadingFor(heading) {
    const elements = previewHeadings();
    const tag = `H${heading.level}`;
    const byIndex = elements[heading.index];
    if (byIndex?.tagName === tag) return byIndex;
    return elements.find((el) => el.tagName === tag && el.textContent.trim() === heading.text) ?? byIndex;
  }

  function scrollPreviewTo(heading) {
    const el = previewHeadingFor(heading);
    if (!el) return;
    previewPane.scrollTop += el.getBoundingClientRect().top - previewPane.getBoundingClientRect().top - 8;
  }

  function currentIndex() {
    if (!visible.length) return -1;
    if (getMode() !== 'view') return activeHeadingIndex(visible, editor.cursorLine());
    const limit = previewPane.getBoundingClientRect().top + 24;
    let active = -1;
    visible.forEach((heading, i) => {
      const el = previewHeadingFor(heading);
      if (el && el.getBoundingClientRect().top <= limit) active = i;
    });
    return active;
  }

  function keepVisible(item) {
    const row = item.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (row.top < box.top) list.scrollTop += row.top - box.top;
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
  }

  function highlight(index = currentIndex()) {
    const changed = index !== activeIndex;
    activeIndex = index;
    for (const item of list.querySelectorAll('.outline-item')) {
      if (Number(item.dataset.outlineIndex) === index) {
        item.setAttribute('aria-current', 'location');
        if (changed) keepVisible(item);
      } else item.removeAttribute('aria-current');
    }
  }

  function go(index) {
    const heading = visible[index];
    if (!heading || !canNavigate()) return;
    if (getMode() === 'view') {
      editor.revealLine(heading.line, { focus: false });
      scrollPreviewTo(heading);
    } else {
      editor.revealLine(heading.line);
    }
    highlight(index);
  }

  function onKeydown(event) {
    const items = [...list.querySelectorAll('.outline-item')];
    const at = items.indexOf(event.currentTarget);
    const target = {
      ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1,
    }[event.key];
    if (target === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    items[Math.min(Math.max(target, 0), items.length - 1)]?.focus();
  }

  function empty(key) {
    const item = document.createElement('li');
    item.className = 'note-list-empty outline-empty';
    item.textContent = t(key);
    list.appendChild(item);
  }

  /** Reconstruit la liste seulement si les titres, le filtre, la note ou la langue changent. */
  function render() {
    const note = hasNote();
    const headings = note ? headingsFor(getText()) : [];
    const filter = getFilter().trim().toLowerCase();
    const next = filter ? headings.filter((h) => h.text.toLowerCase().includes(filter)) : headings;
    const key = [getLanguage(), note ? 1 : 0, getNoteKey(), filter, outlineKey(next)].join('\u0000');
    if (list.dataset.outlineKey === key) {
      visible = next;
      highlight();
      return;
    }
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.outlineIndex : undefined;
    list.replaceChildren();
    list.dataset.outlineKey = key;
    list.setAttribute('aria-label', t('outlineLabel'));
    visible = next;
    activeIndex = -1;
    if (!note) return empty('outlineNoNote');
    if (!next.length) return empty(headings.length ? 'outlineNoMatch' : 'outlineEmpty');
    const depths = headingDepths(next);
    next.forEach((heading, i) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outline-item';
      button.dataset.outlineIndex = String(i);
      button.dataset.level = String(heading.level);
      button.style.setProperty('--outline-depth', String(depths[i]));
      button.textContent = heading.text;
      button.title = heading.text;
      button.setAttribute('aria-label', `H${heading.level} ${heading.text}`);
      button.addEventListener('click', () => go(i));
      button.addEventListener('keydown', onKeydown);
      item.appendChild(button);
      list.appendChild(item);
    });
    highlight();
    if (focused !== undefined) {
      const items = list.querySelectorAll('.outline-item');
      items[Math.min(Number(focused), items.length - 1)]?.focus();
    }
  }

  /** Une autre vue a repris la liste : la prochaine ouverture du plan la reconstruit. */
  function release() {
    if (list.dataset.outlineKey === undefined) return;
    delete list.dataset.outlineKey;
    list.removeAttribute('aria-label');
    visible = [];
    activeIndex = -1;
  }

  return { render, release, highlight: () => highlight() };
}
