import { t } from '../i18n.js';

// Obsidian-like spelling menu: up to three replacements for the flagged word.
// The note only changes when the user explicitly picks a suggestion.
let current;

function close(refocus) {
  if (!current) return;
  const { menu, view, cleanup } = current;
  current = undefined;
  cleanup();
  menu.remove();
  if (refocus) view.focus();
}

export function closeSpellingMenu() { close(false); }

function place(menu, { left, top }) {
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(left, innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(top, innerHeight - height - 4))}px`;
}

function item(doc, label, run) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'btn';
  button.setAttribute('role', 'menuitem');
  button.tabIndex = -1;
  button.textContent = label;
  if (run) button.addEventListener('click', run);
  else button.setAttribute('aria-disabled', 'true');
  return button;
}

/**
 * Opens the menu for `range` ({from, to}) in `view`, at viewport `point` ({left, top}).
 * `suggest(word)` resolves to an array of replacements, or null when unavailable.
 */
export function openSpellingMenu(view, range, point, suggest) {
  close(false);
  const doc = view.dom.ownerDocument;
  const word = view.state.sliceDoc(range.from, range.to);
  const menu = doc.createElement('div');
  menu.className = 'file-context-menu spell-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', t('spellingMenu'));
  menu.append(item(doc, t('spellingLoading')));
  doc.body.append(menu);
  place(menu, point);

  const items = () => [...menu.querySelectorAll('[role="menuitem"]')];
  const onKey = (event) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const list = items();
      const at = list.indexOf(doc.activeElement);
      const last = list.length - 1;
      const next = { ArrowDown: at < last ? at + 1 : 0, ArrowUp: at > 0 ? at - 1 : last, Home: 0, End: last }[event.key];
      list[next]?.focus({ preventScroll: true });
    }
  };
  const onPointer = (event) => { if (!menu.contains(event.target)) close(false); };
  const onScroll = () => close(false);
  menu.addEventListener('keydown', onKey);
  doc.addEventListener('pointerdown', onPointer, true);
  view.scrollDOM.addEventListener('scroll', onScroll);
  doc.defaultView.addEventListener('resize', onScroll);
  const state = {
    menu, view,
    cleanup: () => {
      doc.removeEventListener('pointerdown', onPointer, true);
      view.scrollDOM.removeEventListener('scroll', onScroll);
      doc.defaultView.removeEventListener('resize', onScroll);
    },
  };
  current = state;
  menu.firstChild.focus({ preventScroll: true });

  void Promise.resolve(suggest(word)).catch(() => null).then((suggestions) => {
    if (current !== state) return;
    const replace = (text) => () => {
      // Apply only if the flagged word is still there; never guess a new position.
      if (view.state.sliceDoc(range.from, range.to) === word && !view.state.readOnly) {
        view.dispatch({
          changes: { from: range.from, to: range.to, insert: text },
          selection: { anchor: range.from + text.length },
          userEvent: 'input.spellcheck',
        });
      }
      close(true);
    };
    const entries = suggestions?.length
      ? suggestions.map((text) => item(doc, text, replace(text)))
      : [item(doc, t(suggestions ? 'spellingNone' : 'spellingUnavailable'))];
    menu.replaceChildren(...entries);
    place(menu, point);
    entries[0].focus({ preventScroll: true });
  });
}
