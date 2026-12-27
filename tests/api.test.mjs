import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.LGO_SIDIAN_TEST_URL || '';
const TOKEN = process.env.LGO_SIDIAN_TEST_TOKEN || '';

async function api(method, path, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('HTTP API TNR: health, CRUD, atomic conflict, render and trash deletion', {
  skip: !BASE ? 'Set LGO_SIDIAN_TEST_URL=http://localhost:3038 to run the Docker API TNR' : false,
}, async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.equal(health.data.service, 'lgo-sidian');

  const title = `TNR_${Date.now()}`;
  const created = await api('POST', '/api/notes', { title, folder: null });
  assert.equal(created.status, 201);
  const rel = created.data.relativePath;
  const stamp = created.data.modifiedAt;
  assert.equal(rel, `${title}.md`);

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

test('HTTP API TNR: bookmarks list, toggle and cleanup on delete', {
  skip: !BASE ? 'Set LGO_SIDIAN_TEST_URL=http://localhost:3038 to run the Docker API TNR' : false,
}, async () => {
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

test('HTTP API TNR: tasks queries with grouping, errors and CRUD refresh', {
  skip: !BASE ? 'Set LGO_SIDIAN_TEST_URL=http://localhost:3038 to run the Docker API TNR' : false,
}, async () => {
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
