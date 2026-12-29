import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, unlinkSync, type BigIntStats,
} from 'node:fs';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { canonicalPath } from '../../../src/core/windowsPaths.js';
import type { CommunityStorage } from '../../src/shared/community.js';
import { nameCache, readNames } from '../editor/cache.js';
import { child, identity, legalPart, maxPath, stamp, writable } from '../editor/paths.js';
import { PrivateStore } from '../editor/privateStore.js';

type Group = CommunityStorage['groups'][number];
type Entry = { name: string; revision: string; bytes: number };
export type Manifest = { dir: string; parent: string; revision: string; files: Entry[]; bytes: number };
const cacheName = /^[0-9a-f]{64}\.names-v1\.json$/;
const fileLimit = 16 * 1024 * 1024;
const privateToUser = (s: BigIntStats) =>
  process.platform === 'win32' || (s.uid === BigInt(process.getuid!()) && (s.mode & 0o077n) === 0n);

// userData is supplied by the main process. Do not resolve a redirect into a
// project, a network share, or another user's data, even in an ancestor.
function base(home: string) {
  const root = parse(home).root;
  if (!isAbsolute(home) || resolve(home) !== home || root === home ||
      (process.platform === 'win32' && !/^[a-z]:\\$/i.test(root))) throw Error();
  let path = root;
  for (const part of home.slice(root.length).split(sep)) {
    path = join(path, part);
    const step = lstatSync(path, { throwIfNoEntry: false });
    if (!step) return;
    if (!step.isDirectory() || step.isSymbolicLink()) throw Error();
  }
  const s = lstatSync(home, { bigint: true });
  if (!s.isDirectory() || canonicalPath(home) !== home ||
      (process.platform !== 'win32' && s.uid !== BigInt(process.getuid!()))) throw Error();
  return s;
}

function folder(home: string, dir: string) {
  const parent = base(home);
  if (!parent) return;
  const current = child(dir, parent.dev);
  if (!current) return;
  if (!current.isDirectory() || !privateToUser(current) || canonicalPath(dir) !== dir) throw Error();
  return { dev: current.dev, parent: identity(parent) + '/' + identity(current), revision: stamp(current), current };
}

function regular(dir: string, name: string, dev: bigint) {
  if (!cacheName.test(name)) throw Error();
  const file = child(join(dir, name), dev);
  if (!file?.isFile() || !privateToUser(file) || file.size > BigInt(Number.MAX_SAFE_INTEGER)) throw Error();
  return file;
}

// readNames validates the checksum and treats malformed rows as a cache miss.
// For deletion also require that *every byte* matches the writer's projection.
// A valid-looking filename or a file containing additional private fields is
// never sufficient. The header is read through the same verified file identity.
function proven(home: string, file: Entry) {
  const location = nameCache(home, file.name.slice(0, 64));
  const rows = readNames(location);
  if (!rows.has('')) return false;
  const folders = [''];
  const records = [];
  for (const [folder, row] of rows) {
    if (folder !== folders[records.length] || folder.length > maxPath || !/^[a-f0-9]{64}$/.test(row.stamp) ||
        !row.dirs.every(legalPart) || !row.files.every(legalPart)) return false;
    for (const dir of row.dirs) folders.push(folder ? folder + '/' + dir : dir);
    records.push([folder, { stamp: row.stamp, count: row.count, dirs: row.dirs, files: row.files }]);
  }
  if (folders.length !== rows.size) return false;
  const payload = JSON.stringify(records);
  if (Buffer.byteLength(payload) + 65 !== file.bytes) return false;
  const expected = createHash('sha256').update(payload).digest('hex') + '\n';
  const fd = openSync(join(location.dir, file.name), constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const prefix = Buffer.alloc(65);
    return stamp(fstatSync(fd, { bigint: true })) === file.revision &&
      readSync(fd, prefix, 0, prefix.length, 0) === prefix.length && prefix.toString() === expected &&
      stamp(fstatSync(fd, { bigint: true })) === file.revision;
  } finally {
    closeSync(fd);
  }
}

export function recoveryGroup(home: string): Group | undefined {
  // Never invoke EditorContinuity.handle('storage') here. It also trims drafts.
  const store = new PrivateStore(home);
  if (!folder(home, store.dir)) return;
  const saved = store.items().filter((item) => item.name.endsWith('.edit'));
  if (saved.length) return { group: 'recovery', count: saved.length, bytes: saved.reduce((n, f) => n + f.size, 0) };
}

export async function inspectIndex(home: string, report: CommunityStorage): Promise<Manifest | undefined> {
  const dir = nameCache(home, '').dir;
  const initial = folder(home, dir);
  if (!initial) return;
  const group: Group = { group: 'index', count: 0, bytes: 0 };
  const entries: Entry[] = [];
  // Mirror the limits of the editor index. Never descend into a directory or
  // include unfinished writes. No path or project key crosses the IPC boundary.
  const stream = opendirSync(dir);
  try {
    for (let e, n = 0; (e = stream.readSync());) {
      if (++n > 1024) throw Error();
      if (!cacheName.test(e.name)) continue;
      try {
        const s = regular(dir, e.name, initial.dev);
        const bytes = Number(s.size);
        if (!Number.isSafeInteger(group.bytes + bytes)) throw Error();
        group.count++;
        group.bytes += bytes;
        if (!report.busy && bytes > 65 && bytes <= fileLimit && writable(join(dir, e.name), s))
          entries.push({ name: e.name, revision: stamp(s), bytes });
      } catch {
        report.incomplete = true;
      }
    }
  } finally {
    stream.closeSync();
  }
  if (group.count) report.groups.push(group);
  if (!entries.length || !writable(dir, initial.current)) return;
  if (entries.length > 12 || group.bytes > 4 * fileLimit) throw Error();
  const files: Entry[] = [];
  let bytes = 0;
  for (const entry of entries) {
    await setImmediate();
    if (folder(home, dir)?.revision !== initial.revision ||
        stamp(regular(dir, entry.name, initial.dev)) !== entry.revision) throw Error();
    if (!proven(home, entry)) continue;
    files.push(entry);
    bytes += entry.bytes;
  }
  if (files.length) return { dir, parent: initial.parent, revision: initial.revision, files, bytes };
}

// Validate the complete approved set before a single item is removed. The
// synchronous final pass runs under EditorIndex.clearCache after workers exit.
export function unchanged(home: string, plan: Manifest) {
  try {
    const now = folder(home, plan.dir);
    return !!now && now.parent === plan.parent && now.revision === plan.revision && writable(plan.dir, now.current) &&
      plan.files.every((f) => stamp(regular(plan.dir, f.name, now.dev)) === f.revision);
  } catch {
    return false;
  }
}

export function removeIndex(home: string, plan: Manifest, result: NonNullable<CommunityStorage['result']>) {
  if (!unchanged(home, plan)) return;
  for (const file of plan.files) {
    try {
      const current = folder(home, plan.dir);
      if (!current || current.parent !== plan.parent ||
          stamp(regular(plan.dir, file.name, current.dev)) !== file.revision) return;
      unlinkSync(join(plan.dir, file.name));
      result.bytes += file.bytes;
      result.removed++;
      result.skipped--;
    } catch {
      // Never retry against an unverified replacement. A new preview can be requested.
      return;
    }
  }
}
