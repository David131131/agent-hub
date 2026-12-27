import * as zlib from 'node:zlib';
import { imageFormat } from '../attachments.js';

// A CLI may exit successfully after writing only a header. Check container
// boundaries without decompressing untrusted pixels in the host process.
export function completeImage(b: Buffer, ext: 'png' | 'jpg' | 'webp') {
  if (ext === 'jpg') return b.length > 16 && b.indexOf(Buffer.from([0xff, 0xda]), 2) > 2 &&
    b.lastIndexOf(Buffer.from([0xff, 0xd9])) > b.indexOf(Buffer.from([0xff, 0xda]), 2);
  if (ext === 'webp') return b.length >= 30 && b.readUInt32LE(4) === b.length - 8 &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(b.toString('ascii', 12, 16)) && b.readUInt32LE(16) <= b.length - 20;
  if (b.length < 57 || b.readUInt32BE(8) !== 13 || b.toString('ascii', 12, 16) !== 'IHDR' ||
      !b.readUInt32BE(16) || !b.readUInt32BE(20)) return false;
  let data = false;
  for (let pos = 33; pos + 12 <= b.length;) {
    const size = b.readUInt32BE(pos);
    const type = b.toString('ascii', pos + 4, pos + 8);
    if (type === 'IDAT' && size) data = true;
    if (type === 'IEND') return data && size === 0 && pos + 12 === b.length;
    pos += size + 12;
  }
  return false;
}

// Never decode arbitrary pixel buffers in the host. In particular, an SOI,
// a stray scan marker and an EOI are not enough to finish a live job.
function size(w: number, h: number) {
  return w > 0 && h > 0 && w * h <= 64 * 1024 * 1024;
}

function jpeg(b: Buffer) {
  let frame = false, scan = false;
  for (let offset = 2; offset + 1 < b.length;) {
    if (b[offset++] !== 0xff) return false;
    while (b[offset] === 0xff) offset++;
    const tag = b[offset++];
    if (tag === 0xd9) return frame && scan && offset === b.length;
    if (offset + 2 > b.length || !tag || (tag >= 0xd0 && tag <= 0xd8)) return false;
    const length = b.readUInt16BE(offset);
    if (length < 2 || offset + length > b.length) return false;
    if (tag === 0xc0 || tag === 0xc1 || tag === 0xc2) {
      if (frame || length < 11 || length !== 8 + 3 * b[offset + 7] ||
          !size(b.readUInt16BE(offset + 3), b.readUInt16BE(offset + 5))) return false;
      frame = true;
    }
    if (tag !== 0xda) {
      offset += length;
      continue;
    }
    if (!frame || length < 8 || length !== 6 + 2 * b[offset + 2]) return false;
    offset += length;
    const start = offset;
    while (offset < b.length) {
      if (b[offset] !== 0xff) offset++;
      else if (b[offset + 1] === 0 || (b[offset + 1] >= 0xd0 && b[offset + 1] <= 0xd7)) offset += 2;
      else break;
    }
    if (offset === start) return false;
    scan = true;
  }
  return false;
}

function webp(b: Buffer) {
  if (b.length < 30 || b.readUInt32LE(4) !== b.length - 8) return false;
  let pixels = false;
  for (let p = 12; p + 8 <= b.length;) {
    const tag = b.toString('latin1', p, p + 4);
    const n = b.readUInt32LE(p + 4);
    p += 8;
    if (n > b.length - p) return false;
    if (tag === 'VP8X') {
      if (p !== 20 || n !== 10 || !size(b.readUIntLE(p + 4, 3) + 1, b.readUIntLE(p + 7, 3) + 1)) return false;
    } else if (tag === 'VP8 ') {
      if (pixels || n <= 10 || b.readUIntBE(p + 3, 3) !== 0x9d012a ||
          !size(b.readUInt16LE(p + 6) & 16383, b.readUInt16LE(p + 8) & 16383)) return false;
      pixels = true;
    } else if (tag === 'VP8L') {
      if (pixels || n <= 5 || b[p] !== 0x2f ||
          !size((b.readUInt16LE(p + 1) & 16383) + 1, ((b.readUInt32LE(p + 1) >>> 14) & 16383) + 1)) return false;
      pixels = true;
    } else if (p === 20) return false;
    p += n + (n & 1);
    if (p === b.length) return pixels;
  }
  return false;
}

// Node 20 does not expose zlib.crc32.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
function checksum(data: Buffer) {
  if (zlib.crc32) return zlib.crc32(data);
  let value = -1;
  for (const byte of data) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ -1) >>> 0;
}

function png(b: Buffer) {
  if (b.length < 57 || b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR' ||
      !size(b.readUInt32BE(16), b.readUInt32BE(20)) || b[26] || b[27] || b[28] > 1) return false;
  let data = false;
  for (let pos = 8; pos + 12 <= b.length;) {
    const n = b.readUInt32BE(pos), end = pos + 8 + n;
    if (end + 4 > b.length || checksum(b.subarray(pos + 4, end)) !== b.readUInt32BE(end)) return false;
    const tag = b.toString('latin1', pos + 4, pos + 8);
    if (tag === 'IHDR' && pos !== 8) return false;
    if (tag === 'IDAT' && n) data = true;
    if (tag === 'IEND') return data && !n && end + 4 === b.length;
    pos = end + 4;
  }
  return false;
}

export function completeNativeImage(bytes: Buffer) {
  switch (imageFormat(bytes)) {
    case 'png': return png(bytes);
    case 'jpg': return jpeg(bytes);
    case 'webp': return webp(bytes);
    default: return false;
  }
}
