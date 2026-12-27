import test from 'node:test';
import assert from 'node:assert/strict';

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
  await transport.saveNote('A.md', '# A', 'old', 'C:/Vault');
  assert.deepEqual(calls, [{
    cmd: 'save_note_cmd',
    args: {
      relativePath: 'A.md',
      content: '# A',
      expectedModifiedAt: 'old',
      expectedRoot: 'C:/Vault',
    },
  }]);
});

test('Tauri queryTasks invokes query_tasks_cmd with the vault root', async (t) => {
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
          return { total: 1, tasks: [], groups: [] };
        },
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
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
