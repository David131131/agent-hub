import { checkCheckoutMode } from './checkoutGuard.js';
import { invalidWindowsName } from './windowsPaths.js';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import * as G from './git.js';
import { runCommand } from './exec.js';

async function git(dir: string, args: string[]) {
  const r = await runCommand('git', args, { cwd: dir, timeoutMs: 120000 });
  if (r.exitCode !== 0) throw new Error('项目快照操作失败 ' + (r.stderr || r.spawnError || 'Git 未响应').slice(0, 500));
  return r.stdout;
}

export async function canSnapshot(cwd: string) {
  return (await G.isGitRepo(cwd)) && (await G.atRepoRoot(cwd)) && !(await G.unmergedFiles(cwd)).length;
}

const excluded =
  /(^|\/)(?:\.git|node_modules|\.env(?:\..*)?|\.npmrc|\.venv|\.cache|\.next|\.DS_Store|.*\.(?:pem|key|p12|sqlite3?|db))($|\/)/i;
function safeName(file: string) {
  return (
    file &&
    !file.includes('\\') &&
    (process.platform !== 'win32' || !invalidWindowsName(file)) &&
    !file.includes('\ufffd') &&
    !file.split('/').some((p) => !p || p === '.' || p === '..')
  );
}

async function inventory(dir: string) {
  const names = (await git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']))
    .split('\0')
    .filter(Boolean)
    .sort();
  const files = new Map<string, string>();
  let total = 0;
  const root = await realpath(dir);
  for (const f of names) {
    if (!safeName(f)) throw new Error('快照不支持该路径，请改用原目录执行。');
    if (excluded.test(f)) continue;
    const path = join(root, f);
    const info = await lstat(path, { bigint: true }).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!info) continue; // deleted tracked file
    if (!info.isFile() || (await realpath(path)) !== path)
      throw new Error('快照不复制链接或子模块，请改用原目录执行。' + f);
    total += Number(info.size);
    if (files.size >= 30000 || total > 512 * 1024 * 1024)
      throw new Error('项目超过快照限制（3 万文件或 512 MB），请改用原目录或干净的 Git 工作区。');
    files.set(f, [info.ino, info.ctimeNs, info.size, info.mode].join('/'));
  }
  return files;
}

// The project index may change without changing any file on disk (git add).
async function stamp(cwd: string, files: Map<string, string>) {
  const index = await git(cwd, ['ls-files', '--stage', '-z']);
  return createHash('sha256')
    .update(JSON.stringify([await G.branchRef(cwd), await G.headSha(cwd), index, [...files]]))
    .digest('hex');
}

// Git objects for uncommitted content live ONLY in the private temporary repository.
export async function prepareSnapshot(cwd: string, dir: string, signal?: AbortSignal) {
  if (!(await canSnapshot(cwd)) || resolve(dir).startsWith(resolve(cwd) + sep))
    throw new Error('当前目录无法使用快照隔离，请检查仓库根目录、冲突和存储位置。');
  const initial = await inventory(cwd);
  const fingerprint = await stamp(cwd, initial);
  // Keep just the private object database for later comparison and reversal. The
  // initial checkout duplicates the entire project and isn't needed by linked worktrees.
  const staging = await mkdtemp(join(dirname(dir), 'snapshot-'));
  try {
    for (const file of initial.keys()) {
      signal?.throwIfAborted();
      const dest = join(staging, file);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(cwd, file), dest);
    }
    await G.initRepo(staging);
    await git(staging, ['add', '-f', '-A']);
    await G.commitAll(staging, 'Snapshot before Agent Hub run');
    await git(staging, ['config', 'core.bare', 'true']);
    await rename(join(staging, '.git'), dir);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const base = await G.headSha(dir);
  if (!base) throw new Error('快照初始化失败');
  return { fingerprint, publish: (sha: string) => applySnapshot(cwd, dir, fingerprint, base, sha, signal) };
}

const diffArgs = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv'];
export const snapshotName = (name: string) => !!safeName(name) && !excluded.test(name);

export async function snapshotChanges(cwd: string, dir: string, expected: string, base: string, sha: string) {
  const initial = await inventory(cwd);
  if ((await stamp(cwd, initial)) !== expected)
    throw new Error('原项目已改变（文件、分支或暂存区），已停止回写并保留现有文件。');
  const modes = (await git(dir, [...diffArgs, '--raw', '-z', base, sha, '--'])).split('\0');
  const changes = [];
  for (let i = 0; i < modes.length - 1; i += 2) {
    const match = /^:(100644|100755|000000) (100644|100755|000000) /.exec(modes[i]);
    if (!match) throw new Error('快照不回写符号链接或子模块。');
    const file = modes[i + 1];
    if (!snapshotName(file)) throw new Error('快照不支持回写此文件 ' + file);
    const existing = await lstat(join(cwd, file)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (existing && !initial.has(file)) throw new Error('文件已存在，停止回写 ' + file);
    changes.push({ file, before: match[1], after: match[2] });
  }
  if (!changes.length) throw new Error('没有可交付的快照改动');
  return changes;
}

// The CLI can apply the reviewed patch directly. Manual review additionally saves
// byte-exact originals and a durable intent before writing anything to the project.
export async function applySnapshot(
  cwd: string,
  dir: string,
  expected: string,
  base: string,
  sha: string,
  signal?: AbortSignal,
) {
  const touched = await snapshotChanges(cwd, dir, expected, base, sha);
  // git apply may recreate a private file with the process default mode.
  // Manual snapshots use byte-exact backups instead of this fast path.
  for (const { file, before } of touched) {
    if (before === '000000') continue;
    const info = await lstat(join(cwd, file));
    checkCheckoutMode(info.mode, (before === '100755' ? 0o777 : 0o666) & ~process.umask());
  }
  const temp = await mkdtemp(join(dirname(dir), 'apply-'));
  try {
    const patch = join(temp, 'delivery.patch');
    await git(dir, [...diffArgs, '--binary', '--src-prefix=a/', '--dst-prefix=b/', '--output=' + patch, base, sha, '--']);
    if (!(await stat(patch)).size) throw new Error('没有可交付的快照改动');
    const apply = ['apply', '--whitespace=nowarn'];
    await git(cwd, [...apply, '--check', patch]);
    if ((await snapshotFingerprint(cwd)) !== expected) throw new Error('原项目已改变，已停止回写。');
    signal?.throwIfAborted();
    // No --index, --3way, --reject or --unsafe-paths.
    await git(cwd, [...apply, patch]);
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

export async function snapshotFingerprint(cwd: string) {
  return stamp(cwd, await inventory(cwd));
}

/** A reverted delivery can retain its pinned review branch but no live checkout. */
export async function checkUnusedSnapshot(dir: string, base: string, reverted?: { branch: string; head: string }) {
  const refs = (await git(dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).trim().split('\n');
  const allowed = new Set(['refs/heads/main ' + base]);
  if (reverted) allowed.add('refs/heads/' + reverted.branch + ' ' + reverted.head);
  if (
    (await git(dir, ['rev-parse', '--is-bare-repository'])).trim() !== 'true' ||
    (await G.headSha(dir)) !== base ||
    !refs.includes('refs/heads/main ' + base) || refs.some(ref => !allowed.has(ref)) ||
    (await git(dir, ['worktree', 'list', '--porcelain'])).trim() !== 'worktree ' + (await realpath(dir)).split(sep).join('/') + '\nbare'
  ) {
    throw new Error('快照仍有关联的任务或分支，已保留副本。');
  }
}

/** Delete a discarded private object store only when no other worktree or task ref relies on it. */
export async function dropSnapshot(dir: string, base: string) {
  await checkUnusedSnapshot(dir, base);
  await rm(dir, { recursive: true, force: true });
}
