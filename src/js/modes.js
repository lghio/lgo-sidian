export const MODES = Object.freeze(['edit', 'live', 'split', 'view']);
export const MODE_ICONS = Object.freeze({ edit: 'Pencil', live: 'ScanEye', split: 'Columns2', view: 'BookOpen' });

export function normalizeMode(mode) {
  return MODES.includes(mode) ? mode : 'live';
}

export function nextMode(mode) {
  const i = MODES.indexOf(normalizeMode(mode));
  return MODES[(i + 1) % MODES.length];
}

export function modeLabelKey(mode) {
  return { edit: 'modeEdit', live: 'modeLive', split: 'modeSplit', view: 'modeView' }[normalizeMode(mode)];
}
