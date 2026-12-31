import test from 'node:test';
import assert from 'node:assert/strict';
import { absoluteVaultPath, copyText } from '../src/js/filePath.js';

test('absolute path follows the vault root separator style', () => {
  assert.equal(absoluteVaultPath('D:\\Notes\\Vault', 'Projets/Plan B.md'), 'D:\\Notes\\Vault\\Projets\\Plan B.md');
  assert.equal(absoluteVaultPath('\\\\?\\D:\\Vault\\', 'A.md'), 'D:\\Vault\\A.md');
  assert.equal(absoluteVaultPath('\\\\nas\\share\\vault', 'A/B.png'), '\\\\nas\\share\\vault\\A\\B.png');
  assert.equal(absoluteVaultPath('/home/me/vault/', 'Dossier'), '/home/me/vault/Dossier');
  assert.equal(absoluteVaultPath('D:\\Vault', ''), 'D:\\Vault');
  assert.equal(absoluteVaultPath('', 'A.md'), '');
});

test('copyText falls back to execCommand when the async clipboard is refused', async () => {
  const copied = [];
  const body = { append: (node) => { node.remove = () => {}; } };
  const doc = {
    body,
    createElement: () => ({ setAttribute() {}, style: {}, select() {}, value: '' }),
    execCommand: (command) => { copied.push(command); return true; },
  };
  const refused = { clipboard: { writeText: () => Promise.reject(new Error('insecure')) } };
  assert.equal(await copyText('A.md', { navigator: refused, document: doc }), true);
  assert.deepEqual(copied, ['copy']);
  const written = [];
  const ok = { clipboard: { writeText: async (text) => { written.push(text); } } };
  assert.equal(await copyText('B.md', { navigator: ok, document: doc }), true);
  assert.deepEqual(written, ['B.md']);
  assert.equal(await copyText('C.md', { navigator: {}, document: null }), false);
});
