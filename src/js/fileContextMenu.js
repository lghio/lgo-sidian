export function opensInNewTab(event) {
  return event.button === 0 && !event.altKey && (event.ctrlKey || event.metaKey);
}

export function createFileContextMenu(menu, translate, allowed) {
  let trigger;
  let anchor;
  let toggle;
  let run;
  const item = menu.querySelector('[role="menuitem"]');

  function close(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restore) (anchor.isConnected ? anchor : trigger).focus({ preventScroll: true });
    trigger = anchor = toggle = run = undefined;
  }

  function open(source, button, menuButton, action, point) {
    close();
    if (!allowed()) return;
    trigger = source;
    anchor = button;
    toggle = menuButton;
    run = action.run;
    item.textContent = translate(action.key);
    menu.hidden = false;
    const rect = button.getBoundingClientRect();
    const x = point?.clientX || rect.left;
    const y = point?.clientY || rect.bottom;
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
    toggle.setAttribute('aria-expanded', 'true');
    item.focus({ preventScroll: true });
  }

  item.addEventListener('click', () => {
    const action = run;
    close(true);
    if (allowed()) action?.();
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation();
      if (event.key === 'Escape') event.preventDefault();
      close(true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) event.preventDefault();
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

  return { bind, close };
}
