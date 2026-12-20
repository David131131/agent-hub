import { copyFile, lstat, mkdir, realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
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

// Git objects for uncommitted content live ONLY in the private temporary repository.
export async function prepareSnapshot(cwd: string, dir: string, signal?: AbortSignal) {
  if (!(await canSnapshot(cwd)) || resolve(dir).startsWith(resolve(cwd) + sep))
    throw new Error('当前目录无法使用快照隔离，请检查仓库根目录、冲突和存储位置。');
  const ref = await G.branchRef(cwd);
  const head = await G.headSha(cwd);
  const initial = await inventory(cwd);
  await mkdir(dir, { mode: 0o700 });
  for (const file of initial.keys()) {
    signal?.throwIfAborted();
    const dest = join(dir, file);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(cwd, file), dest);
  }
  await G.initRepo(dir);
  // Include tracked files ignored by local rules too. No .git or ignored untracked files were copied.
  await git(dir, ['add', '-f', '-A']);
  await G.commitAll(dir, 'Snapshot before Agent Hub run');
  const base = await G.headSha(dir);
  if (!base) throw new Error('快照初始化失败');
  return async (candidate: string, sha: string) => {
    const files = await G.changedFiles(candidate, base, sha);
    for (const file of files) {
      if (!safeName(file) || excluded.test(file)) throw new Error('快照不支持回写此文件 ' + file);
      const dest = join(cwd, file);
      const existing = await lstat(dest).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (existing && !initial.has(file)) throw new Error('文件已存在，停止回写 ' + file);
      const src = await lstat(join(candidate, file)).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (src && !src.isFile()) throw new Error('快照不回写符号链接 ' + file);
    }
    const patch = join(dirname(dir), 'delivery.patch');
    await git(candidate, [
      'diff',
      '--binary',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--output=' + patch,
      base,
      sha,
      '--',
    ]);
    if (!(await stat(patch)).size) throw new Error('没有可交付的快照改动');
    const apply = ['apply', '--whitespace=nowarn'];
    await git(cwd, [...apply, '--check', patch]);
    const current = await inventory(cwd);
    if (
      ref !== (await G.branchRef(cwd)) ||
      head !== (await G.headSha(cwd)) ||
      current.size !== initial.size ||
      [...initial].some(([f, v]) => current.get(f) !== v)
    ) {
      throw new Error('运行期间原项目已改变，已停止回写并保留候选版本。');
    }
    signal?.throwIfAborted();
    // No --index, --3way, --reject or --unsafe-paths. Git checks the complete patch before applying.
    await git(cwd, [...apply, patch]);
  };
}
