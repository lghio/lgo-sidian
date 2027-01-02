// Barre de formatage : icônes Lucide locales, menus déroulants et débordement « … ».
import {
  ArrowDown, ArrowDownAZ, ArrowDownZA, ArrowLeft, ArrowRight, ArrowUp, Bold, BookOpen, Brackets, CaseSensitive, Code,
  Columns2, Columns2PlusRight, Ellipsis, FileSpreadsheet, Grid2x2Plus, Heading, Heading1, Heading2, Heading3, Highlighter,
  ImagePlus, IndentDecrease, IndentIncrease, Italic, Link, List, ListOrdered, ListTodo, Minus, Paperclip, PenTool,
  Pencil, Plus, Quote, Redo2, RemoveFormatting, Rows2PlusBottom, ScanEye, Sigma, SpellCheck, SquareCode, Strikethrough, Table,
  TableColumnsSplit, TableRowsSplit, TextAlignCenter, TextAlignEnd, TextAlignStart, Undo2, WandSparkles,
} from 'lucide-static';

const ICONS = {
  ArrowDown, ArrowDownAZ, ArrowDownZA, ArrowLeft, ArrowRight, ArrowUp, Bold, BookOpen, Brackets, CaseSensitive, Code,
  Columns2, Columns2PlusRight, Ellipsis, FileSpreadsheet, Grid2x2Plus, Heading, Heading1, Heading2, Heading3, Highlighter,
  ImagePlus, IndentDecrease, IndentIncrease, Italic, Link, List, ListOrdered, ListTodo, Minus, Paperclip, PenTool,
  Pencil, Plus, Quote, Redo2, RemoveFormatting, Rows2PlusBottom, ScanEye, Sigma, SpellCheck, SquareCode, Strikethrough, Table,
  TableColumnsSplit, TableRowsSplit, TextAlignCenter, TextAlignEnd, TextAlignStart, Undo2, WandSparkles,
};

/** Static, trusted SVG markup bundled with the app (never user data). */
export function iconMarkup(name) {
  const svg = ICONS[name];
  return svg ? svg.trim().replace('<svg', '<svg aria-hidden="true" focusable="false"') : '';
}

export function setupFormatToolbar(bar) {
  bar.querySelectorAll('[data-icon]').forEach((el) => {
    el.insertAdjacentHTML('afterbegin', iconMarkup(el.dataset.icon));
  });
  const overflow = bar.querySelector('.fmt-overflow');
  const overflowList = overflow.querySelector('.fmt-menu-list');
  const items = [...bar.children].filter((el) => el !== overflow);

  function closeMenus(except) {
    bar.querySelectorAll('.fmt-menu-btn[aria-expanded="true"]').forEach((button) => {
      const menu = button.parentElement;
      if (except && menu.contains(except)) return;
      button.setAttribute('aria-expanded', 'false');
      menu.querySelector(':scope > .fmt-menu-list').hidden = true;
    });
  }

  bar.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
  bar.addEventListener('click', (event) => {
    const toggle = event.target.closest('.fmt-menu-btn');
    if (toggle && !toggle.disabled) {
      const list = toggle.parentElement.querySelector(':scope > .fmt-menu-list');
      const open = list.hidden;
      closeMenus(toggle.parentElement);
      list.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) list.querySelector('button:not([hidden]):not(:disabled)')?.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest('.fmt-menu-list button')) closeMenus();
  });
  bar.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const menu = event.target.closest('.fmt-menu');
    if (!menu) return;
    event.stopPropagation();
    closeMenus();
    menu.querySelector(':scope > .fmt-menu-btn')?.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!bar.contains(event.target)) closeMenus();
  });

  let pending = false;
  function layout() {
    pending = false;
    closeMenus();
    for (const item of items) bar.insertBefore(item, overflow);
    overflow.hidden = true;
    if (!bar.clientWidth || bar.scrollWidth <= bar.clientWidth + 1) return;
    overflow.hidden = false;
    const shown = items.filter((item) => !item.hidden);
    for (let i = shown.length - 1; i >= 0 && bar.scrollWidth > bar.clientWidth + 1; i--) {
      overflowList.prepend(shown[i]);
    }
    // A separator never starts or ends a group.
    while (overflowList.firstElementChild?.classList.contains('format-sep')) bar.insertBefore(overflowList.firstElementChild, overflow);
  }
  const schedule = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(layout);
  };
  new ResizeObserver(schedule).observe(bar);
  new MutationObserver((records) => {
    if (records.some((record) => record.target !== overflow && !record.target.classList?.contains('fmt-menu-list'))) schedule();
  }).observe(bar, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  return { layout: schedule, closeMenus };
}
