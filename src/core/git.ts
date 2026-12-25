import { checkCheckout } from './checkoutGuard.js';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runCommand } from './exec.js';
import { atomicJson, readJson } from './configFiles.js';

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

// Read the prefix, object and symbolic ref together. Never cache across approvals
// or reuse the result for the later dirty-tree check.
export async function rootRevision(cwd: string) {
  const r = await git(cwd, ['rev-parse', '--show-prefix', 'HEAD', '--symbolic-full-name', 'HEAD']);
  if (!r.ok || r.err) return;
  const lines = r.out.split(/\r?\n/);
  if (lines.length !== 3 || lines[0] || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(lines[1]) ||
      !lines[2].startsWith('refs/heads/')) return;
  return { head: lines[1], ref: lines[2] };
}

export async function headSha(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', 'HEAD']);
  return r.ok ? r.out : undefined;
}

export async function hasBranchAt(cwd: string, branch: string, sha: string) {
  const ref = await git(cwd, ['rev-parse', '--verify', 'refs/heads/' + branch]);
  return ref.ok && ref.out === sha;
}

export async function isClean(cwd: string): Promise<boolean> {
  const r = await git(cwd, [
    '-c',
    'core.fsmonitor=false',
    'status',
    '--porcelain',
    '--untracked-files=normal',
    '--ignore-submodules=none',
  ]);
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

// git worktree remove silently deletes ignored files even without --force. Remember
// the cache present at verification, without opening it or logging its filenames.
async function ignoredStamp(path: string, head: string) {
  const result = await git(path, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']);
  const names = result.out.split('\0').filter(Boolean).sort();
  if (!result.ok || names.length > 30000) throw new Error('无法核对候选目录中的忽略文件。');
  if (!names.length) return undefined;
  const hash = createHash('sha256').update(head);
  const root = await realpath(path);
  for (const name of names) {
    const file = join(root, name);
    const info = await lstat(file, { bigint: true });
    if (!info.isFile() || (await realpath(file)) !== file)
      throw new Error('候选目录包含无法核对的忽略文件。');
    hash.update(JSON.stringify([name, String(info.ino), String(info.ctimeNs), String(info.size), String(info.mode)]));
  }
  return hash.digest('hex');
}

export async function rememberCandidateIgnored(path: string, logDir: string, head: string) {
  try {
    const stamp = await ignoredStamp(path, head);
    if (stamp) atomicJson(join(logDir, 'candidate-ignored.json'), { stamp });
  } catch {
    // Without a matching stamp, cleanup keeps the entire checkout.
  }
}

export async function checkCandidateCleanup(path: string, logDir: string, head: string) {
  const stamp = await ignoredStamp(path, head);
  if (stamp && readJson(join(logDir, 'candidate-ignored.json')).stamp !== stamp)
    throw new Error('候选目录中有新增、改动或无法核对的忽略文件。');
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
  const r = await git(cwd, ['diff', '--no-renames', '--name-only', '-z', `${from}..${to}`, '--']);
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
  // Only accept an explicitly staged resolution. Never sweep unrelated files into a merge.
  const unstaged = await git(cwd, ['diff', '--quiet']);
  const extra = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!unstaged.ok || !extra.ok || extra.out || (await unmergedFiles(cwd)).length) return false;
  const markers = await git(cwd, ['diff', '--cached', '--check']);
  if (!markers.ok) return false;
  const r = await git(cwd, [...(await identity(cwd)), 'commit', '--no-edit']);
  return r.ok;
}

/** Repair in a disposable, detached tree. Never reset or clean the user's project. */
export async function repairTree(cwd: string) {
  const base = await headSha(cwd);
  if (!base || !(await isClean(cwd))) throw new Error('候选目录已改变，无法开始修复。');
  const path = await mkdtemp(join(tmpdir(), 'agent-hub-repair-'));
  const created = await git(cwd, ['worktree', 'add', '--detach', path, base]);
  if (!created.ok) {
    await rmdir(path).catch(() => {});
    throw new Error('无法隔离本轮修复 ' + created.err);
  }
  return {
    path,
    async accept(sha: string) {
      if (
        (await headSha(cwd)) !== base ||
        !(await isClean(cwd)) ||
        !(await isClean(path)) ||
        (await headSha(path)) !== sha
      )
        throw new Error('修复目录或候选版本已改变，停止交付。');
      const updated = await git(cwd, ['merge', '--ff-only', '--no-overwrite-ignore', sha]);
      if (!updated.ok || (await headSha(cwd)) !== sha) throw new Error('无法合入修复 ' + updated.err);
    },
    async dispose() {
      const result = await git(cwd, ['worktree', 'remove', '--force', path]);
      if (!result.ok) throw new Error('临时修复目录已保留 ' + path);
    },
  };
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

export async function assertPublishable(cwd: string, base: string, ref: string) {
  const revision = await rootRevision(cwd);
  if (!revision || revision.head !== base || revision.ref !== ref || !(await isClean(cwd))) {
    throw new Error('原项目有新改动、提交或已切换分支，操作已停止。请先核对项目。');
  }
}

export async function publish(cwd: string, base: string, ref: string, candidate: string) {
  await assertPublishable(cwd, base, ref);
  await checkCheckout(cwd, base, candidate);
  await assertPublishable(cwd, base, ref);
  const r = await git(cwd, ['merge', '--ff-only', '--no-overwrite-ignore', candidate]);
  if (!r.ok || (await headSha(cwd)) !== candidate || !(await isClean(cwd))) {
    throw new Error('无法确认交付，检查 Git 状态：' + (r.err || r.out));
  }
}

export async function diffStats(cwd: string, base: string) {
  const r = await git(cwd, ['diff', '--no-renames', '--numstat', base, 'HEAD', '--']);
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

/** Restore the exact start tree with a forward commit, preserving the run and all earlier history. */
export async function prepareUndo(cwd: string, base: string, head: string, runId: string) {
  const commit = await git(cwd, [
    ...(await identity(cwd)),
    'commit-tree',
    base + '^{tree}',
    '-p',
    head,
    '-m',
    'Revert Agent Hub delivery ' + runId,
  ]);
  if (!commit.ok) throw new Error('无法创建回滚提交 ' + commit.err);
  return commit.out;
}

export async function isUndo(cwd: string, base: string, head: string, sha: string) {
  const commit = await git(cwd, ['show', '-s', '--format=%P %T', sha]);
  const tree = await git(cwd, ['rev-parse', base + '^{tree}']);
  return commit.ok && tree.ok && commit.out === head + ' ' + tree.out;
}

export async function removeCandidate(repo: string, path: string, branch: string, head: string) {
  await removeWorktree(repo, path);
  const removed = await git(repo, ['update-ref', '-d', 'refs/heads/' + branch, head]);
  if (!removed.ok) throw new Error('候选分支已改变，已保留分支。');
}
