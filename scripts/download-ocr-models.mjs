#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = [
  {
    name: 'det.onnx',
    url: 'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/inference.onnx',
    sha256: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
    maxBytes: 16 * 1024 * 1024,
  },
  {
    name: 'rec.onnx',
    url: 'https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/inference.onnx',
    sha256: '7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498',
    maxBytes: 32 * 1024 * 1024,
  },
  {
    name: 'rec-inference.yml',
    url: 'https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/inference.yml',
    sha256: '0bbe984570f597af3638e50bdf2e8276f3ab26a61966096538b3b0d1849f5c84',
    maxBytes: 64 * 1024,
  },
];

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function realpathWithoutCreating(argument) {
  const target = path.resolve(argument);
  const missing = [];
  let ancestor = target;
  for (;;) {
    try {
      const realAncestor = await realpath(ancestor);
      return path.join(realAncestor, ...missing.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      try {
        await lstat(ancestor);
      } catch (lstatError) {
        if (lstatError.code !== 'ENOENT' && lstatError.code !== 'ENOTDIR') throw lstatError;
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw new Error('Impossible de canonicaliser le dossier modèles.');
        missing.push(path.basename(ancestor));
        ancestor = parent;
        continue;
      }
      // L'ancêtre existe mais ne se résout pas : notamment un lien pendant.
      throw error;
    }
  }
}

function assertOutsideModelAreas(repo, realVault, realTarget) {
  if (isWithin(repo, realTarget)) {
    throw new Error('Le dossier modèles doit se trouver hors du dépôt.');
  }
  if (isWithin(realVault, realTarget)) {
    throw new Error('Le dossier modèles ne peut pas se trouver dans le vault indiqué.');
  }
}

async function targetDirectory(argument, vaultArgument) {
  if (!argument || !path.isAbsolute(argument) || !vaultArgument || !path.isAbsolute(vaultArgument)) {
    throw new Error('Fournir --target et --vault avec des chemins absolus.');
  }
  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
  const repo = await realpath(path.resolve(scriptDirectory, '..'));
  const realVault = await realpath(vaultArgument);
  const target = path.resolve(argument);
  const canonicalTarget = await realpathWithoutCreating(target);
  assertOutsideModelAreas(repo, realVault, canonicalTarget);
  await mkdir(target, { recursive: true });
  const realTarget = await realpath(target);
  assertOutsideModelAreas(repo, realVault, realTarget);
  return realTarget;
}

async function acquire(directory, asset) {
  const destination = path.join(directory, asset.name);
  try {
    const existing = await readFile(destination);
    const digest = createHash('sha256').update(existing).digest('hex');
    if (digest === asset.sha256) {
      console.log(`${asset.name}: déjà présent et SHA-256 vérifié`);
      return;
    }
    throw new Error(`${asset.name} existe mais son SHA-256 ne correspond pas; fichier conservé.`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const response = await fetch(asset.url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${asset.name}: téléchargement HTTP ${response.status}`);
  if (!response.body) throw new Error(`${asset.name}: réponse vide`);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > asset.maxBytes) {
      await reader.cancel();
      throw new Error(`${asset.name}: dépasse la limite de téléchargement.`);
    }
    chunks.push(Buffer.from(value));
  }
  const bytes = Buffer.concat(chunks, received);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== asset.sha256) {
    throw new Error(`${asset.name}: SHA-256 incorrect; aucun fichier installé.`);
  }

  const temporary = path.join(directory, `.${asset.name}.${randomUUID()}.part`);
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`${asset.name}: téléchargé, SHA-256 vérifié (${digest})`);
}

async function main() {
  const args = process.argv.slice(2);
  const targetIndex = args.indexOf('--target');
  const vaultIndex = args.indexOf('--vault');
  if (args.length !== 4 || targetIndex < 0 || vaultIndex < 0 || targetIndex === vaultIndex) {
    console.error('Usage: node scripts/download-ocr-models.mjs --target <chemin-absolu-hors-vault> --vault <racine-vault-absolue>');
    process.exitCode = 2;
    return;
  }
  const directory = await targetDirectory(args[targetIndex + 1], args[vaultIndex + 1]);
  for (const asset of assets) await acquire(directory, asset);
  console.log(`Bundle PP-OCRv5 prêt dans le dossier demandé.`);
}

main().catch((error) => {
  console.error(`Acquisition OCR interrompue: ${error.message}`);
  process.exitCode = 1;
});
