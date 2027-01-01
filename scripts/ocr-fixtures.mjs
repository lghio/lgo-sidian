#!/usr/bin/env node
// Fixtures PDF/OCR générées (jamais de contenu utilisateur) : un PDF texte de
// deux pages avec « TDWI » en page 2, un PDF « scanné » (page image sans texte)
// et une image PNG contenant « TDWI » en glyphes blocs (cas OCR).
//
// Usage : node scripts/ocr-fixtures.mjs <dossier-de-sortie>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const GLYPHS = [
  ['11111', '00100', '00100', '00100', '00100', '00100', '00100'], // T
  ['11100', '10010', '10001', '10001', '10001', '10010', '11100'], // D
  ['10001', '10001', '10001', '10101', '10101', '10101', '01010'], // W
  ['01110', '00100', '00100', '00100', '00100', '00100', '01110'], // I
];

/** Image en niveaux de gris (0 = encre) : `{ width, height, pixels }`. */
export function tdwiGray(scale = 12) {
  const margin = 4 * scale;
  const width = (GLYPHS.length * 6 - 1) * scale + 2 * margin;
  const height = 7 * scale + 2 * margin;
  const pixels = Buffer.alloc(width * height, 255);
  for (let y = margin; y < margin + 7 * scale; y += 1) {
    for (let x = margin; x < width - margin; x += 1) {
      const col = Math.floor((x - margin) / scale);
      const row = Math.floor((y - margin) / scale);
      const glyph = GLYPHS[Math.floor(col / 6)];
      if (glyph && col % 6 < 5 && glyph[row][col % 6] === '1') pixels[y * width + x] = 0;
    }
  }
  return { width, height, pixels };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export function tdwiPng(scale = 12) {
  const { width, height, pixels } = tdwiGray(scale);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8 bits, gris, pas d'entrelacement
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) pixels.copy(rows, y * (width + 1) + 1, y * width, (y + 1) * width);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildPdf(objects) {
  const parts = [Buffer.from('%PDF-1.7\n')];
  let length = parts[0].length;
  const offsets = objects.map((object, index) => {
    const offset = length;
    const body = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      Buffer.isBuffer(object) ? object : Buffer.from(object),
      Buffer.from('\nendobj\n'),
    ]);
    parts.push(body);
    length += body.length;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function stream(dictionary, data) {
  return Buffer.concat([
    Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream'),
  ]);
}

/** PDF texte : une page par entrée (Helvetica). */
export function textPdf(pages) {
  const font = 3 + pages.length * 2;
  const kids = pages.map((_, index) => `${3 + index * 2} 0 R`).join(' ');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`];
  pages.forEach((text, index) => {
    const contents = 4 + index * 2;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents ${contents} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
    objects.push(stream('', Buffer.from(`BT /F1 14 Tf 50 150 Td (${text}) Tj ET`)));
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  return buildPdf(objects);
}

/** PDF « scanné » : une page sans texte, avec l'image TDWI en FlateDecode. */
export function scannedPdf(scale = 12) {
  const { width, height, pixels } = tdwiGray(scale);
  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>`,
    stream('', Buffer.from(`q ${width} 0 0 ${height} 0 0 cm /Im1 Do Q`)),
    stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      deflateSync(pixels)),
  ]);
}

export function writeOcrFixtures(directory) {
  mkdirSync(directory, { recursive: true });
  const files = {
    'ocr-fixture-text.pdf': textPdf(['Programme general', 'Keynote TDWI Munich']),
    'ocr-fixture-scan.pdf': scannedPdf(),
    'ocr-fixture-tdwi.png': tdwiPng(),
  };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(directory, name), bytes, { flag: 'wx' });
  return Object.keys(files);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/ocr-fixtures.mjs <output-directory>');
    process.exit(2);
  }
  console.log(writeOcrFixtures(resolve(target)).join('\n'));
}
