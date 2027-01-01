import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { scannedPdf, tdwiGray, tdwiPng, textPdf, writeOcrFixtures } from '../scripts/ocr-fixtures.mjs';

const acquisitionScript = resolve('scripts/download-ocr-models.mjs');

function runAcquisition(target, vault, script = acquisitionScript) {
  return spawnSync(process.execPath, [script, '--target', target, '--vault', vault], { encoding: 'utf8' });
}

async function assertMissing(path) {
  await assert.rejects(stat(path), { code: 'ENOENT' });
}

function windowsPathAlias(path, extended) {
  if (extended) {
    if (path.startsWith('\\\\?\\')) return path;
    if (path.startsWith('\\\\')) return `\\\\?\\UNC\\${path.slice(2)}`;
    return `\\\\?\\${path}`;
  }
  const result = spawnSync('cmd.exe', [
    '/d', '/s', '/c', `for %I in (${JSON.stringify(path)}) do @echo %~sI`,
  ], { encoding: 'utf8', windowsVerbatimArguments: true });
  assert.equal(result.status, 0, result.stderr);
  const alias = result.stdout.trim();
  return alias && alias !== path ? alias : null;
}

test('generated OCR fixtures are valid PNG/PDF files written only to the given temp directory', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lgo-sidian-ocr-fixtures-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const names = writeOcrFixtures(directory);
  assert.deepEqual(names, ['ocr-fixture-text.pdf', 'ocr-fixture-scan.pdf', 'ocr-fixture-tdwi.png']);
  assert.throws(() => writeOcrFixtures(directory), /EEXIST/, 'never overwrites an existing file');

  const png = await readFile(join(directory, 'ocr-fixture-tdwi.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { width, height, pixels } = tdwiGray();
  assert.equal(png.readUInt32BE(16), width);
  assert.equal(png.readUInt32BE(20), height);
  assert.ok(width * height >= 200 * 200, 'large enough to be OCR-ed as a scanned page');
  assert.ok(pixels.includes(0) && pixels.includes(255));
  assert.deepEqual(tdwiPng(), png);

  const text = textPdf(['One', 'Keynote TDWI']).toString('latin1');
  assert.match(text, /\/Count 2/);
  assert.match(text, /\(Keynote TDWI\) Tj/);
  const xref = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.ok(text.startsWith('xref', xref));

  const scan = scannedPdf();
  const raw = scan.toString('latin1');
  assert.doesNotMatch(raw, /Tj/, 'the scanned page has no text layer');
  const start = raw.indexOf('stream\n', raw.indexOf('/Subtype /Image')) + 'stream\n'.length;
  const end = raw.indexOf('\nendstream', start);
  assert.deepEqual(inflateSync(scan.subarray(start, end)), pixels);
});

test('OCR model acquisition requires the vault root and refuses model output inside it', async (t) => {
  const vault = await mkdtemp(join(tmpdir(), 'lgo-sidian-ocr-vault-'));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const target = join(vault, 'models');

  const missingVault = spawnSync(process.execPath, [acquisitionScript, '--target', target], { encoding: 'utf8' });
  assert.equal(missingVault.status, 2);
  assert.match(missingVault.stderr, /--vault/);

  const insideVault = runAcquisition(target, vault);
  assert.equal(insideVault.status, 1);
  assert.match(insideVault.stderr, /vault indiqué/);
  await assertMissing(target);
});

test('OCR model acquisition compares Windows path aliases before creating the target', {
  skip: process.platform !== 'win32',
}, async (t) => {
  for (const extended of [false, true]) {
    const vault = await mkdtemp(join(tmpdir(), 'lgo-sidian-ocr-windows-path-alias-'));
    t.after(() => rm(vault, { recursive: true, force: true }));
    const aliasedVault = windowsPathAlias(vault, extended);
    if (!aliasedVault) {
      t.diagnostic('8.3 aliases are disabled; the extended-path case remains enabled');
      continue;
    }
    const target = join(aliasedVault, 'models');

    const result = runAcquisition(target, aliasedVault);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /vault indiqué/);
    await assertMissing(target);
  }
});

test('OCR model acquisition refuses output inside its repository without creating it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lgo-sidian-ocr-repository-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = join(root, 'repository');
  const vault = join(root, 'vault');
  const script = join(repository, 'scripts', 'download-ocr-models.mjs');
  await mkdir(join(repository, 'scripts'), { recursive: true });
  await mkdir(vault);
  await copyFile(acquisitionScript, script);
  const target = join(repository, 'nested', 'models');

  const result = runAcquisition(target, vault, script);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /hors du dépôt/);
  await assertMissing(target);
  await assertMissing(join(repository, 'nested'));
});

test('OCR model acquisition resolves links to missing and existing targets before mkdir', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lgo-sidian-ocr-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vault = join(root, 'vault');
  const outside = join(root, 'outside');
  await mkdir(vault);
  await mkdir(outside);

  for (const existingTarget of [false, true]) {
    const name = existingTarget ? 'existing' : 'missing';
    const link = join(outside, `${name}-vault-link`);
    const forbiddenTarget = join(vault, name, 'models');
    const target = join(link, name, 'models');
    await symlink(vault, link, process.platform === 'win32' ? 'junction' : 'dir');
    if (existingTarget) {
      await mkdir(forbiddenTarget, { recursive: true });
      await writeFile(join(forbiddenTarget, 'sentinel.txt'), 'unchanged');
    }

    const result = runAcquisition(target, vault);
    assert.equal(result.status, 1, `${name} target must be refused before acquisition`);
    assert.match(result.stderr, /vault indiqué/);
    if (existingTarget) {
      assert.equal(await readFile(join(forbiddenTarget, 'sentinel.txt'), 'utf8'), 'unchanged');
      assert.deepEqual(await readdir(forbiddenTarget), ['sentinel.txt']);
    } else {
      await assertMissing(forbiddenTarget);
      await assertMissing(join(vault, name));
    }
  }
});
