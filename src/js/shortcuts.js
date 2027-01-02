// Source unique des raccourcis globaux affichés dans la palette de commandes.
// Chaque entrée correspond à un gestionnaire `keydown` réel.
// `mod` = Ctrl ou Cmd (les deux sont acceptés, comme les gestionnaires existants).
// `code` permet aux chiffres de fonctionner sur AZERTY (Ctrl+& → Digit1).
export const COMMAND_SHORTCUTS = {
  'mode-edit': [{ mod: true, key: '1', code: 'Digit1' }, { mod: true, shift: true, key: '1', code: 'Digit1', hidden: true }],
  'mode-live': [{ mod: true, key: '2', code: 'Digit2' }, { mod: true, shift: true, key: '2', code: 'Digit2', hidden: true }],
  'mode-split': [{ mod: true, key: '3', code: 'Digit3' }, { mod: true, shift: true, key: '3', code: 'Digit3', hidden: true }],
  'mode-view': [{ mod: true, key: '4', code: 'Digit4' }, { mod: true, shift: true, key: '4', code: 'Digit4', hidden: true }],
  'next-mode': [{ mod: true, key: 'e' }],
  switcher: [{ mod: true, key: 'p' }],
  // Le premier raccourci est celui affiché (alias `hidden` jamais affichés) ; Ctrl/Cmd+K reste un alias.
  search: [{ mod: true, shift: true, key: 'f' }, { mod: true, key: 'k' }],
};

export function isMacPlatform(nav = globalThis.navigator) {
  const platform = nav?.userAgentData?.platform || nav?.platform || '';
  return /mac/i.test(platform);
}

/** Correspondance exacte des modificateurs ; AltGr (Ctrl+Alt) est exclu. */
export function matchesShortcut(event, shortcut) {
  if (!event || !shortcut || event.isComposing) return false;
  if (Boolean(shortcut.mod) !== Boolean(event.ctrlKey || event.metaKey)) return false;
  if (Boolean(shortcut.shift) !== Boolean(event.shiftKey) || event.altKey) return false;
  return event.key?.toLowerCase() === shortcut.key || (Boolean(shortcut.code) && event.code === shortcut.code);
}

export function matchesCommand(event, commandId) {
  return (COMMAND_SHORTCUTS[commandId] || []).some((shortcut) => matchesShortcut(event, shortcut));
}

export function commandForEvent(event, ids = Object.keys(COMMAND_SHORTCUTS)) {
  return ids.find((id) => matchesCommand(event, id)) || null;
}

/**
 * Libellés d’un raccourci pour la plateforme et la langue :
 * `text` (visuel), `spoken` (lecteur d’écran), `aria` (valeur aria-keyshortcuts).
 */
export function formatShortcut(shortcut, { mac = false, lang = 'fr' } = {}) {
  const key = shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key;
  const shiftName = lang === 'en' ? 'Shift' : 'Maj';
  const spokenParts = [];
  const ariaParts = [];
  if (shortcut.mod) {
    spokenParts.push(mac ? 'Cmd' : 'Ctrl');
    ariaParts.push(mac ? 'Meta' : 'Control');
  }
  if (shortcut.shift) {
    spokenParts.push(shiftName);
    ariaParts.push('Shift');
  }
  spokenParts.push(key);
  ariaParts.push(key);
  const text = mac
    ? `${shortcut.shift ? '⇧' : ''}${shortcut.mod ? '⌘' : ''}${key}`
    : spokenParts.join('+');
  return { text, spoken: spokenParts.join('+'), aria: ariaParts.join('+') };
}

/** Raccourci principal d’une commande, ou null si elle n’en a pas. */
export function commandShortcutLabel(commandId, options) {
  // Les alias `hidden` (Ctrl/Cmd+Maj+chiffre, ancien comportement AZERTY) restent actifs sans être affichés.
  const shortcuts = (COMMAND_SHORTCUTS[commandId] || []).filter((shortcut) => !shortcut.hidden);
  if (!shortcuts.length) return null;
  const [primary, ...aliases] = shortcuts.map((shortcut) => formatShortcut(shortcut, options));
  return { ...primary, aria: [primary, ...aliases].map(({ aria }) => aria).join(' ') };
}
