import { runCommand } from './exec.js';

async function git(cwd: string, args: string[]) {
  const r = await runCommand('git', args, { cwd, timeoutMs: 120_000 });
  return { ok: r.exitCode === 0, out: r.stdout.trim(), err: (r.stderr.trim() || r.spawnError) ?? '' };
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

export async function headSha(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', 'HEAD']);
  return r.ok ? r.out : undefined;
}

export async function isClean(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['status', '--porcelain']);
  return r.ok && r.out === '';
}

export async function initRepo(cwd: string): Promise<void> {
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, [...(await identity(cwd)), 'commit', '--allow-empty', '-m', 'Initial commit (Agent Hub)']);
}

export async function addWorktree(repo: string, path: string, branch: string, base: string): Promise<void> {
  const r = await git(repo, ['worktree', 'add', '-b', branch, path, base]);
  if (!r.ok) throw new Error(`创建 worktree 失败：${r.err}`);
}

export async function removeWorktree(repo: string, path: string): Promise<void> {
  await git(repo, ['worktree', 'remove', '--force', path]);
  await git(repo, ['worktree', 'prune']);
}

export async function deleteBranch(repo: string, branch: string): Promise<void> {
  await git(repo, ['branch', '-D', branch]);
}

/** Stage and commit everything. Returns false when there was nothing to commit. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  await git(cwd, ['add', '-A']);
  if (await isClean(cwd)) return false;
  const r = await git(cwd, [...(await identity(cwd)), 'commit', '-m', message]);
  if (!r.ok) throw new Error(`提交失败：${r.err}`);
  return true;
}

export async function changedFiles(cwd: string, from: string, to = 'HEAD'): Promise<string[]> {
  const r = await git(cwd, ['diff', '--name-only', `${from}..${to}`]);
  return r.ok && r.out ? r.out.split('\n') : [];
}

/** Files changed in the working tree (tracked and untracked). */
export async function dirtyFiles(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['status', '--porcelain']);
  return r.ok && r.out ? r.out.split('\n').map((l) => l.slice(3)) : [];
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
  await git(cwd, ['add', '-A']);
  const r = await git(cwd, [...(await identity(cwd)), 'commit', '--no-edit']);
  return r.ok;
}

export async function abortMerge(cwd: string): Promise<void> {
  await git(cwd, ['merge', '--abort']);
}
