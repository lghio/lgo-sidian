import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export function loadPdf(bytes) {
  const assets = new URL('/pdfjs-assets/', window.location.href);
  return getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    iccUrl: new URL('iccs/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    useWasm: false,
    isEvalSupported: false,
    enableXfa: false,
    maxImageSize: 32_000_000,
    canvasMaxAreaInBytes: 32_000_000,
  });
}
