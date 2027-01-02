import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

// Start a native fixture server with auth required and separate temp config/index
// dirs. Pass its numeric loopback origin, disposable bearer, and the same fresh
// mkdtemp(<os.tmpdir()>/lgo-sidian-http-)/vault directory to this process.
const BASE = process.env.LGO_SIDIAN_TEST_URL || '';
const TOKEN = process.env.LGO_SIDIAN_TEST_TOKEN || '';
const FIXTURE = process.env.LGO_SIDIAN_TEST_VAULT || '';
const skip = !BASE ? 'Requires LGO_SIDIAN_TEST_URL, LGO_SIDIAN_TEST_VAULT and a disposable test token' : false;
const fixture = {};

function api(method, path, body, authenticated = true) {
  return request(method, path, body === undefined ? undefined : JSON.stringify(body),
    authenticated ? TOKEN : '');
}

function fetchApi(method, path, body, token) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, {
    method,
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
}

async function request(method, path, body, token) {
  const res = await fetchApi(method, path, body, token);
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function pathKey(path) {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

before(async () => {
  if (!BASE) return;
  const url = URL.canParse(BASE) ? new URL(BASE) : null;
  assert.ok(url?.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
    && url.port && BASE === url.origin, 'Use a numeric HTTP loopback origin and explicit port');
  assert.ok(TOKEN.length > 0, 'LGO_SIDIAN_TEST_TOKEN must contain a disposable token');
  assert.ok(isAbsolute(FIXTURE), 'LGO_SIDIAN_TEST_VAULT must be an absolute fixture path');
  const local = await realpath(FIXTURE);
  const temp = await realpath(tmpdir());
  assert.ok(pathKey(local) === pathKey(FIXTURE)
    && basename(local) === 'vault'
    // Python's TemporaryDirectory (the fixture launcher) can also emit "_".
    && /^lgo-sidian-http-[a-z0-9_-]+$/i.test(basename(dirname(local)))
    && pathKey(dirname(dirname(local))) === pathKey(temp),
    'Fixture must be a canonical vault directory in a dedicated lgo-sidian-http-* temp directory');
  assert.equal((await readdir(local)).length, 0, 'Start with an empty fixture vault');

  // Runs once, before any HTTP CRUD or direct filesystem mutation.
  assert.equal((await api('GET', '/api/notes', undefined, false)).status, 401, 'Fixture must require auth');
  const listed = await api('GET', '/api/notes');
  assert.equal(listed.status, 200, 'Disposable token must authenticate on the fixture');
  const { rootPath, notes } = listed.data;
  assert.ok(typeof rootPath === 'string' && isAbsolute(rootPath) && pathKey(rootPath) === pathKey(local),
    'Server vault does not match LGO_SIDIAN_TEST_VAULT; refusing all mutations');
  assert.ok(Array.isArray(notes) && notes.length === 0, 'Server fixture vault must be empty');
  Object.assign(fixture, { local, rootPath });
});

test('HTTP index status: guarded, non-cacheable snapshot of empty and populated indexes', { skip }, async () => {
  const base = '/api/index/status';
  const routeFor = (root) => `${base}?${new URLSearchParams({ expectedRoot: root })}`;
  const route = routeFor(fixture.rootPath);
  const staleRoot = join(dirname(fixture.local), 'Old vault');
  const pdf = { indexed: 0, completed: 0, pending: 0, failed: 0, ocrUnavailable: 0, ocrLimited: 0 };
  const images = { indexed: 0, completed: 0, pending: 0, failed: 0, unavailable: 0, notApplicable: 0 };

  async function read(path, status, bearer = TOKEN) {
    const reply = await fetchApi('GET', path, undefined, bearer);
    assert.equal(reply.status, status, path);
    assert.equal(reply.headers.get('cache-control'), 'no-store', path);
    return reply.json();
  }

  for (const bearer of ['', `${TOKEN}-wrong`]) {
    await read(route, 401, bearer);
  }
  for (const path of [base, routeFor(' '), `${route}&expectedRoot=duplicate`]) {
    assert.deepEqual(await read(path, 400), { error: 'invalid_expected_root' });
  }
  const changed = { error: 'VAULT_CHANGED', code: 'VAULT_CHANGED' };
  assert.deepEqual(await read(routeFor(staleRoot), 409), changed);
  assert.deepEqual(await api('POST', '/api/reindex', { expectedRoot: staleRoot }), { status: 409, data: changed });

  // Startup and watcher work are asynchronous. Observe them with GET only;
  // never initialize or advance the index with POST search/reindex.
  async function until(accept) {
    const deadline = performance.now() + 25_000;
    let body;
    do {
      body = await read(route, 200);
      if (body.state === 'unavailable') assert.deepEqual(body, { state: 'unavailable' });
      else assert.equal(body.state, 'ready');
      if (accept(body)) return body;
      await delay(75);
    } while (performance.now() < deadline);
    assert.fail(`Index did not settle: ${JSON.stringify(body)}`);
  }

  assert.deepEqual(await until((body) => body.state === 'ready'), {
    state: 'ready', markdown: 0, pdf, images, recentFiles: [],
  });
  const { textPdf, tdwiPng } = await import('../scripts/ocr-fixtures.mjs');
  const files = new Map([
    ['Index État.md', Buffer.from('# Index fixture\n')],
    ['Index État.pdf', textPdf(['Native PDF fixture'])],
    ['Index État.png', tdwiPng()],
    ['Index État.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')],
  ]);
  const written = [];
  try {
    for (const [name, bytes] of files) {
      const file = join(fixture.local, name);
      await writeFile(file, bytes, { flag: 'wx' });
      written.push(file);
    }
    const status = await until((body) => body.markdown === 1 && body.pdf.indexed === 1
      && body.images.indexed === 2 && body.pdf.pending === 0 && body.images.pending === 0);
    // Native OCR is not required: the PNG can complete (even with no text)
    // or be unavailable; the SVG always contributes only metadata.
    assert.ok([0, 1].includes(status.images.unavailable));
    assert.ok(Array.isArray(status.recentFiles));
    assert.equal(status.recentFiles.length, files.size);
    assert.deepEqual(new Set(status.recentFiles), new Set(files.keys()));
    assert.deepEqual(status, {
      state: 'ready', markdown: 1, recentFiles: status.recentFiles,
      pdf: { ...pdf, indexed: 1, completed: 1 },
      images: {
        ...images, indexed: 2, completed: 1 - status.images.unavailable,
        unavailable: status.images.unavailable, notApplicable: 1,
      },
    });
    assert.deepEqual(await read(route, 200), status);
    for (const [name, bytes] of files) assert.deepEqual(await readFile(join(fixture.local, name)), bytes);
  } finally {
    for (const file of written) await unlink(file);
  }
});

test('HTTP API TNR: health, CRUD, atomic conflict, render and trash deletion', { skip }, async () => {
  const health = await api('GET', '/api/health', undefined, false);
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.equal(health.data.service, 'lgo-sidian');

  const title = `TNR_${Date.now()}`;
  const created = await api('POST', '/api/notes', { title, folder: null });
  assert.equal(created.status, 201);
  const rel = created.data.relativePath;
  const stamp = created.data.modifiedAt;
  assert.equal(rel, `${title}.md`);

  const listed = await api('GET', '/api/notes');
  assert.equal(listed.status, 200);
  const note = listed.data.notes.find((meta) => meta.relativePath === rel);
  assert.ok(note);
  const { mtimeMs } = await stat(join(fixture.local, rel));
  assert.equal(note.modifiedAt, stamp);
  assert.ok(Math.abs(Date.parse(note.modifiedAt) - mtimeMs) < 1);

  const content = '# Titre TNR\n\n**gras** et [[Bienvenue]].\n';
  const saved = await api('PUT', `/api/notes/${encodeURIComponent(rel)}`, {
    content,
    expectedModifiedAt: stamp,
  });
  assert.equal(saved.status, 200);

  const conflict = await api('PUT', `/api/notes/${encodeURIComponent(rel)}`, {
    content: '# écrasement refusé',
    expectedModifiedAt: stamp,
  });
  assert.equal(conflict.status, 409);
  assert.match(conflict.data.error, /^CONFLICT:/);

  const rendered = await api('POST', '/api/render', { content });
  assert.equal(rendered.status, 200);
  assert.match(rendered.data.html, /<strong>gras<\/strong>/);
  assert.match(rendered.data.html, /vault-note:Bienvenue/);

  const read = await api('GET', `/api/notes/${encodeURIComponent(rel)}`);
  assert.equal(read.status, 200);
  assert.equal(read.data.content, content);

  const deleted = await api('DELETE', `/api/notes/${encodeURIComponent(rel)}`);
  assert.equal(deleted.status, 204);
  const gone = await api('GET', `/api/notes/${encodeURIComponent(rel)}`);
  assert.equal(gone.status, 404);
});

test('HTTP API TNR: bookmarks list, toggle and cleanup on delete', { skip }, async () => {
  const title = `TNR_BM_${Date.now()}`;
  const created = await api('POST', '/api/notes', { title, folder: null });
  assert.equal(created.status, 201);
  const rel = created.data.relativePath;

  const toggled = await api('POST', '/api/bookmarks/toggle', { relativePath: rel });
  assert.equal(toggled.status, 200);
  assert.ok(toggled.data.bookmarks.some((p) => p.toLowerCase() === rel.toLowerCase()));

  const listed = await api('GET', '/api/bookmarks');
  assert.equal(listed.status, 200);
  assert.ok(listed.data.bookmarks.some((p) => p.toLowerCase() === rel.toLowerCase()));

  const missing = await api('POST', '/api/bookmarks/toggle', { relativePath: 'Inexistante.md' });
  assert.equal(missing.status, 404);

  // La suppression retire aussi le favori (cleanup backend).
  const deleted = await api('DELETE', `/api/notes/${encodeURIComponent(rel)}`);
  assert.equal(deleted.status, 204);
  const afterDelete = await api('GET', '/api/bookmarks');
  assert.equal(afterDelete.status, 200);
  assert.ok(!afterDelete.data.bookmarks.some((p) => p.toLowerCase() === rel.toLowerCase()));
});

test('HTTP API TNR: PDF listing, filename and embedded text search, and authenticated binary preview', { skip }, async () => {
  const name = 'TNR Bilan202601 é.pdf';
  const path = join(fixture.local, name);
  const route = `/api/attachments/${encodeURIComponent(name)}`;
  const content = 'BT /F1 14 Tf 50 100 Td (Silhouette) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = Buffer.from(pdf);
  await writeFile(path, bytes, { flag: 'wx' });
  try {
    assert.equal((await api('GET', '/api/attachments', undefined, false)).status, 401);
    assert.equal((await api('GET', route, undefined, false)).status, 401);
    const listed = await api('GET', '/api/attachments');
    assert.equal(listed.status, 200);
    assert.ok(listed.data.some((file) => file.relativePath === name));
    const response = await fetch(`${BASE}${route}`, {
      headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal((await api('GET', '/api/attachments/%2e%2e%2fother.pdf')).status, 400);
    assert.equal((await api('POST', '/api/reindex', {})).status, 200);
    const found = await api('POST', '/api/search', { query: '.pdf 2026' });
    assert.equal(found.status, 200);
    assert.deepEqual(found.data.results.map((result) => [result.relativePath, result.kind]), [[name, 'pdf']]);
    assert.equal((await api('POST', '/api/search', { query: '.pdf 2027' })).data.results.length, 0);
    const deadline = performance.now() + 5_000;
    for (;;) {
      const { status, data } = await api('POST', '/api/search', { query: '.pdf silhouette' });
      assert.equal(status, 200);
      assert.equal(typeof data.pdfPending, 'number');
      if (!data.pdfPending) {
        assert.equal(data.pdfFailed, 0);
        assert.deepEqual(data.results.map((result) => [result.relativePath, result.kind]), [[name, 'pdf']]);
        assert.ok(data.results[0].snippet.some((segment) => segment.match && segment.text === 'Silhouette'));
        break;
      }
      assert.ok(performance.now() < deadline, 'PDF text indexing timed out');
      await delay(50);
    }
    assert.ok(!(await api('GET', '/api/notes')).data.notes.some((note) => note.relativePath === name));
  } finally {
    await unlink(path);
  }
});

test('HTTP API TNR: native PDF text search for TDWI on its page, OCR status behind auth', { skip }, async () => {
  const { writeOcrFixtures } = await import('../scripts/ocr-fixtures.mjs');
  const names = writeOcrFixtures(fixture.local);
  try {
    assert.equal((await api('GET', '/api/ocr/status', undefined, false)).status, 401);
    assert.equal((await api('POST', '/api/search', { query: 'TDWI' }, false)).status, 401);
    const status = await api('GET', '/api/ocr/status');
    assert.equal(status.status, 200);
    assert.ok(['onnx', 'windows', 'none'].includes(status.data.engine));
    assert.equal(status.data.configurable, undefined);
    assert.ok(Number.isInteger(status.data.maxFileMb));
    if (status.data.engine === 'none') {
      assert.ok([
        'ocr_unsupported_platform', 'ocr_engine_unavailable', 'ocr_models_missing',
        'ocr_models_invalid', 'ocr_runtime_missing',
      ].includes(status.data.reason));
    }
    assert.equal((await api('POST', '/api/reindex', {})).status, 200);
    const engine = status.data.engine;
    const deadline = performance.now() + (engine === 'none' ? 10_000 : 90_000);
    let data;
    for (;;) {
      const reply = await api('POST', '/api/search', { query: 'TDWI' });
      assert.equal(reply.status, 200);
      data = reply.data;
      const ocrSettled = engine === 'none'
        ? data.ocrUnavailable === true
        : data.ocrPending === 0;
      if (data.pdfPending === 0 && ocrSettled) break;
      assert.ok(performance.now() < deadline,
        `PDF/OCR indexing timed out for ${engine}: ${JSON.stringify({
          ocrPending: data.ocrPending,
          ocrFailed: data.ocrFailed,
          ocrUnavailable: data.ocrUnavailable,
          pdfPending: data.pdfPending,
          pdfFailed: data.pdfFailed,
        })}`);
      await delay(250);
    }
    const text = data.results.find((result) => result.relativePath === 'ocr-fixture-text.pdf');
    assert.deepEqual([text?.kind, text?.page, text?.ocr], ['pdf', 2, false]);
    assert.ok(text.snippet.some((segment) => segment.match && segment.text === 'TDWI'));
    assert.equal(data.pdfFailed, 0);
    if (engine === 'none') {
      assert.equal(data.ocrUnavailable, true, 'visible status for scans/images, not an error');
      assert.ok(data.ocrPending > 0, 'images without an engine remain pending until the next session');
      assert.equal(data.ocrFailed, 0);
    }
    if (engine === 'windows' || engine === 'onnx') {
      assert.equal(data.ocrUnavailable, false, `${engine} OCR must not report a missing engine`);
      assert.equal(data.ocrFailed, 0, `${engine} OCR image extraction must not fail`);
      console.log(`OCR text assertions skipped: ${engine} OCR output is host-dependent`);
    }
  } finally {
    for (const name of names) await unlink(join(fixture.local, name));
  }
});

test('HTTP OCR ONNX opt-in smoke: host-generated text image is indexed and searchable', {
  skip: !BASE || process.env.LGO_SIDIAN_TEST_OCR_ONNX !== '1'
    ? 'Skipped: real OCR requires an isolated HTTP fixture, a real ONNX engine and explicit LGO_SIDIAN_TEST_OCR_ONNX=1'
    : false,
}, async (t) => {
  const status = await api('GET', '/api/ocr/status');
  assert.equal(status.status, 200);
  if (status.data.engine !== 'onnx' || Object.hasOwn(status.data, 'reason')) {
    t.skip(`Skipped: no ready ONNX engine (${status.data.reason || status.data.engine})`);
    return;
  }
  assert.deepEqual([...status.data.languages].sort(), ['en', 'fr']);

  const name = `TNR_OCR_${randomBytes(8).toString('hex')}.png`;
  const path = join(fixture.local, name);
  const { spawnSync } = await import('node:child_process');
  const generated = spawnSync('python', ['-c', [
    'from PIL import Image, ImageDraw, ImageFont',
    'import sys',
    'image = Image.new("L", (1000, 300), 255)',
    'draw = ImageDraw.Draw(image)',
    'font = ImageFont.load_default(size=96)',
    'draw.text((100, 90), "OCR 2027", font=font, fill=0)',
    'image.save(sys.argv[1], format="PNG")',
  ].join('\n'), path], { encoding: 'utf8' });
  if (generated.error || generated.status !== 0) {
    t.skip('Skipped: host-dependent image generation requires Python with Pillow');
    return;
  }
  const original = await readFile(path);
  t.after(async () => {
    await unlink(path).catch(() => {});
    await api('POST', '/api/reindex', {}).catch(() => {});
  });
  assert.equal((await api('POST', '/api/reindex', {})).status, 200);

  const deadline = performance.now() + 90_000;
  let data;
  for (;;) {
    const reply = await api('POST', '/api/search', { query: '.png 2027' });
    assert.equal(reply.status, 200);
    data = reply.data;
    if (!data.ocrPending && !data.pdfPending) break;
    assert.ok(performance.now() < deadline, 'Real ONNX indexing timed out');
    await delay(250);
  }
  const result = data.results.find((entry) => entry.relativePath === name);
  assert.ok(result, 'The host-generated image text must be recognized and indexed in this smoke test');
  assert.equal(result.kind, 'image');
  assert.equal(result.ocr, true);
  assert.ok(result.snippet.length > 0);
  assert.ok(result.snippet.some((segment) => segment.match && segment.text.includes('2027')));
  assert.equal(data.ocrPending, 0);
  assert.equal(data.ocrFailed, 0);
  assert.equal(data.pdfPending, 0);
  assert.equal(data.pdfFailed, 0);
  assert.deepEqual(await readFile(path), original, 'OCR/indexing must not modify the source image');
});

test('HTTP API TNR: tasks queries with grouping, errors and CRUD refresh', { skip }, async () => {
  const title = `TNR_TASKS_${Date.now()}`;
  const created = await api('POST', '/api/notes', { title, folder: null });
  assert.equal(created.status, 201);
  const rel = created.data.relativePath;

  const saved = await api('PUT', `/api/notes/${encodeURIComponent(rel)}`, {
    content: '# Tâches\n\n- [ ] Écrire la doc #lgo #p1\n- [x] Terminé ✅ 2026-01-01\n',
    expectedModifiedAt: created.data.modifiedAt,
  });
  assert.equal(saved.status, 200);

  const query = 'group by path\nnot done\ntags include #lgo\ntags include #p1\nsort by created';
  const found = await api('POST', '/api/tasks/query', { query });
  assert.equal(found.status, 200);
  assert.equal(found.data.total, 1);
  assert.equal(found.data.tasks[0].description, 'Écrire la doc #lgo #p1');
  assert.equal(found.data.tasks[0].statusType, 'TODO');
  assert.equal(found.data.groups[0].label, rel.replace(/\.md$/, ''));
  assert.equal(found.data.groups[0].relativePath, rel);

  const explained = await api('POST', '/api/tasks/query', { query: 'explain\nnot done' });
  assert.equal(explained.status, 200);
  assert.match(explained.data.explanation, /^Explanation of this Tasks code block query:/);

  const invalid = await api('POST', '/api/tasks/query', { query: 'not done\ninstruction inconnue' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.code, 'invalid_task_query');
  assert.equal(invalid.data.line, 2);

  const empty = await api('POST', '/api/tasks/query', { query: '' });
  assert.equal(empty.status, 400);
  assert.equal(empty.data.error, 'invalid_task_query');

  // Suppression : le cache des tâches ne montre plus la tâche.
  const deleted = await api('DELETE', `/api/notes/${encodeURIComponent(rel)}`);
  assert.equal(deleted.status, 204);
  const after = await api('POST', '/api/tasks/query', { query: `path includes ${title}` });
  assert.equal(after.status, 200);
  assert.equal(after.data.total, 0);
});

test('HTTP API TNR: tag tree list, exact tag intersections and refresh on note CRUD', { skip }, async () => {
  const stamp = Date.now();
  const strip = (nodes) => (nodes || []).map(({ id, label, tag, children }) => ({ id, label, tag, children: strip(children) }));
  const previous = await api('GET', '/api/tag-tree');
  assert.equal(previous.status, 200, 'La configuration existante doit être lisible avant le test');
  const noteIn = (node, rel) => node.notes.some((note) => note.relativePath === rel);
  const created = [];
  try {
    for (const [title, content] of [
      [`TNR_TAGS_${stamp}_a`, '---\ntags: [Orga]\n---\n# A #orga/codir\n'],
      [`TNR_TAGS_${stamp}_b`, '# B #organisation `#orga`\n'],
    ]) {
      const note = await api('POST', '/api/notes', { title, folder: null });
      assert.equal(note.status, 201);
      const saved = await api('PUT', `/api/notes/${encodeURIComponent(note.data.relativePath)}`, {
        content, expectedModifiedAt: note.data.modifiedAt,
      });
      assert.equal(saved.status, 200);
      created.push(saved.data);
    }
    const [a, b] = created.map((note) => note.relativePath);

    assert.equal((await api('GET', '/api/tags', undefined, false)).status, 401);
    const tags = await api('GET', '/api/tags');
    assert.equal(tags.status, 200);
    for (const tag of ['orga', 'orga/codir', 'organisation']) {
      assert.ok(tags.data.some((entry) => entry.tag === tag && entry.count >= 1), tag);
    }

    const tree = { version: 1, nodes: [
      { id: `orga-${stamp}`, label: 'Orga', tag: '#Orga', children: [
        { id: `codir-${stamp}`, label: 'Codir', tag: 'orga/codir', children: [] }] },
      { id: `both-${stamp}`, label: 'Orga et Codir', tag: '#Orga, #Orga/Codir' },
    ] };
    const saved = await api('PUT', '/api/tag-tree', tree);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.nodes[0].tag, 'orga');
    const resolved = await api('GET', '/api/tag-tree');
    assert.equal(resolved.status, 200);
    const [orga, both] = resolved.data.nodes;
    assert.ok(noteIn(orga, a) && !noteIn(orga, b), 'Correspondance exacte, code exclu');
    assert.ok(noteIn(orga.children[0], a));
    assert.equal(both.tag, 'orga,orga/codir');
    assert.ok(noteIn(both, a));

    // Ajout puis retrait d'un tag dans la note B : l'arbre résolu suit.
    const tagged = await api('PUT', `/api/notes/${encodeURIComponent(b)}`, {
      content: '# B #ORGA\n', expectedRevision: created[1].revision,
    });
    assert.equal(tagged.status, 200);
    const [afterOrga, afterBoth] = (await api('GET', '/api/tag-tree')).data.nodes;
    assert.ok(noteIn(afterOrga, b));
    assert.ok(!noteIn(afterBoth, b), 'Un seul des tags ne suffit pas');
    const untagged = await api('PUT', `/api/notes/${encodeURIComponent(b)}`, {
      content: '# B sans tag\n', expectedRevision: tagged.data.revision,
    });
    assert.equal(untagged.status, 200);
    assert.ok(!noteIn((await api('GET', '/api/tag-tree')).data.nodes[0], b));

    const invalid = await api('PUT', '/api/tag-tree', { version: 1, nodes: [{ id: 'x', label: ' ', tag: 'x' }] });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, 'invalid_tag_tree');
  } finally {
    const restored = await api('PUT', '/api/tag-tree', { version: 1, nodes: strip(previous.data?.nodes) });
    assert.equal(restored.status, 200);
    for (const note of created) {
      assert.equal((await api('DELETE', `/api/notes/${encodeURIComponent(note.relativePath)}`)).status, 204);
    }
  }
});

function fixturePath(relative) {
  return join(fixture.local, relative);
}

function writeNew(relative, content) {
  return writeFile(fixturePath(relative), content, { flag: 'wx' });
}

test('HTTP API V2: authenticated backlinks with source, line, alias and stable error codes', { skip }, async () => {
  const route = '/api/links/backlinks?target=Links%2FTarget.md';
  assert.equal((await api('GET', route, undefined, false)).status, 401);

  await mkdir(fixturePath('Links'));
  await writeNew('Links/Target.md', '# Target\n');
  await writeNew('Links/Orphan.md', '# Orphan\n');
  await writeNew('Links/Source.md', [
    '---', 'hidden: "[[Target]]"', '---', '', '[[Target#Section|Label]]',
    '`[[Target]]`', '![[Target]]', '',
  ].join('\n'));

  assert.deepEqual(await api('GET', route), {
    status: 200,
    data: [
      { source: 'Links/Source.md', line: 5, alias: 'Label' },
      { source: 'Links/Source.md', line: 7 },
    ],
  });
  assert.deepEqual(await api('GET', '/api/links/backlinks?target=Links%2FOrphan.md'), { status: 200, data: [] });

  for (const [target, status, code] of [['Links/Missing.md', 404, 'note_not_found'], ['', 400, 'invalid_link_target']]) {
    const reply = await api('GET', `/api/links/backlinks?target=${encodeURIComponent(target)}`);
    assert.equal(reply.status, status);
    assert.equal(reply.data.code, code);
    assert.equal(reply.data.error, code);
  }

  // Markdown links (V3 lot 1): source-relative, %20-decoded, fragment ignored;
  // the panel refreshes on the next request after the link is removed.
  const stamp = Date.now();
  const target = await api('POST', '/api/notes', { title: `TNR_MD ${stamp} cible`, folder: null });
  assert.equal(target.status, 201);
  const targetPath = target.data.relativePath;
  const source = await api('POST', '/api/notes', { title: `TNR_MD_${stamp}_source`, folder: 'Links' });
  assert.equal(source.status, 201);
  const sourcePath = source.data.relativePath;
  assert.equal(sourcePath, `Links/TNR_MD_${stamp}_source.md`);
  const sourceRoute = `/api/notes/${encodeURIComponent(sourcePath)}`;
  const backlinksRoute = `/api/links/backlinks?target=${encodeURIComponent(targetPath)}`;
  try {
    const linked = await api('PUT', sourceRoute, {
      content: `# Source\n\nVoir [la cible](../${encodeURI(targetPath)}#section).\n`,
      expectedModifiedAt: source.data.modifiedAt,
    });
    assert.equal(linked.status, 200);
    assert.deepEqual(await api('GET', backlinksRoute), { status: 200, data: [{ source: sourcePath, line: 3 }] });

    const unlinked = await api('PUT', sourceRoute, {
      content: '# Source\n\nPlus de lien.\n',
      expectedModifiedAt: linked.data.modifiedAt,
    });
    assert.equal(unlinked.status, 200);
    assert.deepEqual(await api('GET', backlinksRoute), { status: 200, data: [] });
  } finally {
    assert.equal((await api('DELETE', sourceRoute)).status, 204);
    assert.equal((await api('DELETE', `/api/notes/${encodeURIComponent(targetPath)}`)).status, 204);
  }
});

test('HTTP API V2: render with and without sourcePath, nested embeds, frontmatter and missing embed', { skip }, async () => {
  const content = '![[Excerpt|Display label]]\n\n![[Missing]]\n\nInline ![[Excerpt]] stays literal.';
  assert.equal((await api('POST', '/api/render', { content }, false)).status, 401);

  await mkdir(fixturePath('Render'));
  await writeNew('Render/Source.md', '# Source\n');
  await writeNew('Excerpt.md', 'Root copy must not render.\n');
  await writeNew('Render/Excerpt.md', '---\nprivate-marker: remove me\n---\n\n**Local excerpt**\n\n![[Nested]]\n');
  await writeNew('Render/Nested.md', '# Nested excerpt\n');

  const unscoped = await api('POST', '/api/render', { content });
  assert.equal(unscoped.status, 200);
  assert.match(unscoped.data.html, /href="vault-note:Excerpt"/);
  assert.doesNotMatch(unscoped.data.html, /class="note-embed"/);

  const scoped = await api('POST', '/api/render', { content, sourcePath: 'Render/Source.md' });
  assert.equal(scoped.status, 200);
  assert.match(scoped.data.html, /class="note-embed"><a href="vault-note:Render\/Excerpt\.md">Display label<\/a>/);
  assert.match(scoped.data.html, /<strong>Local excerpt<\/strong>/);
  assert.match(scoped.data.html, /class="note-embed"><a href="vault-note:Render\/Nested\.md"/);
  assert.match(scoped.data.html, /<h1>Nested excerpt<\/h1>/);
  assert.match(scoped.data.html, /class="note-embed" data-embed-error="missing"/);
  assert.match(scoped.data.html, /Inline !\[\[Excerpt\]\] stays literal\./);
  assert.doesNotMatch(scoped.data.html, /private-marker|Root copy must not render/);
});

const eventsRoute = '/api/vault/events';

async function eventPage(since) {
  const reply = await api('GET', since === undefined ? eventsRoute : `${eventsRoute}?since=${since}`);
  assert.equal(reply.status, 200);
  const page = reply.data;
  assert.ok(Number.isSafeInteger(page.cursor) && page.cursor >= 0, 'Expected a safe numeric cursor');
  assert.equal(typeof page.resync, 'boolean');
  assert.ok(Array.isArray(page.events));
  for (const event of page.events) {
    assert.ok(['create', 'update', 'delete'].includes(event.kind), 'Expected a note event kind');
    assert.equal(typeof event.path, 'string');
    assert.equal(event.rootPath, fixture.rootPath);
  }
  return page;
}

async function beginEvents() {
  const page = await eventPage();
  assert.equal(page.resync, true);
  assert.deepEqual(page.events, []);
  return page.cursor;
}

async function pollEvents(cursor, until, label, inspect = () => {}) {
  const deadline = performance.now() + 10_000;
  do {
    const page = await eventPage(cursor);
    assert.equal(page.resync, false, `Unexpected resync while waiting for ${label}`);
    assert.ok(page.cursor >= cursor && (page.events.length === 0 || page.cursor > cursor),
      'Event cursor must advance when returning events');
    cursor = page.cursor;
    inspect(page.events);
    if (until(page.events)) return cursor;
  } while (performance.now() < deadline);
  assert.fail(`Watcher did not report ${label} within the polling budget`);
}

function waitForEvent(cursor, kind, path, inspect) {
  return pollEvents(cursor, (events) => events.some((event) => event.kind === kind && event.path === path),
    `${kind} ${path}`, inspect);
}

async function assertIndexes(term, paths) {
  const [search, tasks] = await Promise.all([
    api('POST', '/api/search', { query: term }),
    api('POST', '/api/tasks/query', { query: `description includes ${term}` }),
  ]);
  assert.equal(search.status, 200, `Search for ${term}`);
  assert.equal(tasks.status, 200, `Tasks for ${term}`);
  assert.deepEqual(search.data.results.map((result) => result.relativePath), paths, `Search paths for ${term}`);
  assert.equal(tasks.data.total, paths.length, `Tasks count for ${term}`);
  assert.deepEqual(tasks.data.tasks.map((task) => task.relativePath), paths, `Tasks paths for ${term}`);
}

test('HTTP create folder: guarded physical mkdir, junction rejection and existing note creation', { skip }, async () => {
  const route = `/api/vault/folders?${new URLSearchParams({ expectedRoot: fixture.rootPath })}`;
  const parent = 'Dossiers TNR & été';
  const name = 'Enfant';
  const body = { parent: '', name: parent };
  const assertFolderError = (reply, status, code) => assert.deepEqual(reply, { status, data: { error: code, code } });
  assert.equal((await api('POST', route, body, false)).status, 401);
  assertFolderError(await api('POST', '/api/vault/folders?expectedRoot=wrong', body), 409, 'VAULT_CHANGED');
  assertFolderError(await api('POST', '/api/vault/folders', body), 400, 'invalid_folder_request');
  assertFolderError(await api('POST', route, { name }), 400, 'invalid_folder_request');
  assertFolderError(await api('POST', route, { parent: 'Absent/Nested', name }), 404, 'folder_parent_not_found');
  assertFolderError(await api('POST', route, { parent: '', name: 'LPT².txt' }), 400, 'invalid_folder_name');

  const replies = await Promise.all([api('POST', route, body), api('POST', route, body)]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
  assert.equal(replies.find((reply) => reply.status === 201).data, parent);
  assertFolderError(replies.find((reply) => reply.status === 409), 409, 'folder_exists');
  assert.deepEqual(await readdir(fixturePath(parent)), []);

  const path = `${parent}/${name}`;
  const created = await api('POST', route, { parent, name });
  assert.equal(created.status, 201);
  assert.equal(created.data, path);
  assert.deepEqual(await readdir(fixturePath(path)), []);
  const folders = await api('GET', route);
  assert.equal(folders.status, 200);
  assert.ok(folders.data.includes(path));

  const outside = join(dirname(fixture.local), 'folder-link-target');
  await mkdir(outside);
  await symlink(outside, fixturePath(`${parent}/Linked`), process.platform === 'win32' ? 'junction' : 'dir');
  assertFolderError(await api('POST', route, { parent: `${parent}/Linked`, name }), 400, 'invalid_folder_parent');
  assertFolderError(await api('POST', route, { parent, name: 'Linked' }), 409, 'folder_exists');
  assert.deepEqual(await readdir(outside), []);
  assert.ok(!(await api('GET', route)).data.includes(`${parent}/Linked`));

  const note = await api('POST', '/api/notes', { folder: path, title: 'Note fixture' });
  assert.equal(note.status, 201);
  assert.equal(note.data.relativePath, `${path}/Note fixture.md`);
  assertFolderError(await api('POST', route, { parent: path, name: 'Note fixture.md' }), 409, 'folder_exists');
  assert.equal(await readFile(fixturePath(note.data.relativePath), 'utf8'), note.data.content);
  await unlink(fixturePath(note.data.relativePath));
});

test('HTTP move: authenticated physical folders, revision, no overwrite and derived state', { skip }, async () => {
  const folder = 'Déplacement vide';
  const to = `?${new URLSearchParams({ expectedRoot: fixture.rootPath })}`;
  const listRoute = `/api/vault/folders${to}`;
  const moveRoute = `/api/vault/move-note${to}`;
  await mkdir(join(fixture.local, folder));
  await mkdir(join(fixture.local, '.lgo-sidian', 'excluded'), { recursive: true });
  assert.equal((await api('GET', listRoute, undefined, false)).status, 401);
  const folders = await api('GET', listRoute);
  assert.equal(folders.status, 200);
  assert.ok(folders.data.includes('') && folders.data.includes(folder));
  assert.ok(folders.data.every((path) => !path.startsWith('.lgo-sidian')));

  const { data: created, status } = await api('POST', '/api/notes', { title: 'TNR Move Été' });
  assert.equal(status, 201);
  const relativePath = created.relativePath;
  const source = `/api/notes/${encodeURIComponent(relativePath)}`;
  const destination = `${folder}/${relativePath}`;
  const content = '# Fixture\r\n- [ ] relocfixtureomega [[Source]]\r\n';
  assert.equal((await api('PUT', source, {
    content, expectedRevision: created.revision, expectedRoot: 'wrong',
  })).status, 409);
  const saved = await api('PUT', source, {
    content, expectedModifiedAt: created.modifiedAt, expectedRevision: created.revision, expectedRoot: fixture.rootPath,
  });
  assert.equal(saved.status, 200);
  await assertIndexes('relocfixtureomega', [relativePath]);
  assert.equal((await api('POST', '/api/bookmarks/toggle', { relativePath })).status, 200);
  const body = { relativePath, folder, expectedRevision: saved.data.revision };
  assert.equal((await api('POST', moveRoute, body, false)).status, 401);
  assert.equal((await api('POST', '/api/vault/move-note?expectedRoot=wrong', body)).status, 409);
  assert.equal((await api('POST', moveRoute, { ...body, expectedRevision: created.revision })).status, 409);
  assert.equal((await api('POST', moveRoute, { ...body, folder: '' })).status, 400);
  assert.equal((await api('POST', moveRoute, { ...body, folder: '../' })).status, 400);

  const targetFile = join(fixture.local, destination);
  const cursor = (await eventPage()).cursor;
  await writeFile(targetFile, 'existing target', { flag: 'wx' });
  const conflict = await api('POST', moveRoute, body);
  assert.equal(conflict.status, 409);
  assert.match(conflict.data.error, /^MOVE_EXISTS:/);
  assert.equal(await readFile(targetFile, 'utf8'), 'existing target');
  assert.equal((await api('GET', source)).data.content, content);
  await unlink(targetFile);
  const moved = await api('POST', moveRoute, body);
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.data.note, { ...saved.data, relativePath: destination });
  assert.ok(moved.data.bookmarks.includes(destination) && !moved.data.bookmarks.includes(relativePath));
  const bookmarks = await api('GET', '/api/bookmarks');
  assert.deepEqual(bookmarks.data.bookmarks, moved.data.bookmarks);
  assert.equal(await readFile(targetFile, 'utf8'), content);
  assert.equal((await api('GET', source)).status, 404);
  await assertNote(destination, content);
  await assertIndexes('relocfixtureomega', [destination]);
  await waitForEvent(cursor, 'create', destination);
  assert.equal((await api('POST', '/api/bookmarks/toggle', { relativePath: destination })).status, 200);
  await unlink(targetFile);
});

async function assertNote(relative, content) {
  const [listed, read] = await Promise.all([
    api('GET', '/api/notes'),
    api('GET', `/api/notes/${encodeURIComponent(relative)}`),
  ]);
  assert.equal(listed.status, 200);
  assert.equal(listed.data.notes.some((note) => note.relativePath === relative), content !== undefined);
  assert.equal(read.status, content === undefined ? 404 : 200);
  if (content === undefined) return;
  assert.equal(read.data.content, content);
  return read.data.modifiedAt;
}

test('HTTP API V2: external create, atomic edit and delete update notes and both indexes before events', {
  skip, timeout: 60_000,
}, async () => {
  assert.equal((await api('GET', `${eventsRoute}?since=0`, undefined, false)).status, 401);
  let cursor = await beginEvents();
  const invalidCursor = await eventPage(cursor + 1_000);
  assert.equal(invalidCursor.resync, true);
  assert.deepEqual(invalidCursor.events, []);

  const relative = 'WatchLifecycle.md';
  const temporary = 'WatchLifecycle.tmp.md';
  const first = '- [ ] blackcurrant\n';
  const second = '- [ ] astrophysics revision\n';
  // Prime both indexes before editing from a different process than the server.
  await assertIndexes('blackcurrant', []);
  await assertIndexes('astrophysics', []);
  await assertNote(relative);

  await writeNew(temporary, first);
  // Keep the first revision distinct even on filesystems with coarse mtimes.
  const older = new Date('2020-01-01T00:00:00Z');
  await utimes(fixturePath(temporary), older, older);
  await rename(fixturePath(temporary), fixturePath(relative));
  cursor = await waitForEvent(cursor, 'create', relative);
  const [, previousStamp] = await Promise.all([assertIndexes('blackcurrant', [relative]), assertNote(relative, first)]);
  assert.equal(typeof previousStamp, 'string');

  await writeNew(temporary, second);
  await rename(fixturePath(temporary), fixturePath(relative));
  cursor = await waitForEvent(cursor, 'update', relative);
  await Promise.all([
    assertIndexes('blackcurrant', []), assertIndexes('astrophysics', [relative]), assertNote(relative, second),
  ]);
  const conflict = await api('PUT', `/api/notes/${encodeURIComponent(relative)}`, {
    content: first,
    expectedModifiedAt: previousStamp,
  });
  assert.equal(conflict.status, 409);
  assert.match(conflict.data.error, /^CONFLICT:/);
  await assertNote(relative, second);

  await unlink(fixturePath(relative)); // Only this test's file in the verified isolated fixture.
  await waitForEvent(cursor, 'delete', relative);
  await Promise.all([assertIndexes('astrophysics', []), assertNote(relative)]);
});

test('HTTP API V2: watcher, note list and caches ignore tmp notes and special directories', {
  skip, timeout: 45_000,
}, async () => {
  const cursor = await beginEvents();
  const tempNote = 'WatchIgnored.tmp.md';
  const directories = ['.obsidian', '.git', '.trash', '.lgo-sidian'];
  const term = 'sarsaparilla';
  await assertIndexes(term, []);

  await writeNew(tempNote, `- [ ] ${term}\n`);
  for (const dir of directories) {
    await mkdir(fixturePath(dir), { recursive: true });
    await writeNew(`${dir}/WatchIgnored.md`, `- [ ] ${term}\n`);
  }
  const marker = 'WatchBarrier.md';
  await writeNew(marker, '# Visible marker\n');

  const ignored = (path) => path.toLowerCase().split('/').some((part) =>
    part.endsWith('.tmp.md') || directories.includes(part));
  const noIgnoredEvents = (events) => {
    for (const event of events) assert.ok(!ignored(event.path), `Unexpected watcher event: ${event.path}`);
  };
  const markerCursor = await waitForEvent(cursor, 'create', marker, noIgnoredEvents);
  // Drain until a long poll yields no more events, checking all pages on the way.
  await pollEvents(markerCursor, (events) => events.length === 0, 'watcher idle after marker', noIgnoredEvents);

  const listed = await api('GET', '/api/notes');
  assert.equal(listed.status, 200);
  assert.ok(listed.data.notes.some((note) => note.relativePath === marker));
  assert.ok(listed.data.notes.every((note) => !ignored(note.relativePath)));
  await assertIndexes(term, []);
});

const diagramsRoute = '/api/diagrams';
const drawioContent = '<mxGraphModel custom="kept"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const scene = JSON.stringify({ type: 'excalidraw', version: 2, elements: [], files: {} });
const diagramRoute = (relative) => `${diagramsRoute}/${relative.split('/').map(encodeURIComponent).join('/')}`;

function assertApiError(reply, status, code) {
  assert.equal(reply.status, status, `Expected HTTP ${status} (${code})`);
  assert.equal(reply.data.code, code);
  if (status === 409) assert.match(reply.data.error, /^CONFLICT:/);
  else assert.equal(reply.data.error, code);
}

test('HTTP diagrams: bearer, both formats, fixture-disk revisions and note isolation', { skip }, async () => {
  const folder = 'Diagrammes TNR';
  const drawing = `${folder}/Schéma.drawio`;
  const sketch = `${folder}/Croquis.excalidraw`;
  const relativeNote = `${folder}/Schéma.md`;
  const noteContent = '# Original\n\n- [ ] Persist as Markdown\n';
  await mkdir(fixturePath(folder));
  await writeNew(relativeNote, noteContent);

  const proposed = { relativePath: drawing, content: drawioContent };
  assert.equal((await api('GET', diagramsRoute, undefined, false)).status, 401);
  assert.equal((await request('POST', diagramsRoute, JSON.stringify(proposed), randomBytes(24).toString('hex'))).status, 401);
  assert.equal((await api('POST', diagramsRoute, proposed, false)).status, 401);
  assert.deepEqual(await api('GET', diagramsRoute), { status: 200, data: [] });

  const created = await api('POST', diagramsRoute, proposed);
  assert.equal(created.status, 201);
  assert.equal(created.data.relativePath, drawing);
  assert.equal(created.data.content, drawioContent);
  const revision = created.data.revision;
  assert.equal(typeof revision, 'string');
  assert.ok(revision.length > 0);
  const other = await api('POST', diagramsRoute, { relativePath: sketch, content: scene });
  assert.equal(other.status, 201);
  assert.deepEqual(await api('GET', diagramRoute(sketch)), { status: 200, data: other.data });
  assert.deepEqual(await api('GET', diagramRoute(drawing)), { status: 200, data: created.data });
  const catalog = await api('GET', diagramsRoute);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.data.map(({ relativePath, kind, referenceCount }) => ({ relativePath, kind, referenceCount })), [
    { relativePath: sketch, kind: 'excalidraw', referenceCount: 0 },
    { relativePath: drawing, kind: 'drawio', referenceCount: 0 },
  ]);
  for (const entry of catalog.data) assert.match(entry.modifiedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assertApiError(await api('POST', diagramsRoute, { ...proposed, content: `<mxfile>${drawioContent}</mxfile>` }),
    409, 'conflict');
  assert.equal(await readFile(fixturePath(drawing), 'utf8'), drawioContent);

  const update = { content: drawioContent.replace('kept', 'updated'), expectedRevision: revision };
  assert.equal((await api('GET', diagramRoute(drawing), undefined, false)).status, 401);
  assert.equal((await api('PUT', diagramRoute(drawing), update, false)).status, 401);
  const saved = await api('PUT', diagramRoute(drawing), update);
  assert.equal(saved.status, 200);
  assert.notEqual(saved.data.revision, revision);
  assert.equal(saved.data.content, update.content);
  assert.equal(await readFile(fixturePath(drawing), 'utf8'), update.content);
  assertApiError(await api('PUT', diagramRoute(drawing), update), 409, 'conflict');

  const external = drawioContent.replace('kept', 'external');
  await writeFile(fixturePath(drawing), external);
  assertApiError(await api('PUT', diagramRoute(drawing), {
    content: update.content, expectedRevision: saved.data.revision,
  }), 409, 'conflict');
  const read = await api('GET', diagramRoute(drawing));
  assert.equal(read.status, 200);
  assert.equal(read.data.content, external);
  assert.notEqual(read.data.revision, saved.data.revision);

  assertApiError(await api('POST', diagramsRoute, { ...proposed, relativePath: relativeNote }), 400, 'invalid_diagram_path');
  assertApiError(await api('PUT', diagramRoute(relativeNote), update), 400, 'invalid_diagram_path');
  await assertNote(relativeNote, noteContent);
  assert.equal(await readFile(fixturePath(relativeNote), 'utf8'), noteContent);
  const listedNotes = await api('GET', '/api/notes');
  assert.equal(listedNotes.status, 200);
  assert.deepEqual(listedNotes.data.notes.filter((note) => note.relativePath.startsWith(`${folder}/`))
    .map((note) => note.relativePath), [relativeNote]);
  assert.deepEqual((await readdir(fixturePath(folder))).sort(), ['Croquis.excalidraw', 'Schéma.drawio', 'Schéma.md']);
});

test('HTTP diagrams: stable errors, bounded UTF-8 and request body, no rejected files', { skip }, async () => {
  const folder = 'DiagramLimits';
  await mkdir(fixturePath(folder));
  const create = (name, content) => api('POST', diagramsRoute, { relativePath: `${folder}/${name}`, content });
  assertApiError(await create('Malformed.drawio', '<mxfile>'), 422, 'invalid_diagram_content');
  assertApiError(await create('WrongType.excalidraw', '{"type":"other","elements":[]}'), 422, 'invalid_diagram_content');
  assertApiError(await create('Absent/Diagram.drawio', drawioContent), 404, 'diagram_folder_not_found');
  assertApiError(await api('GET', diagramRoute(`${folder}/Missing.drawio`)), 404, 'diagram_not_found');
  assertApiError(await create('Trailing .drawio.', drawioContent), 400, 'invalid_diagram_path');
  for (const child of ['node_modules', 'target', 'Thumbs.db']) {
    await mkdir(fixturePath(`${folder}/${child}`));
    assertApiError(await create(`${child}/Private.drawio`, drawioContent), 400, 'invalid_diagram_path');
    assert.deepEqual(await readdir(fixturePath(`${folder}/${child}`)), []);
  }
  assertApiError(await api('PUT', diagramRoute(`${folder}/Missing.drawio`), { content: drawioContent }),
    422, 'invalid_diagram_request');

  const contentLimit = 2 * 1024 * 1024;
  const wrapper = '{"type":"excalidraw","elements":[],"qa":"';
  const prefixBytes = Buffer.byteLength(wrapper) + 2;
  const padding = 'é'.repeat(Math.floor((contentLimit - prefixBytes) / 2))
    + ' '.repeat((contentLimit - prefixBytes) % 2);
  const atLimit = `${wrapper}${padding}"}`;
  assert.equal(Buffer.byteLength(atLimit), contentLimit);
  assertApiError(await create('TooLarge.excalidraw', `${atLimit} `), 413, 'diagram_too_large');

  // End the request at the first rejected byte so the server can return 413
  // without closing the connection while the client is still uploading.
  const bodyLimit = 6 * (contentLimit + 4096) + 1024;
  const raw = JSON.stringify({ relativePath: `${folder}/Body.drawio`, content: drawioContent });
  assertApiError(await request('POST', diagramsRoute, raw.padEnd(bodyLimit + 1, ' '), TOKEN),
    413, 'diagram_body_too_large');
  assert.deepEqual((await readdir(fixturePath(folder))).sort(), ['Thumbs.db', 'node_modules', 'target']);
  const created = await create('AtLimit.excalidraw', atLimit);
  assert.equal(created.status, 201);
  assert.equal(Buffer.byteLength(created.data.content), contentLimit);
});

test('HTTP diagram catalog and deletion: Mermaid notes, references, expectedRoot and trash only', { skip }, async () => {
  const folder = 'DiagramView';
  await mkdir(fixturePath(folder));
  const drawing = `${folder}/Vue.drawio`;
  const mermaidNote = `${folder}/Flux.md`;
  assert.equal((await api('POST', diagramsRoute, { relativePath: drawing, content: drawioContent })).status, 201);
  await writeNew(mermaidNote, `# Flux\n\n\`\`\`mermaid\ngraph TD\n\`\`\`\n\n~~~mermaid\npie\n~~~\n\n![[${drawing}]]\n`);
  await writeNew(`${folder}/Vue.sidecar.md`, '```mermaid\ngraph TD\n```\n');
  const listed = await api('GET', diagramsRoute);
  assert.equal(listed.status, 200);
  const entries = Object.fromEntries(listed.data.filter((entry) => entry.relativePath.startsWith(`${folder}/`))
    .map((entry) => [entry.relativePath, entry]));
  assert.deepEqual(Object.keys(entries).sort(), [mermaidNote, drawing]);
  assert.equal(entries[drawing].referenceCount, 1);
  assert.deepEqual([entries[mermaidNote].kind, entries[mermaidNote].mermaidBlocks, entries[mermaidNote].mermaidLine],
    ['mermaid', 2, 3]);

  const route = (root) => `${diagramRoute(drawing)}?expectedRoot=${encodeURIComponent(root)}`;
  assert.equal((await api('DELETE', route(fixture.rootPath), undefined, false)).status, 401);
  assert.equal((await api('DELETE', diagramRoute(drawing))).status, 400);
  const moved = await api('DELETE', route(`${fixture.rootPath}-other`));
  assert.equal(moved.status, 409);
  assert.equal(moved.data.code, 'VAULT_CHANGED');
  assert.equal((await api('DELETE', `${diagramRoute(mermaidNote)}?expectedRoot=${encodeURIComponent(fixture.rootPath)}`)).status, 400);
  assert.equal(await readFile(fixturePath(drawing), 'utf8'), drawioContent);
  assert.equal((await api('DELETE', route(fixture.rootPath))).status, 204);
  assert.deepEqual((await readdir(fixturePath(folder))).sort(), ['Flux.md', 'Vue.sidecar.md']);
  assert.equal((await api('DELETE', route(fixture.rootPath))).status, 404);
  const after = await api('GET', diagramsRoute);
  assert.deepEqual(after.data.filter((entry) => entry.relativePath.startsWith(`${folder}/`)).map((entry) => entry.relativePath),
    [mermaidNote]);
});
