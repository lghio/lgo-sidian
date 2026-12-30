import { MAX_DIAGRAM_BYTES } from './paths.js';

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const invalid = () => new Error('invalid');

// Obsidian's compressed-json fence uses the LZ-String Base64 wire format:
// six bits per character, little-endian codes, UTF-16 literals (0/1) and EOF (2).
// Bound expansion while reading codes, not after joining the decoded strings.
export function decodeCompressedJson(payload, limit = MAX_DIAGRAM_BYTES) {
  const packed = payload.replace(/[ \t\r\n]/g, '');
  const encoded = /^[A-Za-z0-9+/]+(?==*$)/.exec(packed)?.[0];
  if (!encoded || (packed.length !== encoded.length &&
      packed.length - encoded.length !== (4 - encoded.length % 4) % 4)) throw invalid();

  let bit = 0;
  let sextet;
  const end = encoded.length * 6;
  function read(width) {
    if (bit + width > end) throw invalid();
    let value = 0;
    for (let i = 0; i < width; i++, bit++) {
      const offset = bit % 6;
      if (offset === 0) sextet = BASE64.indexOf(encoded[bit / 6]);
      value |= ((sextet >> (5 - offset)) & 1) << i;
    }
    return value;
  }

  const dictionary = [null, null, null];
  const words = [];
  let width = 2;
  let previous = '';
  let size = 0;
  const add = (word) => {
    dictionary.push(word);
    if (dictionary.length === 2 ** width) width++;
  };
  while (true) {
    const code = read(width);
    if (code === 2) {
      if (end - bit > 6 || read(end - bit) !== 0) throw invalid();
      return words.join('');
    }
    let word;
    if (code < 2) {
      word = String.fromCharCode(read(code === 0 ? 8 : 16));
      add(word);
    } else if (code < dictionary.length) {
      word = dictionary[code];
    } else if (code === dictionary.length && previous) {
      word = previous + previous[0];
    } else {
      throw invalid();
    }
    size += word.length;
    if (size > limit) throw new Error('limit');
    // Each new entry is at most the length of the previous emitted word + 1.
    if (previous) add(previous + word[0]);
    words.push(word);
    previous = word;
  }
}
