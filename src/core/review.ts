import { checkCandidateState, checkWorkCheckout } from './candidateState.js';
import { assertProject, assertRunProject, projectKey } from './projectIdentity.js';
import { canonicalPath } from './windowsPaths.js';
import { unlink } from 'node:fs/promises';
import { restoreDirect } from './directUndo.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { atomicJson, hubHome } from './configFiles.js';
import type { RunResult } from './executor.js';
import { dropSnapshot } from './snapshotRun.js';
import { applyDecision, finishDecision, hasReviewIntent, inspectIntent, type ReviewRecovery } from './reviewIntent.js';
import * as G from './git.js';

export type { ReviewRecovery } from './reviewIntent.js';
export type ReviewAction = 'accept' | 'discard' | 'undo';
export const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export function workRoot(cwd: string, id: string) {
  const repoKey = basename(cwd) + '-' + createHash('sha1').update(cwd).digest('hex').slice(0, 8);
  return join(hubHome(), 'worktrees', repoKey, id);
}
export function deliveryRecord(id: string) {
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(id)) throw new Error('无效运行编号。');
  const dir = join(hubHome(), 'runs', id);
  const planFile = join(dir, 'plan.json');
  const { cwd, projectKey } = JSON.parse(readFileSync(planFile, 'utf8')) as { cwd: string; projectKey?: string };
  const file = join(dir, 'result.json');
  const run = JSON.parse(readFileSync(file, 'utf8')) as RunResult & { snapshotBackupKey?: string };
  const d = run.delivery;
  if (
    !d ||
    run.runId !== id ||
    run.logDir !== dir ||
    !cwd ||
    resolve(cwd) !== cwd ||
    (run.reviewRoot && canonicalPath(cwd) !== run.reviewRoot)
  )
    throw new Error('项目路径或交付记录已改变。');
  const identity = assertRunProject(cwd, planFile, projectKey);
  return { file, cwd, run, d, identity };
}

export function reviewRecord(id: string) {
  const { file, cwd, run, d, identity } = deliveryRecord(id);
  const range = d.comparison;
  if (
    !range ||
    !['worktree', 'snapshot'].includes(run.mode) ||
    run.mode !== range.mode ||
    !objectId.test(range.base) ||
    !objectId.test(range.head) ||
    range.head === range.base ||
    (run.mode === 'worktree' && run.startSha !== range.base) ||
    canonicalPath(cwd) !== run.reviewRoot ||
    typeof run.ref !== 'string'
  )
    throw new Error('项目路径或交付记录已改变，无法核对版本。');
  assertPrivatePath(run.logDir);
  const root = workRoot(cwd, id);
  const repo = run.mode === 'snapshot' ? join(root, '_source.git-copy') : cwd;
  const target = join(root, '_delivery');
  const branch = 'agent-hub/' + id + '/_delivery';
  return { file, cwd, run, d, identity, range, repo, target, branch };
}

export type ReviewRecord = ReturnType<typeof reviewRecord>;

function assertPrivatePath(path: string) {
  const home = hubHome();
  if (canonicalPath(path) !== join(canonicalPath(home), relative(home, path)))
    throw new Error('候选版本路径已改变，停止处理。');
}

export async function checkCandidate(record: ReviewRecord, decision = false) {
  const { cwd, d, target, repo, branch, range } = record;
  assertPrivatePath(target);
  if (repo !== cwd) assertPrivatePath(repo);
  if (d.candidateDir !== target || d.candidate !== branch) throw new Error('候选目录或分支不符。');
  const revision = await G.rootRevision(target);
  const changed = () => new Error('候选目录有改动或版本不符，已保留现场。请先检查候选目录。');
  if (!revision || revision.ref !== 'refs/heads/' + branch || revision.head !== range.head) throw changed();
  const [clean, descendant] = await Promise.all([
    G.isClean(target),
    G.isAncestor(repo, range.base, range.head),
  ]);
  if (!clean || !descendant || (repo !== cwd && (await G.headSha(repo)) !== range.base)) throw changed();
  await checkCandidateState(target, record.run.logDir, range.head, range.base, d.verification.files, decision);
}

export async function reviewRecovery(id: string): Promise<ReviewRecovery | undefined> {
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(id)) throw new Error('无效运行编号。');
  try {
    if (!hasReviewIntent(join(hubHome(), 'runs', id))) return;
    return (await inspectIntent(reviewRecord(id))).recovery;
  } catch (error) {
    return { reason: '项目可能已更新，已保留恢复文件。请检查项目后重试。' + (error as Error).message, actions: [] };
  }
}

// Only the last round still owns the live branch. Older rounds are independent
// review copies. Never clean a checkout with new work or ignored local files.
async function releaseWorkCheckout(record: ReviewRecord, owner: string, checkout: { runId: string; key: string }) {
  const { cwd, range, identity, run } = record;
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(checkout.runId) || !checkout.key) return;
  const path = join(workRoot(cwd, checkout.runId), 'work');
  if (!existsSync(path) || projectKey(path) !== checkout.key || await G.headSha(path) !== range.head) return;
  const { ownsWorkCheckout } = await import('./workSessions/combination.js');
  if (!ownsWorkCheckout(record, owner, checkout)) return;
  const { checkedTaskTree } = await import('./recovery.js');
  const { branch } = await checkedTaskTree(cwd, 'work', checkout.runId, range.head, cwd);
  if (!(await G.isClean(path))) throw Error('工作目录存在额外修改。');
  await checkWorkCheckout(path, run.logDir);
  await G.checkCandidateCleanup(path, run.logDir, range.head);
  if (!ownsWorkCheckout(record, owner, checkout)) return;
  assertProject(cwd, identity);
  assertProject(path, checkout.key);
  await G.removeCandidate(cwd, path, branch, range.head);
}

const active = new Set<string>();
/** Re-read after confirmation. No path, ref or Git argument comes from the renderer. */
export async function decideReview(cwd: string, id: string, head: string, action: ReviewAction) {
  if (action === 'undo') {
    const { file, cwd: original, run, d, identity } = deliveryRecord(id);
    if (run.mode === 'in-place') {
      const root = run.reviewRoot;
      if (
        !root ||
        cwd !== original ||
        active.has(root) ||
        !['completed', 'partial', 'failed', 'cancelled'].includes(d.outcome) ||
        !d.undoKey ||
        d.undoKey !== head
      )
        throw new Error('此运行无法撤销或已经处理。');
      active.add(root);
      try {
        if (canonicalPath(run.logDir) !== join(canonicalPath(hubHome()), 'runs', id))
          throw new Error('恢复点位置已变化。');
        await restoreDirect(root, run.logDir, d.recovery?.undoFiles ?? d.verification.files, head, identity);
        d.published = false;
        d.outcome = 'reverted';
        run.ok = false;
        atomicJson(file, run);
        await unlink(join(run.logDir, 'undo.json')).catch(() => {});
        return run;
      } finally {
        active.delete(root);
      }
    }
  }
  const record = reviewRecord(id);
  const { file, run, d, range, repo, target, branch } = record;
  if (record.cwd !== cwd || range.head !== head || active.has(run.reviewRoot!))
    throw new Error('项目或审阅版本不匹配，或正在处理。');
  const undo = action === 'undo';
  const { workSessionId, workSourceOwner = workSessionId, workInputs, workCandidateKey, workCheckout, desktopRepairSource: origin } =
    JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8'));
  if (workSessionId && d.outcome === 'pending' && (!workCandidateKey || projectKey(target) !== workCandidateKey))
    throw Error('工作会话候选目录已被替换，请重新核对。');
  if (
    undo && d.published
      ? !['completed', 'partial'].includes(d.outcome) ||
        (run.mode === 'worktree' && run.publishedSha !== head)
      : d.published ||
        d.outcome !== 'pending' ||
        !['accept', 'discard', 'undo'].includes(action) ||
        !['passed', 'unverified', ...(workSessionId && action === 'discard' ? ['failed'] : [])].includes(d.verification.status) ||
        d.error ||
        !run.results.some((r) => r.ok)
  )
    throw new Error('此记录已处理或不允许该操作，请刷新。');
  active.add(run.reviewRoot!);
  try {
    const inspection = await inspectIntent(record);
    if (inspection.recovery && !inspection.recovery.actions.includes(action))
      throw new Error(inspection.recovery.reason);
    if (undo && !d.published && !inspection.recovery)
      throw new Error('此记录已处理或不允许该操作，请刷新。');
    const cleanup = d.outcome === 'pending' ? { ...record, d: { ...d } } : undefined;
    if (!undo && inspection.state !== 'applied') await checkCandidate(record, true);
    if (action === 'accept' && inspection.state !== 'applied') {
      // A stale aggregate must never authorize a failed or incomplete check.
      // Baseline failures and earlier repair attempts are not final checks.
      const { checks, status } = d.verification;
      if (checks?.some(c => c.state === 'failed' || (status === 'passed' && c.state !== 'passed')))
        throw Error('验收明细与汇总不符，请核对失败或未完成的检查后再采纳。');
      if (workInputs !== undefined) {
        const { validateCombination } = await import('./workSessions/combination.js');
        await validateCombination(record, workSessionId, workInputs);
      } else if (workSessionId) {
        const { assertLatestWorkCandidate } = await import('./workSessions/combination.js');
        assertLatestWorkCandidate(record, workSessionId, workCandidateKey);
      }
      // A new repair can be based on a still-pending candidate. Re-check it
      // even when acceptance comes from history instead of the repair panel.
      if (origin !== undefined) {
        const { inspectRepairSource } = await import('./desktopRepair.js');
        // A discarded older round may no longer have a checkout. Its reviewed
        // descendant still contains the full patch and must match the pinned origin.
        const parent = workSessionId && origin?.runId ? reviewRecord(origin.runId) : undefined;
        let current;
        if (parent?.d.outcome === 'discarded') {
          const plan = JSON.parse(readFileSync(join(parent.run.logDir, 'plan.json'), 'utf8'));
          if (parent.cwd !== cwd || parent.identity !== record.identity || parent.run.mode !== 'worktree' ||
              plan.workSessionId !== workSourceOwner || plan.workCandidateKey !== origin.candidateKey ||
              parent.range.head !== origin.head || parent.range.base !== origin.base || parent.run.ref !== origin.ref)
            throw Error('前一轮候选与当前工作记录不匹配。');
          const base = await inspectRepairSource(cwd, undefined, workSessionId);
          current = { ...base, head: parent.range.head, candidateKey: plan.workCandidateKey };
        } else {
          current = await inspectRepairSource(cwd, origin?.runId, workSourceOwner);
        }
        if (!origin || current.base !== range.base || current.key !== record.identity ||
            current.key !== origin.key || current.head !== origin.head || current.ref !== origin.ref ||
            current.base !== origin.base || current.candidateKey !== origin.candidateKey ||
            !(await G.isAncestor(repo, current.head, head)))
          throw Error('候选所基于的版本已经变化，无法采纳。请重新检查。');
      }
    }
    let intent = inspection.intent;
    if (action !== 'discard') {
      if (run.mode === 'snapshot') assertPrivatePath(repo);
      if (!(await G.atRepoRoot(cwd)) || !(await G.isAncestor(repo, range.base, head)))
        throw new Error('无法核对项目版本。');
      intent = await applyDecision(record, action, inspection);
    }
    assertProject(cwd, record.identity);
    d.published = action === 'accept';
    d.outcome = undo
      ? 'reverted'
      : action === 'discard'
        ? 'discarded'
        : run.results.every((r) => r.ok)
          ? 'completed'
          : 'partial';
    run.ok = d.outcome === 'completed';
    if (cleanup) {
      delete d.candidate;
      delete d.candidateDir;
    }
    // Never clear recovery data, refs or checkouts before the result is durable.
    try {
      atomicJson(file, run);
    } catch (error) {
      if (!intent) throw error;
      throw new Error('项目可能已更新，未能保存结果。已保留恢复文件，请重新打开审阅。' + (error as Error).message);
    }
    try {
      await finishDecision(record, intent);
      if (cleanup) {
        // Recheck the checkout after persistence, including files Git would silently delete.
        await checkCandidate(cleanup, true);
        await G.checkCandidateCleanup(target, run.logDir, head);
        assertProject(cwd, record.identity);
        if (run.mode === 'snapshot' && action !== 'discard') await G.removeWorktree(repo, target);
        else {
          await G.removeCandidate(repo, target, branch, head);
          if (run.mode === 'snapshot' && run.results.every((r) => r.ok)) await dropSnapshot(repo, range.base);
          if (workSessionId && workCheckout && run.mode === 'worktree')
            await releaseWorkCheckout(record, workSessionId, workCheckout);
        }
      }
    } catch (error) {
      if (cleanup && existsSync(target)) {
        d.candidate = branch;
        d.candidateDir = target;
      }
      d.cleanupWarning = '已记录审阅结果，未清理的文件已保留。' + (error as Error).message;
      atomicJson(file, run);
    }
    return run;
  } finally {
    active.delete(run.reviewRoot!);
  }
}
