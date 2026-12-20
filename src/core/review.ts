import { canonicalPath } from './windowsPaths.js';
import { unlink } from 'node:fs/promises';
import { restoreDirect } from './directUndo.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { atomicJson, hubHome } from './configFiles.js';
import type { RunResult } from './executor.js';
import { applySnapshot, dropSnapshot, snapshotFingerprint } from './snapshotRun.js';
import * as G from './git.js';

export type ReviewAction = 'accept' | 'discard' | 'undo';
export const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export function workRoot(cwd: string, id: string) {
  const repoKey = basename(cwd) + '-' + createHash('sha1').update(cwd).digest('hex').slice(0, 8);
  return join(hubHome(), 'worktrees', repoKey, id);
}
export function deliveryRecord(id: string) {
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(id)) throw new Error('无效运行编号。');
  const dir = join(hubHome(), 'runs', id);
  const { cwd } = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8')) as { cwd: string };
  const file = join(dir, 'result.json');
  const run = JSON.parse(readFileSync(file, 'utf8')) as RunResult;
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
  return { file, cwd, run, d };
}

export function reviewRecord(id: string) {
  const { file, cwd, run, d } = deliveryRecord(id);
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
  const root = workRoot(cwd, id);
  const repo = run.mode === 'snapshot' ? join(root, '_source.git-copy') : cwd;
  const target = join(root, '_delivery');
  const branch = 'agent-hub/' + id + '/_delivery';
  return { file, cwd, run, d, range, repo, target, branch };
}

export type ReviewRecord = ReturnType<typeof reviewRecord>;

function assertPrivatePath(path: string) {
  const home = hubHome();
  if (canonicalPath(path) !== join(canonicalPath(home), relative(home, path)))
    throw new Error('候选版本路径已改变，停止处理。');
}

export async function checkCandidate(record: ReviewRecord) {
  const { cwd, d, target, repo, branch, range } = record;
  assertPrivatePath(target);
  if (repo !== cwd) assertPrivatePath(repo);
  if (
    d.candidateDir !== target ||
    d.candidate !== branch ||
    !(await G.atRepoRoot(target)) ||
    (await G.branchRef(target)) !== 'refs/heads/' + branch ||
    (await G.headSha(target)) !== range.head ||
    !(await G.isClean(target)) ||
    !(await G.isAncestor(repo, range.base, range.head)) ||
    (repo !== cwd && (await G.headSha(repo)) !== range.base)
  )
    throw new Error('候选目录有改动或版本不符，已保留现场。请先检查候选目录。');
}

const active = new Set<string>();
/** Re-read after confirmation. No path, ref or Git argument comes from the renderer. */
export async function decideReview(cwd: string, id: string, head: string, action: ReviewAction) {
  if (action === 'undo') {
    const { file, cwd: original, run, d } = deliveryRecord(id);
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
        await restoreDirect(root, run.logDir, d.verification.files, head);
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
  if (
    undo
      ? !d.published ||
        !['completed', 'partial'].includes(d.outcome) ||
        (run.mode === 'worktree' && run.publishedSha !== head)
      : d.published ||
        d.outcome !== 'pending' ||
        !['accept', 'discard'].includes(action) ||
        !['passed', 'unverified'].includes(d.verification.status) ||
        d.error ||
        !run.results.some((r) => r.ok)
  )
    throw new Error('此记录已处理或不允许该操作，请刷新。');
  active.add(run.reviewRoot!);
  try {
    if (!undo) await checkCandidate(record);
    if (action !== 'discard') {
      if (!(await G.atRepoRoot(cwd)) || !(await G.isAncestor(repo, range.base, head)))
        throw new Error('无法核对项目版本。');
      if (run.mode === 'snapshot') {
        assertPrivatePath(repo);
        if (!run.snapshotFingerprint) throw new Error('缺少快照校验信息。');
        await applySnapshot(cwd, repo, run.snapshotFingerprint, undo ? head : range.base, undo ? range.base : head);
        if (!undo) {
          // Losing access to the project after apply must not invite applying it twice.
          run.snapshotFingerprint = await snapshotFingerprint(cwd).catch(() => undefined);
          if (!run.snapshotFingerprint) d.cleanupWarning = '已写入项目，但无法核对写入后的快照，请手动检查。';
        }
      } else if (undo) {
        run.revertedSha = await G.undoDelivery(cwd, range.base, run.ref!, head, id);
      } else {
        await G.publish(cwd, range.base, run.ref!, head);
        run.publishedSha = head;
      }
    }
    d.published = action === 'accept';
    d.outcome = undo
      ? 'reverted'
      : action === 'discard'
        ? 'discarded'
        : run.results.every((r) => r.ok)
          ? 'completed'
          : 'partial';
    run.ok = d.outcome === 'completed';
    delete d.candidate;
    delete d.candidateDir;
    // Persist the decision before any housekeeping. Never remove a dirty worktree forcibly.
    atomicJson(file, run);
    if (!undo) {
      try {
        if (run.mode === 'snapshot' && d.published) await G.removeWorktree(repo, target);
        else {
          await G.removeCandidate(repo, target, branch, head);
          if (run.mode === 'snapshot' && run.results.every((r) => r.ok)) await dropSnapshot(repo, range.base);
        }
      } catch (error) {
        d.cleanupWarning = '已记录审阅结果，清理候选目录时遇到问题。' + (error as Error).message;
        atomicJson(file, run);
      }
    }
    return run;
  } finally {
    active.delete(run.reviewRoot!);
  }
}
