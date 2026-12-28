// Private name cache. Neither file contents nor ignore rules are serialized.
// Rows are hints, never authorities for reading paths. A corrupt or obsolete
// cache is just a miss. The index continues in memory on read-only volumes.
import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  constants,
  fstatSync,
  readSync,
  closeSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalPath } from '../../../src/core/windowsPaths.js';

export type NameRow = { stamp: string; count: number; dirs: string[]; files: string[] };
const limit = 16 * 1024 * 1024;
const owned = /^[0-9a-f]{64}\.names-v1\.json$/;
const leftover = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.names-v1\.part$/;
const lifetime = 14 * 24 * 3600_000;
function regular(file: string) {
  const s = lstatSync(file, { throwIfNoEntry: false });
  if (!s?.isFile() || s.nlink !== 1) return;
  return s;
}
function safe(dir: string, create = false) {
  if (!dir || resolve(dir) !== dir) return false;
  try {
    if (create) mkdirSync(dir, { mode: 0o700, recursive: false });
  } catch {
    /* existing */
  }
  const s = lstatSync(dir, { throwIfNoEntry: false });
  return (
    s?.isDirectory() &&
    canonicalPath(dir) === dir &&
    (process.platform === 'win32' || ((s.mode & 0o077) === 0 && s.uid === process.getuid?.()))
  );
}
export function nameCache(home: string, key: string) {
  return { dir: join(home, 'workspace-index'), key };
}
export type CacheLocation = ReturnType<typeof nameCache>;
function filename({ dir, key }: CacheLocation) {
  const leaf = key + '.names-v1.json';
  if (!owned.test(leaf)) throw Error('Invalid cache key');
  return join(dir, leaf);
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function readNames(location: CacheLocation) {
  const rows = new Map<string, NameRow>();
  try {
    const { dir } = location;
    if (!safe(dir)) return rows;
    const path = filename(location);
    const s = regular(path);
    if (!s || s.size > limit || Date.now() - s.mtimeMs > lifetime) return rows;
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let decoded: unknown;
    try {
      const opened = fstatSync(fd);
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        s.ino !== opened.ino ||
        s.dev !== opened.dev ||
        opened.size !== s.size
      )
        return rows;
      const raw = Buffer.alloc(opened.size);
      if (readSync(fd, raw, 0, opened.size, 0) !== opened.size) return rows;
      const text = raw.toString('utf8');
      if (text.length < 66 || text[64] !== '\n' || digest(text.slice(65)) !== text.slice(0, 64)) return rows;
      decoded = JSON.parse(text.slice(65));
    } finally {
      closeSync(fd);
    }
    if (!Array.isArray(decoded) || decoded.length > 15000) return rows;
    for (const pair of decoded) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [name, row] = pair;
      if (
        typeof name !== 'string' ||
        typeof row?.stamp !== 'string' ||
        !Number.isSafeInteger(row.count) ||
        !Array.isArray(row.dirs) ||
        !Array.isArray(row.files) ||
        row.count < row.dirs.length + row.files.length ||
        !row.dirs.every((v: unknown) => typeof v === 'string') ||
        !row.files.every((v: unknown) => typeof v === 'string')
      )
        continue;
      rows.set(name, row);
    }
  } catch {
    return new Map<string, NameRow>();
  }
  return rows;
}
export function manageNames(dir: string, mode: 'inspect' | 'clear' | 'trim') {
  let bytes = 0,
    projects = 0;
  try {
    if (safe(dir)) {
      const all: { path: string; at: number; size: number; temp: boolean }[] = [];
      const stream = opendirSync(dir);
      try {
        for (let ent, seen = 0; (ent = stream.readSync()) && seen++ < 1024;) {
          if (!owned.test(ent.name) && !leftover.test(ent.name)) continue;
          const path = join(dir, ent.name),
            s = regular(path);
          if (s) all.push({ path, at: s.mtimeMs, size: s.size, temp: !owned.test(ent.name) });
        }
      } finally {
        stream.closeSync();
      }
      for (const item of all.sort((a, b) => b.at - a.at)) {
        if (
          mode === 'clear' ||
          (mode === 'trim' &&
            (Date.now() - item.at > (item.temp ? 600_000 : lifetime) ||
              projects >= 12 ||
              bytes + item.size > 4 * limit))
        ) {
          try {
            if (safe(dir) && regular(item.path)) unlinkSync(item.path);
            continue;
          } catch {
            /* include retained files */
          }
        }
        if (!item.temp) projects++;
        bytes += item.size;
      }
    }
  } catch {
    /* unavailable */
  }
  return { bytes, projects };
}
export function writeNames(location: CacheLocation, rows: Map<string, NameRow>) {
  let temp: string | undefined;
  try {
    const { dir } = location;
    if (!safe(dir, true)) return;
    const path = filename(location);
    if (lstatSync(path, { throwIfNoEntry: false }) && !regular(path)) return;
    const payload = JSON.stringify([...rows]);
    const json = digest(payload) + '\n' + payload;
    if (Buffer.byteLength(json) > limit) return;
    const part = join(dir, randomUUID() + '.names-v1.part');
    writeFileSync(part, json, { mode: 0o600, flag: 'wx' });
    temp = part;
    if (!safe(dir)) return;
    renameSync(part, path);
    temp = undefined;
    manageNames(dir, 'trim');
  } catch {
    /* optional */
  } finally {
    if (temp)
      try {
        if (safe(location.dir)) unlinkSync(temp);
      } catch {
        /* next trim */
      }
  }
}
