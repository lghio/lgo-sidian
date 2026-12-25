// Generates minimal placeholder PNG/ICO icons for the Tauri bundle (no external deps).
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

function png(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const off = y * (1 + size * 4);
    raw[off] = 0;
    for (let x = 0; x < size; x++) {
      const p = off + 1 + x * 4;
      const inPage = x >= size * 0.22 && x <= size * 0.78 && y >= size * 0.16 && y <= size * 0.84;
      const inLine = inPage && (y % Math.max(4, Math.floor(size / 12)) < Math.max(2, Math.floor(size / 32))) &&
        x >= size * 0.32 && x <= size * 0.68;
      if (inLine) {
        raw[p] = 0xe2; raw[p + 1] = 0xe8; raw[p + 2] = 0xf0; raw[p + 3] = 255;
      } else if (inPage) {
        raw[p] = 0xf8; raw[p + 1] = 0xfa; raw[p + 2] = 0xfc; raw[p + 3] = 255;
      } else {
        raw[p] = 0x5b; raw[p + 1] = 0x4b; raw[p + 2] = 0xb5; raw[p + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function ico(pngData, size) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = size >= 256 ? 0 : size;
  header[7] = size >= 256 ? 0 : size;
  header[8] = 0;
  header[9] = 0;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngData.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, pngData]);
}

const out = join(process.cwd(), 'src-tauri', 'icons');
mkdirSync(out, { recursive: true });
const p32 = png(32), p128 = png(128), p256 = png(256);
writeFileSync(join(out, '32x32.png'), p32);
writeFileSync(join(out, '128x128.png'), p128);
writeFileSync(join(out, '128x128@2x.png'), p256);
writeFileSync(join(out, 'icon.png'), p256);
writeFileSync(join(out, 'icon.ico'), ico(p256, 256));
console.log('icons generated');
