import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { image, indexStamp, replaceFiles, signature } from './directUndo.js';
import { runCommand } from './exec.js';
import { snapshotChanges, snapshotName } from './snapshotRun.js';
import type { ReviewRecord } from './review.js';

const limit = 512 * 1024 * 1024;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Version = { hash: string; mode: number } | null;
type Side = 'before' | 'after';
export type SnapshotPoint = {
  folder: string;
  index: string;
  files: { name: string; before: Version; after: Version }[];
};
const changed = () => new Error('快照文件、分支或暂存区已改变，已停止回写。');

// Check out only the changed files from the verified commit, with its attributes.
// Never use the mutable candidate or the original project's index as the source.
async function checkout(repo: string, head: string, folder: string, files: string[]) {
  const cwd = join(folder, 'checkout');
  await mkdir(cwd);
  if (!files.length) return cwd;
  const run = async (args: string[], input?: string) => {
    const result = await runCommand('git', ['--git-dir=' + repo, '--work-tree=' + cwd, ...args], {
      cwd, input, timeoutMs: 120000, env: { ...process.env, GIT_INDEX_FILE: join(folder, 'index') },
    });
    if (result.exitCode !== 0 || result.timedOut)
      throw new Error('无法还原已审阅的快照版本。' + result.stderr.slice(0, 500));
  };
  await run(['read-tree', head]);
  await run(['checkout-index', '--stdin', '-z'], files.join('\0') + '\0');
  return cwd;
}

export async function prepareSnapshotPoint({ run, range, repo, cwd, d }: ReviewRecord): Promise<SnapshotPoint> {
  if (!run.snapshotFingerprint) throw new Error('缺少快照校验信息。');
  const changes = await snapshotChanges(cwd, repo, run.snapshotFingerprint, range.base, range.head);
  if (changes.length > 30000) throw new Error('快照改动超过 3 万个文件，无法完整备份。');
  if (JSON.stringify(changes.map(c => c.file).sort()) !== JSON.stringify([...d.verification.files].sort()))
    throw new Error('快照改动与审阅清单不符，已停止回写。');
  const index = await indexStamp(cwd);
  const folder = await mkdtemp(join(await realpath(run.logDir), 'snapshot-'));
  const point: SnapshotPoint = { folder: basename(folder), index, files: [] };
  try {
    const names = changes.filter(c => c.after !== '000000').map(c => c.file);
    const target = await checkout(repo, range.head, folder, names);
    let left = limit;
    for (const [i, change] of changes.entries()) {
      const name = change.file;
      const before = await image(run.reviewRoot!, name, limit, snapshotName);
      const after = await image(target, name, left, snapshotName);
      if (!!before !== (change.before !== '000000') || !!after !== (change.after !== '000000')) throw changed();
      left -= after?.bytes.length ?? 0;
      // Git only records the executable bit. Never turn e.g. a private 0600 into 0644.
      if (before && after && process.platform !== 'win32') {
        after.mode = before.mode;
        if (change.before !== change.after) {
          after.mode = change.after === '100755' ? before.mode | ((before.mode & 0o444) >> 2) : before.mode & ~0o111;
        }
      }
      const save = async (side: Side, file: typeof before): Promise<Version> => {
        if (!file) return null;
        await writeFile(join(folder, side + i), file.bytes, { flag: 'wx', flush: true, mode: 0o600 });
        return { hash: digest(file.bytes), mode: file.mode };
      };
      point.files.push({ name, before: await save('before', before), after: await save('after', after) });
    }
    await rm(target, { recursive: true });
    await unlink(join(folder, 'index')).catch(() => {});
    return point;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

async function backupRoot(record: ReviewRecord, point: SnapshotPoint) {
  if (!/^snapshot-[a-zA-Z0-9]{6}$/.test(point.folder)) throw changed();
  const root = join(await realpath(record.run.logDir), point.folder);
  if ((await realpath(root)) !== root) throw changed();
  return root;
}

export async function snapshotState(record: ReviewRecord, point: SnapshotPoint) {
  const root = record.run.reviewRoot!;
  if ((await indexStamp(root)) !== point.index) throw changed();
  const folder = await backupRoot(record, point);
  const matches = (a: Version, b: Version) => a?.mode === b?.mode && a?.hash === b?.hash;
  let before = true, after = true;
  const expected: (string | null)[] = [];
  for (const [i, file] of point.files.entries()) {
    if (file.before) {
      const saved = await image(folder, 'before' + i, limit);
      if (!saved || digest(saved.bytes) !== file.before.hash) throw new Error('快照恢复文件已改变。');
    }
    const current = await image(root, file.name, limit, snapshotName);
    const actual = current && { mode: current.mode, hash: digest(current.bytes) };
    before &&= matches(actual, file.before);
    after &&= matches(actual, file.after);
    expected.push(signature(current));
  }
  if (!before && !after) throw changed();
  const write = async (side: Side) => {
    const rows = point.files.map((file, i) => {
      const version = file[side];
      const replacement = version && (async () => {
        const saved = await image(folder, side + i, limit);
        if (!saved || digest(saved.bytes) !== version.hash) throw new Error('快照恢复文件已改变。');
        return { bytes: saved.bytes, mode: version.mode };
      });
      return { name: file.name, expected: expected[i], replacement };
    });
    await replaceFiles(root, rows, limit, snapshotName);
  };
  return { before, after, write };
}

// Do not recursively delete a persistent recovery folder. Remove only files we saved.
export async function releaseSnapshotFiles(record: ReviewRecord, point: SnapshotPoint, keepOriginals: boolean) {
  const folder = await backupRoot(record, point);
  for (const [i, file] of point.files.entries()) {
    for (const side of ['before', 'after'] as const) {
      const version = file[side];
      if (!version || (keepOriginals && side === 'before')) continue;
      const saved = await image(folder, side + i, limit);
      if (saved && digest(saved.bytes) === version.hash) await unlink(join(folder, side + i));
    }
  }
  if (!keepOriginals) await rmdir(folder);
}
