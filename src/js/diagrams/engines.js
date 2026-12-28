export function loadDiagramEngine(format) {
  if (format === 'drawio') return import('./drawioOfficial.js');
  if (format === 'excalidraw') return import('./excalidraw.js');
  throw new Error('invalid');
}
