export function opensInNewTab(event) {
  return event.button === 0 && !event.altKey && (event.ctrlKey || event.metaKey);
}

export function createFileContextMenu(menu, translate, allowed) {
  let trigger;
  let anchor;
  let toggle;
  let actions = [];
  const doc = menu.ownerDocument;
  const entries = () => [...menu.querySelectorAll('[role="menuitem"]')];

  function close(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restore) (anchor.isConnected ? anchor : trigger).focus({ preventScroll: true });
    trigger = anchor = toggle = undefined;
    actions = [];
  }

  function open(source, button, menuButton, action, point) {
    close();
    if (!allowed()) return;
    trigger = source;
    anchor = button;
    toggle = menuButton;
    actions = (Array.isArray(action) ? action : [action]).filter((entry) => entry && !entry.hidden?.());
    if (!actions.length) return;
    menu.replaceChildren(...actions.map((entry, index) => {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'btn';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.textContent = translate(entry.key);
      item.addEventListener('click', () => {
        const run = actions[index]?.run;
        close(true);
        if (allowed()) run?.();
      });
      return item;
    }));
    menu.hidden = false;
    const rect = button.getBoundingClientRect();
    const x = point?.clientX || rect.left;
    const y = point?.clientY || rect.bottom;
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
    toggle.setAttribute('aria-expanded', 'true');
    entries()[0].focus({ preventScroll: true });
  }

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation();
      if (event.key === 'Escape') event.preventDefault();
      close(true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const items = entries();
      const at = items.indexOf(doc.activeElement);
      const last = items.length - 1;
      const next = { ArrowDown: at < last ? at + 1 : 0, ArrowUp: at > 0 ? at - 1 : last, Home: 0, End: last }[event.key];
      items[next]?.focus({ preventScroll: true });
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target) && event.target !== anchor) close();
  });
  document.addEventListener('focusin', (event) => {
    if (!menu.contains(event.target) && event.target !== anchor) close();
  });
  window.addEventListener('resize', () => close(true));

  function bind(row, source, name, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'file-context-trigger';
    button.textContent = '⋮';
    button.setAttribute('aria-label', `${translate('fileActions')}: ${name}`);
    button.setAttribute('aria-expanded', 'false');
    for (const control of [source, button]) {
      control.setAttribute('aria-haspopup', 'menu');
      control.setAttribute('aria-controls', menu.id);
      control.addEventListener('keydown', (event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        event.stopPropagation();
        open(source, control, button, action);
      });
    }
    source.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      open(source, source, button, action, event);
    });
    button.addEventListener('click', () => {
      if (!menu.hidden && anchor === button) close(true);
      else open(source, button, button, action);
    });
    row.classList.add('has-file-context');
    row.append(button);
  }

  /** Menu déroulant d'un bouton d'outil (ex. « + » de la vue Diagrammes). */
  function toggleFor(button, action) {
    if (!menu.hidden && anchor === button) close(true);
    else open(button, button, button, action);
  }

  return { bind, close, toggleFor };
}
