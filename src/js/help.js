import { COMMAND_SHORTCUTS, formatShortcut, isMacPlatform } from './shortcuts.js';

// Mod-f and Mod-s are CodeMirror key bindings in editor.js, not global commands.
const helpKeys = {
  ...COMMAND_SHORTCUTS,
  'find-in-note': [{ mod: true, key: 'f' }],
  'save-note': [{ mod: true, key: 's' }],
};

export function refreshHelpShortcuts(panel, lang) {
  const mac = isMacPlatform(panel.ownerDocument.defaultView?.navigator);
  for (const kbd of panel.querySelectorAll('[data-help-shortcut]')) {
    const shortcuts = helpKeys[kbd.dataset.helpShortcut].filter(({ hidden }) => !hidden);
    const shortcut = shortcuts[Number(kbd.dataset.shortcutAlias || 0)];
    const { text, spoken } = formatShortcut(shortcut, { mac, lang });
    kbd.textContent = text;
    kbd.setAttribute('aria-label', spoken);
  }
}
