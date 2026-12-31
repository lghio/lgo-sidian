import { defineConfig } from 'vite';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawioAssets } from './scripts/drawio-assets.mjs';

// Setting EXCALIDRAW_ASSET_PATH adds a preferred origin, but 0.18.1 still
// supplies the CDN as an unconditional secondary FontFace source. Localize
// that one constant when bundling the official dependency, including in dev.
const fontFallback = /("ASSETS_FALLBACK_URL",\s*)`https:\/\/esm\.sh\/[^;\r\n]*?\/dist\/prod\/`/;
const isSdkChunk = (id) => /\/@excalidraw\/excalidraw\/dist\/(?:dev|prod)\/[^/]+\.js$/.test(id.replaceAll('\\', '/'));
function localFontFallback(source) {
  if (!source.includes('https://esm.sh/')) return null;
  if (!fontFallback.test(source)) throw new Error('Excalidraw font fallback changed; verify local assets.');
  return source.replace(fontFallback, '$1new URL("/excalidraw-assets/", window.location.href).href')
    // The upstream package carries an older Liberation Sans (1.05, not
    // OFL). Do not redistribute it; let the SDK use system font fallback.
    .replaceAll('./fonts/Liberation/LiberationSans-Regular.woff2', 'local:');
}

// In 0.18.1 the editor's unload callback only calls onBlur(), which is
// already registered separately. Drop this redundant SDK registration,
// not the browser policy or any beforeunload handler.
const sdkUnloadListener = /\b[$\w]+\(window,\s*"unload"(?:\s*\/\* UNLOAD \*\/)?,\s*this\.onUnload,\s*(?:false|!1)\),/g;
function patchExcalidraw(source, id) {
  const localized = localFontFallback(source);
  if (!/[/\\]index\.js$/.test(id)) return localized;
  const code = localized ?? source;
  if (code.match(sdkUnloadListener)?.length !== 1) {
    throw new Error('Excalidraw unload listener changed; verify the SDK integration.');
  }
  return code.replace(sdkUnloadListener, '');
}

// The SDK generates its font URLs at runtime, so Vite cannot discover them from
// JS imports. Serve and copy only the exact font files of the locked package.
function excalidrawFonts() {
  const require = createRequire(import.meta.url);
  const root = join(dirname(require.resolve('@excalidraw/excalidraw')), 'fonts');
  const assets = new Map();
  for (const family of readdirSync(root, { withFileTypes: true })) {
    if (!family.isDirectory() || family.name === 'Liberation') continue;
    const folder = join(root, family.name);
    for (const file of readdirSync(folder, { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith('.woff2')) {
        assets.set(`excalidraw-assets/fonts/${family.name}/${file.name}`, join(folder, file.name));
      }
    }
  }
  return {
    name: 'lgo-excalidraw-integration',
    transform(source, id) {
      return isSdkChunk(id) ? patchExcalidraw(source, id) : null;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = assets.get(req.url?.split('?')[0]?.slice(1));
        if (!path) return next();
        res.setHeader('Content-Type', 'font/woff2');
        res.end(readFileSync(path));
      });
    },
    generateBundle() {
      for (const [fileName, path] of assets) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
      }
      this.emitFile({
        type: 'asset',
        fileName: 'third-party-notices.txt',
        source: readFileSync(fileURLToPath(new URL('./THIRD_PARTY_NOTICES.md', import.meta.url))),
      });
    },
  };
}

function pdfAssets() {
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve('pdfjs-dist/package.json'));
  const files = new Map([['pdfjs-assets/LICENSE', join(root, 'LICENSE')]]);
  for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
    for (const name of readdirSync(join(root, dir))) {
      if (dir === 'wasm' && !name.endsWith('_nowasm_fallback.js') && !name.startsWith('LICENSE')) continue;
      files.set(`pdfjs-assets/${dir}/${name}`, join(root, dir, name));
    }
  }
  return {
    name: 'lgo-local-pdf-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get(req.url?.split('?')[0]?.slice(1));
        if (!file) return next();
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, path] of files) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
      }
    },
  };
}

// Version (source de vérité : package.json) et date de build (ISO, reproductible
// via SOURCE_DATE_EPOCH) affichées dans « À propos ».
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
function buildDate() {
  const epoch = Number.parseInt(process.env.SOURCE_DATE_EPOCH ?? '', 10);
  const date = Number.isFinite(epoch) ? new Date(epoch * 1000) : new Date();
  return (Number.isNaN(date.getTime()) ? new Date() : date).toISOString().slice(0, 10);
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __BUILD_DATE__: JSON.stringify(buildDate()),
  },
  plugins: [excalidrawFonts(), pdfAssets(), drawioAssets()],
  optimizeDeps: {
    esbuildOptions: { plugins: [{
      name: 'lgo-excalidraw-integration',
      setup(build) {
        build.onLoad({ filter: /[/\\]@excalidraw[/\\]excalidraw[/\\]dist[/\\](dev|prod)[/\\][^/\\]+\.js$/ }, ({ path }) => {
          const contents = patchExcalidraw(readFileSync(path, 'utf8'), path);
          return contents ? { contents, loader: 'js', resolveDir: dirname(path) } : null;
        });
      },
    }] },
  },
  root: 'src',
  base: '/',
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: 'es2021',
    minify: process.env.TAURI_ENV_DEBUG === 'true' ? false : 'esbuild',
    outDir: '../src-tauri/target/frontend-dist',
    emptyOutDir: true,
  },
});
