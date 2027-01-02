import test from 'node:test';
import assert from 'node:assert/strict';

test('attachment previews load binary data with a scoped Tauri call or authenticated fetch', async (t) => {
  const names = ['window', 'localStorage', 'fetch'];
  const originals = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const stub = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true });
  const path = 'Dossier/Bilan 2026.pdf';
  const fixture = new TextEncoder().encode('%PDF-1.7\n').buffer;
  const signal = new AbortController().signal;
  stub('window', {});
  stub('localStorage', { getItem: () => 'test-only' });
  stub('fetch', async (path, options) => {
    assert.equal(path, '/api/attachments/Dossier/Bilan%202026.pdf');
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.signal, signal);
    return new Response(fixture, { headers: { 'Content-Type': 'application/pdf' } });
  });
  const web = await import('../src/js/transport.js?attachment-web');
  assert.deepEqual(await web.readAttachment(path, '/fixture', signal), { type: 'application/pdf', bytes: fixture });

  let ipcData = fixture;
  stub('window', { __TAURI_INTERNALS__: {
    invoke: async (command, args) => {
      assert.equal(command, 'read_attachment_cmd');
      assert.deepEqual(args, { relativePath: path, expectedRoot: 'C:/Fixture' });
      return ipcData;
    },
  } });
  const tauri = await import('../src/js/transport.js?attachment-tauri');
  assert.deepEqual(await tauri.readAttachment(path, 'C:/Fixture', signal), { type: 'application/pdf', bytes: fixture });
  ipcData = [...new Uint8Array(fixture)];
  assert.deepEqual(await tauri.readAttachment(path, 'C:/Fixture', signal), { type: 'application/pdf', bytes: fixture });
});

test('reindexVault honors the IS_TAURI web contract without a real network call', async (t) => {
  const names = ['window', 'localStorage', 'fetch'];
  const originals = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  });

  const calls = [];
  Object.defineProperty(globalThis, 'fetch', {
    value: async (path, options) => {
      calls.push({ path, options });
      return { status: 200, ok: true, json: async () => ({ notesIndexed: 7 }) };
    },
    configurable: true,
  });

  const transport = await import(`../src/js/transport.js?contract=${Date.now()}`);
  assert.equal(transport.IS_TAURI, false);
  assert.deepEqual(await transport.reindexVault(), { notesIndexed: 7 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/reindex');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.body, '{}');
});

test('queryTasks posts the query to /api/tasks/query on the web contract', async (t) => {
  const names = ['window', 'localStorage', 'fetch'];
  const originals = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  });

  const calls = [];
  Object.defineProperty(globalThis, 'fetch', {
    value: async (path, options) => {
      calls.push({ path, options });
      return { status: 200, ok: true, json: async () => ({ total: 0, tasks: [] }) };
    },
    configurable: true,
  });

  const transport = await import(`../src/js/transport.js?tasks-contract=${Date.now()}`);
  const result = await transport.queryTasks('not done', 'C:/Vault');
  assert.deepEqual(result, { total: 0, tasks: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/tasks/query');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.body, JSON.stringify({ query: 'not done' }));
});

test('queryTasks surfaces code and line on invalid query errors', async (t) => {
  const names = ['window', 'localStorage', 'fetch'];
  const originals = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  });

  Object.defineProperty(globalThis, 'fetch', {
    value: async () => ({
      status: 400,
      ok: false,
      json: async () => ({
        error: 'Filtre non compris : "n\'importe quoi" (ligne 2)',
        code: 'invalid_task_query',
        line: 2,
      }),
    }),
    configurable: true,
  });

  const transport = await import(`../src/js/transport.js?tasks-error=${Date.now()}`);
  await assert.rejects(
    () => transport.queryTasks('not done\nn\'importe quoi'),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.code, 'invalid_task_query');
      assert.equal(error.line, 2);
      assert.match(error.message, /ligne 2/);
      return true;
    },
  );
});

test('Tauri saveNote sends the expected vault root with the save contract', async (t) => {
  const names = ['window', 'localStorage'];
  const originals = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  const calls = [];
  Object.defineProperty(globalThis, 'window', {
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (cmd, args) => {
          calls.push({ cmd, args });
          return { relativePath: 'A.md', content: '# A', modifiedAt: 'new' };
        },
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  });

  const transport = await import(`../src/js/transport.js?tauri=${Date.now()}`);
  assert.equal(transport.IS_TAURI, true);
  await transport.saveNote('A.md', '# A', 'old', 'C:/Vault', 'old-revision');
  assert.deepEqual(calls, [{
    cmd: 'save_note_cmd',
    args: {
      relativePath: 'A.md',
      content: '# A',
      expectedModifiedAt: 'old',
      expectedRoot: 'C:/Vault',
      expectedRevision: 'old-revision',
    },
  }]);
});

test('move and folder listing use the authenticated HTTP contract and guarded Tauri commands', async (t) => {
  const root = 'C:/Vault FR & EN';
  const body = { relativePath: 'Notes/L’été.md', folder: '', expectedRevision: 'snapshot' };
  const imageMove = { relativePath: 'Images/Étude.png', folder: 'Archive' };
  const folders = ['', 'Notes', 'Vide'];
  const moved = { note: { relativePath: 'L’été.md' }, bookmarks: [] };
  const fetchCalls = [];
  runtime(t, {}, async (path, options) => {
    fetchCalls.push({ path, options });
    return {
      ok: true, status: 200,
      json: async () => options.method === 'GET' ? folders
        : path.includes('/move-image?') ? { relativePath: 'Archive/Étude.png' } : moved,
    };
  });
  const web = await import('../src/js/transport.js?move-web');
  web.setWebToken('test-token');
  assert.deepEqual(await web.listFolders(root), folders);
  assert.deepEqual(await web.moveNote(body, root), moved);
  assert.deepEqual(await web.moveImage(imageMove, root), { relativePath: 'Archive/Étude.png' });
  const query = `?${new URLSearchParams({ expectedRoot: root })}`;
  assert.deepEqual(fetchCalls.map(({ path, options }) => [path, options.method, options.headers.Authorization]), [
    [`/api/vault/folders${query}`, 'GET', 'Bearer test-token'],
    [`/api/vault/move-note${query}`, 'POST', 'Bearer test-token'],
    [`/api/vault/move-image${query}`, 'POST', 'Bearer test-token'],
  ]);
  assert.equal(fetchCalls[0].options.cache, 'no-store');
  assert.deepEqual(JSON.parse(fetchCalls[1].options.body), body);
  assert.deepEqual(JSON.parse(fetchCalls[2].options.body), imageMove);
  await web.saveNote(body.relativePath, '# draft', 'stamp', root, body.expectedRevision);
  assert.deepEqual(JSON.parse(fetchCalls[3].options.body), {
    content: '# draft', expectedModifiedAt: 'stamp', expectedRoot: root, expectedRevision: 'snapshot',
  });

  const invokes = [];
  window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
    invokes.push([cmd, args]);
    return cmd === 'list_folders_cmd' ? folders
      : cmd === 'move_image_cmd' ? { relativePath: 'Archive/Étude.png' } : moved;
  } };
  const desktop = await import('../src/js/transport.js?move-tauri');
  assert.deepEqual(await desktop.listFolders(root), folders);
  assert.deepEqual(await desktop.moveNote(body, root), moved);
  assert.deepEqual(await desktop.moveImage(imageMove, root), { relativePath: 'Archive/Étude.png' });
  assert.deepEqual(invokes, [
    ['list_folders_cmd', { expectedRoot: root }],
    ['move_note_cmd', { request: body, expectedRoot: root }],
    ['move_image_cmd', { request: imageMove, expectedRoot: root }],
  ]);
});

test('createFolder returns a relative string and uses the guarded HTTP and Tauri contracts', async (t) => {
  const expectedRoot = 'C:/Fixture & été';
  const parent = 'Projets';
  const name = 'Été 2027';
  const relative = `${parent}/${name}`;
  let conflict = false;
  runtime(t, {}, async (path, options) => {
    assert.equal(path, `/api/vault/folders?${new URLSearchParams({ expectedRoot })}`);
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers.Authorization, 'Bearer folders-fixture');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(options.body), { parent, name });
    return conflict
      ? Response.json({ error: 'folder_exists', code: 'folder_exists' }, { status: 409 })
      : Response.json(relative, { status: 201 });
  });
  const web = await import('../src/js/transport.js?create-folder-web');
  web.setWebToken('folders-fixture');
  assert.equal(await web.createFolder(parent, name, expectedRoot), relative);
  conflict = true;
  await assert.rejects(() => web.createFolder(parent, name, expectedRoot), {
    status: 409, code: 'folder_exists',
  });

  window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
    assert.equal(command, 'create_folder_cmd');
    assert.deepEqual(args, { parent, name, expectedRoot });
    return relative;
  } };
  const desktop = await import('../src/js/transport.js?create-folder-tauri');
  assert.equal(await desktop.createFolder(parent, name, expectedRoot), relative);
});

test('diagram catalog and deletion keep both contracts; reveal is a desktop command', async (t) => {
  const expectedRoot = 'C:/Fixture été & #';
  const relative = 'Plans/Schéma #1.drawio.svg';
  const catalog = [{ relativePath: relative, kind: 'drawioSvg', modifiedAt: '2026-02-01T00:00:00.000Z', referenceCount: 2 }];
  const calls = [];
  runtime(t, {}, async (path, options) => {
    calls.push([path, options.method, options.headers.Authorization]);
    return options.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(catalog);
  });
  const web = await import('../src/js/transport.js?diagram-view-web');
  web.setWebToken('diagram-fixture');
  assert.deepEqual(await web.listDiagrams(expectedRoot), catalog);
  await web.deleteDiagram(relative, expectedRoot);
  assert.deepEqual(calls.at(-1), [
    `/api/diagrams/Plans/Sch%C3%A9ma%20%231.drawio.svg?expectedRoot=${encodeURIComponent(expectedRoot)}`,
    'DELETE', 'Bearer diagram-fixture',
  ]);

  const invokes = [];
  window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
    invokes.push([command, args]);
    return command === 'list_diagrams_cmd' ? catalog : null;
  } };
  const desktop = await import('../src/js/transport.js?diagram-view-tauri');
  assert.deepEqual(await desktop.listDiagrams(expectedRoot), catalog);
  await desktop.deleteDiagram(relative, expectedRoot);
  await desktop.revealDiagram(relative, expectedRoot);
  assert.deepEqual(invokes.slice(1), [
    ['delete_diagram_cmd', { relativePath: relative, expectedRoot }],
    ['reveal_diagram_cmd', { relativePath: relative, expectedRoot }],
  ]);
});

test('dashboard catalog uses the active root on both transports', async (t) => {
  const expectedRoot = 'C:/Fixture été & espace';
  const catalog = {
    folders: ['', 'Empty'],
    files: [{
      relativePath: 'Notes.md', name: 'Notes.md', kind: 'note', sizeBytes: 64,
      modifiedAt: '2026-12-30T00:00:00.000Z', createdAt: null,
      tags: ['top'], properties: { rank: 3 }, incoming: 1, outgoing: 2,
    }],
  };
  runtime(t, {}, async (path, options) => {
    assert.equal(path, `/api/dashboard?${new URLSearchParams({ expectedRoot })}`);
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'Bearer dashboard-fixture');
    assert.equal(options.cache, 'no-store');
    return Response.json(catalog);
  });
  const web = await import('../src/js/transport.js?dashboard-web');
  web.setWebToken('dashboard-fixture');
  assert.deepEqual(await web.listDashboard(expectedRoot), catalog);

  window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
    assert.equal(command, 'list_dashboard_cmd');
    assert.deepEqual(args, { expectedRoot });
    return catalog;
  } };
  const desktop = await import('../src/js/transport.js?dashboard-tauri');
  assert.deepEqual(await desktop.listDashboard(expectedRoot), catalog);
});

test('Tauri queryTasks invokes query_tasks_cmd with the vault root', async (t) => {
  const calls = [];
  runtime(t, {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => {
        calls.push({ cmd, args });
        return { total: 1, tasks: [], groups: [] };
      },
    },
  });
  const transport = await import(`../src/js/transport.js?tauri-tasks=${Date.now()}`);
  assert.equal(transport.IS_TAURI, true);
  const query = 'group by path\nnot done';
  await transport.queryTasks(query, 'C:/Vault');
  assert.deepEqual(calls, [{
    cmd: 'query_tasks_cmd',
    args: { query, expectedRoot: 'C:/Vault' },
  }]);
});

function runtime(t, window, fetch) {
  for (const [name, value] of Object.entries({
    window, fetch, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
}

test('index status and explicit reindex guard the active vault over both transports', async (t) => {
  const expectedRoot = 'C:\\Test & été\\#coffre';
  const status = { state: 'unavailable' };
  const done = { notesIndexed: 0 };
  const calls = [];
  runtime(t, {}, async (path, options) => {
    calls.push({ path, options });
    return Response.json(options.method === 'GET' ? status : done);
  });
  const web = await import('../src/js/transport.js?index-status-web');
  web.setWebToken('index-fixture');
  assert.deepEqual(await web.getIndexStatus(expectedRoot), status);
  assert.deepEqual(await web.reindexVault(expectedRoot), done);
  assert.equal(calls.length, 2);
  for (const { options } of calls) {
    assert.equal(options.headers.Authorization, 'Bearer index-fixture');
    assert.equal(options.headers.Accept, 'application/json');
  }
  const query = new URLSearchParams({ expectedRoot });
  assert.deepEqual(calls.map(({ path, options }) => [path, options.method, options.body]), [
    [`/api/index/status?${query}`, 'GET', undefined], ['/api/reindex', 'POST', JSON.stringify({ expectedRoot })],
  ]);
  assert.equal(calls[0].options.cache, 'no-store');

  const invokes = [];
  window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
    invokes.push([command, args]);
    return command === 'get_index_status_cmd' ? status : done;
  } };
  const desktop = await import('../src/js/transport.js?index-status-tauri');
  assert.deepEqual(await desktop.getIndexStatus(expectedRoot), status);
  assert.deepEqual(await desktop.reindexVault(expectedRoot), done);
  assert.deepEqual(invokes, [
    ['get_index_status_cmd', { expectedRoot }], ['reindex_vault_cmd', { expectedRoot }],
  ]);
  assert.equal(calls.length, 2);
});

test('web render preserves its HTML contract with optional sourcePath and backlinks encode the target', async (t) => {
  const calls = [];
  runtime(t, {}, async (path, options) => {
    calls.push({ path, options });
    const result = path === '/api/render' ? { html: '<p>ok</p>' } : [{ source: 'B.md', line: 2 }];
    return { status: 200, ok: true, json: async () => result };
  });
  const transport = await import('../src/js/transport.js?v2-render-web');
  transport.setWebToken('fixture-token');
  assert.equal(await transport.renderMarkdown('![[B]]', 'a/A.md', '/ignored'), '<p>ok</p>');
  assert.equal(await transport.renderMarkdown('unscoped'), '<p>ok</p>');
  assert.deepEqual(await transport.getBacklinks('a/À & B.md', '/ignored'), [{ source: 'B.md', line: 2 }]);
  assert.equal(calls[0].path, '/api/render');
  assert.deepEqual(JSON.parse(calls[0].options.body), { content: '![[B]]', sourcePath: 'a/A.md' });
  assert.deepEqual(JSON.parse(calls[1].options.body), { content: 'unscoped' });
  const backlinks = new URL(calls[2].path, 'http://localhost');
  assert.equal(backlinks.pathname, '/api/links/backlinks');
  assert.equal(backlinks.searchParams.get('target'), 'a/À & B.md');
  assert.equal(calls[2].options.method, 'GET');
  assert.equal(calls[2].options.headers.Authorization, 'Bearer fixture-token');
});

test('watch polling resyncs after reconnecting with a valid cursor and aborts in flight', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const calls = [];
  const events = [{ kind: 'update', path: 'A.md', rootPath: '/test' }];
  const controller = new AbortController();
  t.after(() => controller.abort());
  runtime(t, {}, async (path, options) => {
    calls.push({ path, options });
    if (calls.length === 2) throw new Error('offline');
    if (calls.length >= 4) {
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    const data = calls.length === 1 ? { cursor: 4, events: [] } : { cursor: 7, events };
    return { status: 200, ok: true, json: async () => data };
  });
  const transport = await import('../src/js/transport.js?v2-watch-web');
  transport.setWebToken('fixture-token');
  const batches = [];
  transport.subscribeVaultEvents((batch) => batches.push(batch), controller.signal);
  const settle = () => new Promise(setImmediate);
  await settle();
  assert.equal(calls[0].path, '/api/vault/events');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-token');
  assert.equal(calls[0].options.cache, 'no-store');
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(warn.mock.callCount(), 1);
  t.mock.timers.tick(1999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(calls.map((call) => call.path), [
    '/api/vault/events', '/api/vault/events?since=4', '/api/vault/events?since=4',
  ]);
  assert.deepEqual(batches, [{ events: [], resync: true }, { events, resync: true }]);
  t.mock.timers.tick(1000);
  assert.equal(calls[3].path, '/api/vault/events?since=7');
  controller.abort();
  assert.equal(calls[3].options.signal.aborted, true);
  await settle();
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 4);
  assert.equal(warn.mock.callCount(), 1);
});

test('watch polling backs off if the timeout fires while reading the JSON body', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const controller = new AbortController();
  t.after(() => controller.abort());
  const paths = [];
  runtime(t, {}, async (path, { signal }) => {
    paths.push(path);
    return {
      status: 200, ok: true,
      json: async () => paths.length === 2
        ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
        : { cursor: 9, events: [] },
    };
  });
  const { subscribeVaultEvents } = await import('../src/js/transport.js?watch-body-timeout');
  const received = [];
  subscribeVaultEvents((batch) => received.push(batch), controller.signal);
  const settle = () => new Promise(setImmediate);
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(received, [{ events: [], resync: true }]);
  t.mock.timers.tick(1999);
  assert.equal(paths.length, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(paths, ['/api/vault/events', '/api/vault/events?since=9', '/api/vault/events?since=9']);
  assert.deepEqual(received.at(-1), { events: [], resync: true });
  assert.equal(received.length, 2);
});

test('only the current polling session reports access rejection, with status preserved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  const controller = new AbortController();
  t.after(() => controller.abort());
  const pending = [];
  runtime(t, {}, () => new Promise((resolve) => pending.push(resolve)));
  const transport = await import('../src/js/transport.js?watch-auth');
  transport.setWebToken('fixture-token');
  const failures = [];
  const batches = [];
  transport.subscribeVaultEvents((batch) => batches.push(batch), controller.signal, {
    onError: (error) => failures.push(error.status),
  });
  const settle = () => new Promise(setImmediate);
  const reject = (status) => ({ status, ok: false, json: async () => ({ error: 'fixture refusal' }) });
  pending[0](reject(401));
  await settle();
  assert.deepEqual(failures, [401]);
  t.mock.timers.tick(2000);
  pending[1]({ status: 200, ok: true, json: async () => ({ cursor: 1, events: [] }) });
  await settle();
  assert.deepEqual(batches, [{ events: [], resync: true }]);
  t.mock.timers.tick(1000);
  pending[2]({ status: 200, ok: true, json: async () => ({ cursor: 1, events: [] }) });
  await settle();
  assert.deepEqual(batches.at(-1), { events: [], resync: false });
  t.mock.timers.tick(1000);
  transport.setWebToken('replacement-fixture-token');
  pending[3](reject(403));
  await settle();
  t.mock.timers.tick(60_000);
  assert.deepEqual(failures, [401]);
  assert.equal(pending.length, 4);
});

test('Tauri uses the scoped embed/backlink and native menu command contracts', async (t) => {
  const calls = [];
  const handlers = [];
  runtime(t, {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => { calls.push([cmd, args]); return 1; },
      transformCallback: (handler) => handlers.push(handler),
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  });
  const transport = await import('../src/js/transport.js?v2-desktop');
  await transport.renderMarkdown('![[B]]', 'A.md', 'C:/Test');
  await transport.getBacklinks('A.md', 'C:/Test');
  await transport.setMenuState('en', 'live');
  await transport.quitApp();
  assert.deepEqual(calls.splice(0), [
    ['render_markdown_cmd', { content: '![[B]]', sourcePath: 'A.md', expectedRoot: 'C:/Test' }],
    ['get_backlinks_cmd', { target: 'A.md', expectedRoot: 'C:/Test' }],
    ['set_menu_state_cmd', { language: 'en', mode: 'live' }],
    ['quit_app_cmd', {}],
  ]);
  const controller = new AbortController();
  const received = [];
  await transport.subscribeMenuActions((action) => received.push(action), controller.signal);
  await transport.subscribeVaultEvents((batch) => received.push(batch), controller.signal);
  const event = { kind: 'delete', path: 'A.md', rootPath: 'C:/Test' };
  handlers[0]({ payload: 'mode-split' });
  handlers[1]({ payload: event });
  controller.abort();
  handlers[0]({ payload: 'quit' });
  assert.deepEqual(received, [{ resync: true }, 'mode-split', { events: [event] }]);
  assert.deepEqual(calls.map(([cmd, args]) => [cmd, args.event]), [
    ['plugin:event|listen', 'menu://action'],
    ['plugin:event|listen', 'vault://event'],
    ['plugin:event|unlisten', 'menu://action'],
    ['plugin:event|unlisten', 'vault://event'],
  ]);
});

test('tag tree uses GET /api/tags, GET+PUT /api/tag-tree and guarded Tauri commands', async (t) => {
  const root = 'C:/Vault Tags';
  const tags = [{ tag: 'orga', count: 2 }];
  const resolved = { version: 1, nodes: [] };
  const config = { version: 1, nodes: [{ id: 'orga', label: 'Orga', tag: 'orga', children: [] }] };
  const fetchCalls = [];
  runtime(t, {}, async (path, options) => {
    fetchCalls.push({ path, options });
    if (options.method === 'PUT' && JSON.parse(options.body).version !== 1) {
      return { ok: false, status: 400, json: async () => ({ error: 'invalid_tag_tree', code: 'invalid_tag_tree' }) };
    }
    return { ok: true, status: 200, json: async () => (path === '/api/tags' ? tags : resolved) };
  });
  const web = await import('../src/js/transport.js?tag-tree-web');
  web.setWebToken('tag-token');
  assert.deepEqual(await web.listTags(root), tags);
  assert.deepEqual(await web.getTagTree(root), resolved);
  assert.deepEqual(await web.saveTagTree(config, root), resolved);
  await assert.rejects(web.saveTagTree({ version: 9, nodes: [] }, root), (error) => {
    assert.equal(error.code, 'invalid_tag_tree');
    assert.equal(error.status, 400);
    return true;
  });
  assert.deepEqual(fetchCalls.map(({ path, options }) => [path, options.method, options.headers.Authorization]), [
    ['/api/tags', 'GET', 'Bearer tag-token'],
    ['/api/tag-tree', 'GET', 'Bearer tag-token'],
    ['/api/tag-tree', 'PUT', 'Bearer tag-token'],
    ['/api/tag-tree', 'PUT', 'Bearer tag-token'],
  ]);
  assert.deepEqual(JSON.parse(fetchCalls[2].options.body), config);

  const invokes = [];
  window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
    invokes.push([cmd, args]);
    return cmd === 'list_tags_cmd' ? tags : resolved;
  } };
  const desktop = await import('../src/js/transport.js?tag-tree-tauri');
  assert.deepEqual(await desktop.listTags(root), tags);
  assert.deepEqual(await desktop.getTagTree(root), resolved);
  assert.deepEqual(await desktop.saveTagTree(config, root), resolved);
  assert.deepEqual(invokes, [
    ['list_tags_cmd', { expectedRoot: root }],
    ['get_tag_tree_cmd', { expectedRoot: root }],
    ['save_tag_tree_cmd', { tree: config, expectedRoot: root }],
  ]);
});

test('gallery listing uses GET /api/gallery and the scoped Tauri command', async (t) => {
  const root = 'C:/Vault FR & EN';
  const images = [{ relativePath: 'Images FR/a.png', name: 'a.png' }];
  const fetchCalls = [];
  runtime(t, {}, async (path, options) => {
    fetchCalls.push({ path, options });
    return { ok: true, status: 200, json: async () => images };
  });
  const web = await import('../src/js/transport.js?gallery-web');
  web.setWebToken('test-token');
  assert.deepEqual(await web.listGalleryImages('Images FR', root), images);
  assert.deepEqual(await web.listGalleryImages('', ''), images);
  assert.deepEqual(fetchCalls.map(({ path, options }) => [path, options.method, options.cache, options.headers.Authorization]), [
    [`/api/gallery?${new URLSearchParams({ folder: 'Images FR', expectedRoot: root })}`, 'GET', 'no-store', 'Bearer test-token'],
    ['/api/gallery?folder=', 'GET', 'no-store', 'Bearer test-token'],
  ]);

  const invokes = [];
  window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => { invokes.push([cmd, args]); return images; } };
  const desktop = await import('../src/js/transport.js?gallery-tauri');
  assert.deepEqual(await desktop.listGalleryImages('Images FR', root), images);
  assert.deepEqual(invokes, [['list_gallery_images_cmd', { folder: 'Images FR', expectedRoot: root }]]);
});
test('outgoing links, unlinked mentions and link mention keep both transport contracts', async (t) => {
  const calls = [];
  runtime(t, {}, async (path, options) => {
    calls.push({ path, options });
    return { status: 200, ok: true, json: async () => ({}) };
  });
  const web = await import('../src/js/transport.js?links-web');
  const request = { source: 'B.md', target: 'a/À.md', line: 2, column: 3, text: 'à', expectedRevision: 'r1' };
  await web.getOutgoingLinks('a/À & B.md', '/root');
  await web.getUnlinkedMentions('a/À.md', '/root');
  await web.linkMention(request, '/root');
  const outgoing = new URL(calls[0].path, 'http://localhost');
  assert.equal(outgoing.pathname, '/api/links/outgoing');
  assert.equal(outgoing.searchParams.get('source'), 'a/À & B.md');
  assert.equal(calls[0].options.cache, 'no-store');
  const mentions = new URL(calls[1].path, 'http://localhost');
  assert.equal(mentions.pathname, '/api/links/mentions');
  assert.equal(mentions.searchParams.get('target'), 'a/À.md');
  assert.equal(calls[1].options.cache, 'no-store');
  assert.equal(calls[2].path, '/api/links/mentions/link');
  assert.equal(calls[2].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[2].options.body), { ...request, expectedRoot: '/root' });
});

test('Tauri link pane commands pass the expected root', async (t) => {
  const calls = [];
  runtime(t, {
    __TAURI_INTERNALS__: { invoke: async (cmd, args) => { calls.push([cmd, args]); return 1; } },
  });
  const desktop = await import('../src/js/transport.js?links-desktop');
  const request = { source: 'B.md', target: 'A.md', line: 1, column: 0, text: 'A', expectedRevision: 'r' };
  await desktop.getOutgoingLinks('A.md', 'C:/Test');
  await desktop.getUnlinkedMentions('A.md', 'C:/Test');
  await desktop.linkMention(request, 'C:/Test');
  assert.deepEqual(calls, [
    ['get_outgoing_links_cmd', { source: 'A.md', expectedRoot: 'C:/Test' }],
    ['get_unlinked_mentions_cmd', { target: 'A.md', expectedRoot: 'C:/Test' }],
    ['link_mention_cmd', { request, expectedRoot: 'C:/Test' }],
  ]);
});

test('OCR status is read-only on both transports', async (t) => {
  const status = { engine: 'none', languages: [], maxFileMb: 25, reason: 'ocr_unsupported_platform' };
  const calls = [];
  runtime(t, {}, async (path, options) => {
    calls.push({ path, options });
    return { ok: true, status: 200, json: async () => status };
  });
  const web = await import('../src/js/transport.js?ocr-web');
  web.setWebToken('test-token');
  assert.deepEqual(await web.getOcrStatus(), status);
  assert.deepEqual(calls.map(({ path, options }) => [path, options.method, options.headers.Authorization]), [
    ['/api/ocr/status', 'GET', 'Bearer test-token'],
  ]);
  assert.equal(web.saveOcrSettings, undefined, 'no OCR settings write command');

  const invokes = [];
  window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => { invokes.push([cmd, args]); return status; } };
  const desktop = await import('../src/js/transport.js?ocr-tauri');
  assert.deepEqual(await desktop.getOcrStatus(), status);
  assert.deepEqual(invokes, [['get_ocr_status_cmd', {}]]);
});
