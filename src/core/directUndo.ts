import { assertProject } from './projectIdentity.js';
import { invalidWindowsName } from './windowsPaths.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { atomicJson } from './configFiles.js';
import { runCommand } from './exec.js';
import * as git from './git.js';
import { skippedDirs } from './verification.js';

const max = 32 * 1024 * 1024;
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
type Image = { mode: number; bytes: Buffer; stamp: string };
type Row = { name: string; before: { mode: number; data: string } | null; after: string | null };
interface Point {
  root: string;
  index: string;
  rows: Row[];
}
const stop = () => new Error('文件或项目版本已变化，无法安全撤销。请先查看当前文件。');
function eligible(name: string) {
  return (
    name.length > 0 &&
    (process.platform !== 'win32' || !invalidWindowsName(name)) &&
    !/[\\\x00-\x1f\ufffd]/.test(name) &&
    name
      .split('/')
      .every(
        (p) =>
          p &&
          !p.startsWith('.') &&
          !skippedDirs.has(p) &&
          !/^(?:credentials|auth|secrets?|id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.|$)|\.(?:key|pem|p12|pfx|jks|sqlite3?|db|tfstate|log)$/i.test(
            p,
          ),
      )
  );
}

export async function indexStamp(root: string) {
  if (!(await git.isGitRepo(root))) return 'plain';
  const index = await runCommand('git', ['ls-files', '--stage', '-z'], {
    cwd: root,
    timeoutMs: 10000,
    maxOutputChars: 16 * 1024 * 1024,
  });
  if (index.exitCode !== 0 || index.stdout.length >= 16 * 1024 * 1024) throw stop();
  return hash(JSON.stringify([await git.branchRef(root), await git.headSha(root), index.stdout]));
}
export async function image(root: string, name: string, limit = max, allowed = eligible): Promise<Image | null> {
  if (!allowed(name) || !isAbsolute(root) || root === dirname(root)) throw stop();
  const path = join(root, name);
  let parent = dirname(path);
  while (parent !== root) {
    if (parent === dirname(parent)) throw stop();
    const st = await lstat(parent).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (st && (!st.isDirectory() || (await realpath(parent)) !== parent)) throw stop();
    parent = dirname(parent);
  }
  const st = await lstat(path, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!st) return null;
  if (!st.isFile() || st.nlink !== 1n || st.size > BigInt(limit) || (await realpath(path)) !== path) throw stop();
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(Number(st.size));
    const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
    const after = await fd.stat({ bigint: true });
    if (st.ino !== after.ino || st.ctimeNs !== after.ctimeNs || st.size !== after.size || bytesRead !== bytes.length)
      throw stop();
    return { bytes, mode: Number(st.mode) & 0o777, stamp: st.ctimeNs + ':' + st.size };
  } finally {
    await fd.close();
  }
}
export const signature = (img: Image | null) => (img ? img.stamp + ':' + img.mode + ':' + hash(img.bytes) : null);

// Keep bounded preimages in memory only. Persist just the delivery's touched files, never a whole working directory.
export async function captureDirect(root: string, initial: Map<string, string>) {
  const originals = new Map<string, Image>();
  let left = max;
  if (initial.size > 12000) throw stop();
  const index = await indexStamp(root);
  for (const [name, stamp] of initial) {
    if (!eligible(name) || Number(stamp.split(':')[1]) > left) continue;
    const img = await image(root, name, left).catch(() => null);
    if (img && img.stamp === stamp) {
      left -= img.bytes.length;
      originals.set(name, img);
    }
  }
  return async (dir: string, names: string[]) => {
    if (
      !names.length ||
      names.length > 1000 ||
      new Set(names).size !== names.length ||
      index !== (await indexStamp(root))
    )
      throw stop();
    const rows: Row[] = [];
    let remaining = max;
    for (const name of names) {
      const old = originals.get(name);
      if (initial.has(name) && !old) throw stop();
      const current = await image(root, name, remaining);
      if (!old && !current) throw stop();
      remaining -= current?.bytes.length ?? 0;
      rows.push({
        name,
        before: old ? { mode: old.mode, data: old.bytes.toString('base64') } : null,
        after: signature(current),
      });
    }
    const point: Point = { root, index, rows };
    atomicJson(join(dir, 'undo.json'), point);
    return hash(JSON.stringify(point));
  };
}

export async function restoreDirect(root: string, dir: string, names: string[], key: string, identity: string) {
  const file = join(dir, 'undo.json');
  const st = await lstat(file);
  if (
    !st.isFile() ||
    st.size > max * 2 ||
    st.nlink !== 1 ||
    (await realpath(file)) !== join(await realpath(dir), 'undo.json')
  )
    throw stop();
  const point = JSON.parse(await readFile(file, 'utf8')) as Point;
  if (
    hash(JSON.stringify(point)) !== key ||
    point.root !== root ||
    point.index !== (await indexStamp(root)) ||
    JSON.stringify(names) !== JSON.stringify(point.rows.map((r) => r.name)) ||
    !names.length ||
    new Set(names).size !== names.length
  )
    throw stop();
  assertProject(root, identity);
  await replaceFiles(root, point.rows.map(({ name, before, after }) => ({
    name,
    expected: after,
    replacement: before ? async () => ({ mode: before.mode, bytes: Buffer.from(before.data, 'base64') }) : null,
  })));
}

type Replacement = {
  name: string;
  expected: string | null;
  replacement: (() => Promise<{ bytes: Buffer; mode: number }>) | null;
};

// Both direct undo and snapshot delivery use the same race checks and rollback.
export async function replaceFiles(root: string, rows: Replacement[], limit = max, allowed = eligible) {
  const verify = async (row: Replacement) => {
    if (signature(await image(root, row.name, limit, allowed)) !== row.expected) throw stop();
  };
  for (const row of rows) await verify(row);
  const stage = await mkdtemp(join(root, '.agent-hub-undo-'));
  const moved: { path: string; backup?: string; restored?: string }[] = [];
  let recovery = false;
  try {
    for (const [i, row] of rows.entries()) {
      const path = join(root, row.name);
      const temp = join(stage, 'new-' + i);
      if (row.replacement) {
        const { bytes, mode } = await row.replacement();
        await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
        await chmod(temp, mode & 0o777);
        await verify(row);
        await mkdir(dirname(path), { recursive: true });
      }
      await verify(row);
      const entry: (typeof moved)[number] = { path };
      moved.push(entry);
      if (row.expected !== null) {
        const backup = join(stage, 'old-' + i);
        await rename(path, backup);
        entry.backup = backup;
        // A concurrent writer may have replaced the file between verification and rename.
        const saved = await image(stage, 'old-' + i, limit);
        if (!saved || signature(saved)?.split(':').slice(1).join(':') !== row.expected.split(':').slice(1).join(':'))
          throw stop();
      }
      // Exclusive linking refuses to replace a file created during the operation.
      if (row.replacement) {
        await link(temp, path);
        entry.restored = temp;
      }
    }
  } catch (err) {
    for (const entry of moved.reverse()) {
      try {
        if (entry.restored) {
          if ((await lstat(entry.path)).ino !== (await lstat(entry.restored)).ino) throw stop();
          await unlink(entry.path);
        }
        if (entry.backup) await link(entry.backup, entry.path);
      } catch {
        recovery = true;
      }
    }
    if (recovery) throw new Error('操作中途遇到其他写入，已保留恢复文件：' + stage);
    throw err;
  } finally {
    if (!recovery) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
