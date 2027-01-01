import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { scannedPdf, tdwiGray, tdwiPng, textPdf, writeOcrFixtures } from '../scripts/ocr-fixtures.mjs';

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
  const script = resolve('scripts/download-ocr-models.mjs');
  const target = join(vault, 'models');

  const missingVault = spawnSync(process.execPath, [script, '--target', target], { encoding: 'utf8' });
  assert.equal(missingVault.status, 2);
  assert.match(missingVault.stderr, /--vault/);

  const insideVault = spawnSync(process.execPath, [
    script, '--target', target, '--vault', vault,
  ], { encoding: 'utf8' });
  assert.equal(insideVault.status, 1);
  assert.match(insideVault.stderr, /vault indiqué/);
  await assert.rejects(stat(target), { code: 'ENOENT' });
});
