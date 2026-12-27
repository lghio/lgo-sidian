export function loadDiagramEngine(format) {
  if (format === 'drawio') return import('./drawio.js');
  if (format === 'excalidraw') return import('./excalidraw.js');
  throw new Error('invalid');
}
