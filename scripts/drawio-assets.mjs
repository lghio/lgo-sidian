import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const revision = 'cdf72adce764bcc945fab900b1213df3013418ec'; // upstream v33.0.9
const sha256 = '41ec975d2199589b4ab1e35d7ecd241a325a2c6ab669c2e189b09f57ab718b90';
const archiveLength = 57_974_463;
const url = `https://codeload.github.com/jgraph/drawio/zip/${revision}`;
const cache = fileURLToPath(new URL('../node_modules/.cache/lgo-drawio/', import.meta.url));
const entry = 'drawio/v33.0.9/';
const local = new URL('./drawio-frame/', import.meta.url);
const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml',
  png: 'image/png', gif: 'image/gif', jpg: 'image/jpeg', webp: 'image/webp', txt: 'text/plain' };

async function archive() {
  const path = join(cache, `${sha256}.zip`);
  let bytes;
  try { bytes = await readFile(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!response.ok || !response.body) throw new Error(`draw.io archive: HTTP ${response.status}`);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > archiveLength) throw new Error('Unexpected draw.io archive size');
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks);
    verify(bytes);
    await mkdir(cache, { recursive: true });
    await writeFile(path, bytes);
  }
  verify(bytes);
  return bytes;
}

function verify(bytes) {
  if (bytes.length !== archiveLength || createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error('draw.io archive integrity check failed; remove the cached archive and rebuild.');
  }
}

// This reader only accepts the byte-for-byte verified, non-ZIP64 archive
// above. Use the central directory (local headers can use data descriptors).
function unpack(zip) {
  const files = new Map();
  const root = `drawio-${revision}/`;
  const end = zip.lastIndexOf(Buffer.from('504b0506', 'hex'));
  let offset = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid draw.io ZIP directory');
    const len = zip.readUInt16LE(offset + 28);
    const path = zip.toString('utf8', offset + 46, offset + 46 + len);
    if (!path.startsWith(root)) throw new Error('Unexpected draw.io ZIP root');
    const name = path.slice(root.length);
    const asset = name.startsWith('src/main/webapp/') ? name.slice(16) : '';
    const output = name === 'LICENSE' ? 'LICENSE.txt' : name === 'README.md' ? 'UPSTREAM-README.txt'
      : /^(?:img|shapes|stencils)\/LICENSE$/.test(asset) ? `${asset}.txt`
      : /^(?:js\/(?:app|stencils|shapes-14-6-5)\.min\.js|styles\/(?:grapheditor|high-contrast)\.css|mxgraph\/css\/common\.css|resources\/dia(?:_fr)?\.txt)$/.test(asset) ||
        /^(?:images|img|styles)\/[\w@./+-]+\.(?:png|gif|jpe?g|svg|webp)$/i.test(asset) ? asset : null;
    if (output) {
      const start = zip.readUInt32LE(offset + 42);
      const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
      const compressed = zip.subarray(data, data + zip.readUInt32LE(offset + 20));
      const size = zip.readUInt32LE(offset + 24);
      const method = zip.readUInt16LE(offset + 10);
      const bytes = method === 0 ? compressed : method === 8
        ? inflateRawSync(compressed, { maxOutputLength: size }) : null;
      if (files.has(output) || output.split('/').includes('..') || bytes?.length !== size) {
        throw new Error('Invalid draw.io asset');
      }
      files.set(output, bytes);
    }
    offset += 46 + len + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
  return files;
}

export function drawioAssets() {
  let assets;
  async function load() {
    const files = unpack(await archive());
    for (const lang of ['en', 'fr']) {
      const name = `resources/dia${lang === 'fr' ? '_fr' : ''}.txt`;
      if (!files.has(name)) throw new Error(`Missing draw.io asset ${name}`);
      files.set(`locale-${lang}.js`, `window.lgoDrawioLocale = ${JSON.stringify(files.get(name).toString('utf8'))};\n`);
      files.delete(name);
    }
    for (const name of ['frame.html', 'frame.js', 'THIRD-PARTY.txt']) {
      files.set(name, await readFile(new URL(name, local)));
    }
    for (const name of ['LICENSE.txt', 'UPSTREAM-README.txt', 'img/LICENSE.txt', 'shapes/LICENSE.txt',
      'stencils/LICENSE.txt', 'js/app.min.js', 'js/stencils.min.js', 'js/shapes-14-6-5.min.js',
      'styles/grapheditor.css', 'styles/high-contrast.css', 'mxgraph/css/common.css']) {
      if (!files.has(name)) throw new Error(`Missing draw.io asset ${name}`);
    }
    const total = [...files.values()].reduce((sum, bytes) => sum + Buffer.byteLength(bytes), 0);
    if (total > 30 * 1024 * 1024 || files.size > 2600) throw new Error('draw.io distribution exceeds asset budget');
    return files;
  }
  return {
    name: 'lgo-local-drawio',
    async buildStart() { assets ??= await load(); },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0];
        if (!path?.startsWith(`/${entry}`)) return next();
        const name = path.slice(entry.length + 1);
        if (!assets?.has(name)) { res.statusCode = 404; return res.end(); }
        res.setHeader('Content-Type', mime[name.split('.').at(-1)] || 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(assets.get(name));
      });
    },
    generateBundle() {
      for (const [name, source] of assets) this.emitFile({ type: 'asset', fileName: entry + name, source });
    },
  };
}
