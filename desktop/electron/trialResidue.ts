import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import * as original from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { CommunityStorage } from '../src/shared/community.js';

const fs: typeof original = process.versions.electron ? createRequire(import.meta.url)('original-fs') : original;
const { lstat, mkdtemp, opendir, realpath, rm } = fs.promises;
type Receipt = { folder: string; identity: string; hash: string; bytes: number };
export type RecordTrialFailure = (receipt: Receipt) => void;
const changed = () => Error('存储内容已变化，请刷新后重新选择。');
function key(stat: original.BigIntStats) {
  if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino ||
      (process.getuid && stat.uid !== BigInt(process.getuid()))) throw changed();
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}
function owner(folder: string) {
  return key(fs.lstatSync(folder, {bigint: true}));
}

function revision(s: original.BigIntStats) {
  return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.birthtimeNs, s.mode, s.nlink, s.size, s.uid].join(':');
}

// Same-size edits can leave timestamps unchanged on Windows. Hash the bytes of
// each verified file locally. Never offer a partial or unreadable copy.
async function digest(file: string, info: original.BigIntStats, chunk: Buffer, deadline: number) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const handle = await fs.promises.open(file, flags);
  try {
    const before = revision(info);
    if (revision(await handle.stat({bigint: true})) !== before) throw changed();
    const hash = createHash('sha256');
    for (let remaining = Number(info.size); remaining > 0;) {
      if (performance.now() >= deadline) throw changed();
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, remaining), null);
      if (!bytesRead) throw changed();
      hash.update(chunk.subarray(0, bytesRead));
      remaining -= bytesRead;
    }
    if (revision(await handle.stat({bigint: true})) !== before ||
        revision(await lstat(file, {bigint: true})) !== before) throw changed();
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

// No tmpdir glob or persisted permission to delete. Only an actual failed
// teardown in this process can create a receipt. Don't follow generated links.
async function snapshot(folder: string, identity: string, deadline: number) {
  if (dirname(folder) !== await realpath(tmpdir()) || await realpath(folder) !== folder ||
      owner(folder) !== identity) throw changed();
  const root = await lstat(folder, {bigint: true});
  const items: string[] = [];
  const chunk = Buffer.alloc(64 * 1024);
  let bytes = 0;
  async function walk(file: string, depth: number) {
    if (depth > 32 || items.length >= 16000 || performance.now() >= deadline) throw changed();
    const info = await lstat(file, {bigint: true});
    if (info.dev !== root.dev || info.uid !== root.uid || info.isSymbolicLink()) throw changed();
    const name = relative(folder, file);
    if (info.isDirectory()) {
      items.push(JSON.stringify([name, revision(info)]));
      if ((await realpath(file)) !== file) throw changed();
      for await (const entry of await opendir(file)) {
        // Unexpected top-level files or an initialized repo are no longer disposable.
        if ((!depth && entry.name !== 'project') || entry.name.toLowerCase() === '.git') throw changed();
        await walk(join(file, entry.name), depth + 1);
      }
    } else {
      if (!info.isFile() || !info.ino || info.nlink !== 1n || depth <= 1) throw changed();
      bytes += Number(info.size);
      if (!Number.isSafeInteger(bytes) || bytes > 1024 ** 3) throw changed();
      items.push(JSON.stringify([name, revision(info), await digest(file, info, chunk, deadline)]));
    }
  }
  await walk(folder, 0);
  if (performance.now() >= deadline || owner(folder) !== identity) throw changed();
  return {folder, identity, bytes, hash: createHash('sha256').update(items.sort().join('\n')).digest('hex')};
}

export async function createTrialDirectory(
  onFailure?: RecordTrialFailure,
  remove: (folder: string) => Promise<void> = folder => rm(folder, {recursive: true, force: true, maxRetries: 3}),
) {
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'agent-hub-trial-'));
  const identity = owner(folder);
  let closing: Promise<void> | undefined;
  async function close() {
    try {
      if ((await realpath(folder)) !== folder || owner(folder) !== identity) throw changed();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    try {
      await remove(folder);
    } catch (error) {
      if (onFailure) {
        try { onFailure(await snapshot(folder, identity, performance.now() + 1500)); }
        catch { /* A missing or unprovable copy is never offered. */ }
      }
      throw error;
    }
  }
  return { target: join(folder, 'project'), release: () => closing ??= close() };
}

type Options = {
  busy: () => boolean;
  projects: () => readonly string[];
  trash: (folder: string) => Promise<void>;
};
function inside(a: string, b: string) {
  const child = relative(a,b);
  return !child || (child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child));
}

export function trialResidue({busy, projects, trash}: Options) {
  const ended = new Map<string, Receipt>();
  let preview: {token: string; created: number; started: number; copies: Receipt[]} | undefined;
  let cleaning = false;
  let generation = 0;
  function remember(copy: Receipt) {
    if (ended.size < 24) ended.set(copy.folder, copy);
  }
  function safe(copy: Receipt) {
    return ended.get(copy.folder) === copy && owner(copy.folder) === copy.identity &&
      !projects().some(p => inside(copy.folder, p) || inside(p, copy.folder));
  }
  async function verify(copy: Receipt, deadline: number) {
    try {
      return safe(copy) && (await snapshot(copy.folder, copy.identity, deadline)).hash === copy.hash && safe(copy);
    } catch { return false; }
  }
  async function inspect(report: CommunityStorage) {
    const epoch = ++generation;
    preview = undefined;
    if (!ended.size || cleaning) return;
    const copies: Receipt[] = [];
    const deadline = performance.now() + 2000;
    for (const copy of ended.values()) {
      if (epoch !== generation) return;
      if (await verify(copy, deadline)) copies.push(copy);
      else report.incomplete = true;
    }
    if (!copies.length || epoch !== generation) return;
    const bytes = copies.reduce((total, item) => total + item.bytes, 0);
    const count = copies.length;
    report.busy ||= busy() || cleaning;
    const token = randomUUID();
    if (!report.busy) preview = {token, copies, created: Date.now(), started: performance.now()};
    report.groups.push({group:'trials', count, bytes, ...(!report.busy ? {token, removableCount: count, removableBytes: bytes} : {})});
  }
  async function clean(token: string, confirm: (bytes: number, count: number) => Promise<boolean>) {
    if (cleaning || !preview || token !== preview.token) throw changed();
    const {created, started, copies} = preview;
    preview = undefined;
    const epoch = ++generation;
    const valid = () => generation === epoch && Date.now() >= created &&
      Date.now() - created < 120000 && performance.now() - started < 120000;
    if (!valid()) throw changed();
    const result = {group:'trials' as const, bytes:0, removed:0, skipped:copies.length};
    cleaning = true;
    try {
      if (!busy()) {
        if (await confirm(copies.reduce((n,c) => n + c.bytes, 0), copies.length) !== true) return;
        const deadline = performance.now() + 3000;
        for (const copy of copies) {
          if (!valid() || busy() || !(await verify(copy, deadline))) continue;
          if (!valid() || busy() || !safe(copy)) break;
          try {
            await trash(copy.folder);
            ended.delete(copy.folder);
            result.bytes += copy.bytes;
            result.removed++;
            result.skipped--;
          } catch { /* Keep the receipt. Never fall back to permanent deletion. */ }
        }
      }
    } catch { /* Report skipped items without local paths. */ }
    finally { cleaning = false; }
    return result;
  }
  return {remember, inspect, clean, accepts: (token: string) => preview?.token === token};
}
