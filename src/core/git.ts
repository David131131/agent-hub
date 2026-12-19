import { runCommand } from './exec.js';

async function git(cwd: string, args: string[]) {
  const r = await runCommand('git', args, { cwd, timeoutMs: 120_000 });
  return { ok: r.exitCode === 0 && !r.timedOut, out: r.stdout.trimEnd(), err: (r.stderr.trim() || r.spawnError) ?? '' };
}

/** `-c` flags so commits work even where the user never set a git identity. */
const identityCache = new Map<string, string[]>();
async function identity(cwd: string): Promise<string[]> {
  const cached = identityCache.get(cwd);
  if (cached) return cached;
  const email = await git(cwd, ['config', 'user.email']);
  const args = email.ok && email.out ? [] : ['-c', 'user.name=Agent Hub', '-c', 'user.email=agent-hub@localhost'];
  identityCache.set(cwd, args);
  return args;
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  return r.ok && r.out === 'true';
}

export async function atRepoRoot(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['rev-parse', '--show-prefix']);
  return r.ok && !r.out;
}

export async function headSha(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', 'HEAD']);
  return r.ok ? r.out : undefined;
}

export async function isClean(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['status', '--porcelain']);
  return r.ok && r.out === '';
}

export async function initRepo(cwd: string): Promise<void> {
  const init = await git(cwd, ['init', '-b', 'main']);
  if (!init.ok) throw new Error('初始化失败：' + init.err);
  const commit = await git(cwd, [
    ...(await identity(cwd)),
    'commit',
    '--allow-empty',
    '-m',
    'Initial commit (Agent Hub)',
  ]);
  if (!commit.ok) throw new Error('初始化提交失败：' + commit.err);
}

export async function addWorktree(repo: string, path: string, branch: string, base: string): Promise<void> {
  const r = await git(repo, ['worktree', 'add', '-b', branch, path, base]);
  if (!r.ok) throw new Error(`创建 worktree 失败：${r.err}`);
}

export async function removeWorktree(repo: string, path: string): Promise<void> {
  const r = await git(repo, ['worktree', 'remove', path]);
  if (!r.ok) throw new Error(`工作目录已保留 ${path}：${r.err}`);
}

export async function deleteBranch(repo: string, branch: string): Promise<void> {
  const r = await git(repo, ['branch', '-D', branch]);
  if (!r.ok) throw new Error(`分支已保留 ${branch}：${r.err}`);
}

/** Stage and commit everything. Returns false when there was nothing to commit. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  const staged = await git(cwd, ['add', '-A']);
  if (!staged.ok) throw new Error('暂存失败：' + staged.err);
  if (await isClean(cwd)) return false;
  const r = await git(cwd, [...(await identity(cwd)), 'commit', '-m', message]);
  if (!r.ok) throw new Error(`提交失败：${r.err || r.out || 'Git 拒绝提交'}`);
  if (!(await isClean(cwd))) throw new Error('提交后仍有未保存的改动');
  return true;
}

export async function changedFiles(cwd: string, from: string, to = 'HEAD'): Promise<string[]> {
  const r = await git(cwd, ['diff', '--name-only', '-z', `${from}..${to}`]);
  if (!r.ok) throw new Error('无法核对改动：' + r.err);
  return r.out.split('\0').filter(Boolean);
}

/** Files changed in the working tree (tracked and untracked). */
export async function dirtyFiles(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames']);
  return r.ok && r.out
    ? r.out
        .split('\0')
        .filter(Boolean)
        .map((l) => l.slice(3))
    : [];
}

export async function unmergedFiles(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['diff', '--name-only', '--diff-filter=U']);
  return r.ok && r.out ? r.out.split('\n') : [];
}

export async function merge(cwd: string, branch: string, message: string) {
  const r = await git(cwd, [...(await identity(cwd)), 'merge', '--no-ff', '-m', message, branch]);
  if (r.ok) return { ok: true as const, conflicts: [] as string[] };
  return { ok: false as const, conflicts: await unmergedFiles(cwd), error: r.err || r.out };
}

export async function finishMerge(cwd: string): Promise<boolean> {
  if (!(await git(cwd, ['add', '-A'])).ok) return false;
  const r = await git(cwd, [...(await identity(cwd)), 'commit', '--no-edit']);
  return r.ok;
}

export async function abortMerge(cwd: string): Promise<void> {
  await git(cwd, ['merge', '--abort']);
  if (!(await isClean(cwd)) || (await git(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).ok) {
    throw new Error('合并未能安全中止，已保留候选目录，请检查 Git 状态。');
  }
}

export async function branchRef(cwd: string) {
  return (await git(cwd, ['symbolic-ref', '-q', 'HEAD'])).out;
}

export async function publish(cwd: string, base: string, ref: string, candidate: string) {
  if ((await headSha(cwd)) !== base || (await branchRef(cwd)) !== ref || !(await isClean(cwd))) {
    throw new Error('运行期间原项目有改动或已切换分支，保留候选版本供检查。');
  }
  const r = await git(cwd, ['merge', '--ff-only', '--no-overwrite-ignore', candidate]);
  if (!r.ok || (await headSha(cwd)) !== candidate || !(await isClean(cwd))) {
    throw new Error('无法确认交付，检查 Git 状态：' + (r.err || r.out));
  }
}

export async function diffStats(cwd: string, base: string) {
  const r = await git(cwd, ['diff', '--numstat', base, 'HEAD']);
  if (!r.ok) throw new Error('无法读取改动统计：' + r.err);
  let added = 0,
    removed = 0;
  for (const line of r.out.split('\n')) {
    const [a, d] = line.split('\t');
    added += Number(a) || 0;
    removed += Number(d) || 0;
  }
  return { added, removed };
}

export async function isAncestor(cwd: string, base: string, sha: string) {
  return (await git(cwd, ['merge-base', '--is-ancestor', base, sha])).ok;
}
