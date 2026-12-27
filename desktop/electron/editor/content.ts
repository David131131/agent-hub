import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import type { EditorFile } from '../../src/shared/editor.js';
import { fail, stamp, target, writable, type Target } from './paths.js';

const limit = 1024 * 1024;
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

function checkText(text: string) {
  if (controls.test(text)) fail('binary');
  // Never return or partially mask a private key: a masked document could be saved over the original.
  if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(text)) fail('restricted');
}

function bytesFor(file: Target) {
  const stats = file.stats ?? fail('missing');
  if (stats.size > BigInt(limit)) fail('large');
  const fd = openSync(file.full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = stamp(stats);
    if (stamp(fstatSync(fd, { bigint: true })) !== before) fail('conflict');
    const bytes = Buffer.alloc(Number(stats.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) fail('conflict');
      offset += count;
    }
    if (stamp(fstatSync(fd, { bigint: true })) !== before) fail('conflict');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function snapshot(root: string, file: Target): EditorFile {
  const bytes = bytesFor(file);
  const current = target(root, file.path);
  if (!current.stats || current.parent.key !== file.parent.key || stamp(current.stats) !== stamp(file.stats!))
    fail('conflict');
  if (!isUtf8(bytes)) fail('binary');
  const raw = bytes.toString('utf8');
  checkText(raw);
  const bom = raw.startsWith('\ufeff');
  const crlf = raw.includes('\r\n');
  const mixed = /\r(?!\n)/.test(raw) || (crlf && /(^|[^\r])\n/.test(raw));
  const eol = mixed ? 'mixed' : crlf ? 'crlf' : 'lf';
  const text = raw.slice(bom ? 1 : 0).replace(/\r\n?/g, '\n');
  const revision = createHash('sha256')
    .update(JSON.stringify([current.parent.key, file.path, stamp(current.stats)]))
    .update(bytes)
    .digest('hex');
  const result: EditorFile = { path: file.path, revision, eol, bom, text };
  if (mixed) result.readOnly = 'mixed';
  else if (!writable(file.full, current.stats) || !writable(current.parent.full, current.parent.stats))
    result.readOnly = 'permissions';
  return result;
}

export function encode(text: string, previous?: EditorFile) {
  if (typeof text !== 'string' || text.length > limit) fail('large');
  if (Buffer.from(text).toString() !== text) fail('binary');
  checkText(text);
  if (/\r(?!\n)/.test(text)) fail('mixed');
  const lf = text.replace(/\r\n/g, '\n');
  const body = previous?.eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf;
  const bytes = Buffer.from((previous?.bom ? '\ufeff' : '') + body);
  if (bytes.length > limit) fail('large');
  return bytes;
}
