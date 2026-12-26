import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sameChecks } from './autonomy/checks.js';
import { isClean, rootRevision } from '../../../src/core/git.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { checkCandidate, reviewRecord } from '../../../src/core/review.js';
import { hasReviewIntent } from '../../../src/core/reviewIntent.js';
import { checkStatus } from '../../../src/core/verification.js';
import type { CoordinatedTask, CoordinationRecord } from '../../src/shared/coordination.js';
import type { WorkCombination, WorkRound, WorkState } from '../../src/shared/workSessions.js';
import type { Ledger } from './coordinationStore.js';
import type { WorkBook } from './store.js';

type Evidence = NonNullable<CoordinatedTask['evidence']>;
type Version = WorkRound | WorkCombination;
const unavailable = '无法核对候选与原检查记录，请在工作会话中核对。';
const outdated = '候选或成员已改变，原检查仅供历史参考。';

function invalidate(t: CoordinatedTask, evidence: 'unknown' | 'stale', message?: string) {
  t.evidence = evidence;
  t.message = message ?? (evidence === 'unknown' ? unavailable : outdated);
  if (t.round) t.round.canReview = false;
}

// Only the original run may supply evidence. A recheck is informational, even
// if it passed; it cannot replace the delivery of the delegated round.
function matchesDelivery(version: Version, book: WorkBook, record: CoordinationRecord, owner: string) {
  const review = reviewRecord(version.id);
  const { d, range, run } = review;
  const plan = JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8'));
  const { grant, tasks } = record;
  if (
    review.cwd !== book.dir ||
    review.identity !== grant.projectKey ||
    run.mode !== 'worktree' ||
    run.ref !== grant.ref ||
    range.base !== grant.base ||
    range.head !== version.head ||
    plan.workSessionId !== owner ||
    plan.desktopRepairSource?.key !== grant.projectKey ||
    plan.desktopRepairSource.base !== grant.base ||
    plan.desktopRepairSource.ref !== grant.ref ||
    !plan.workCandidateKey ||
    hasReviewIntent(run.logDir) ||
    d.error ||
    d.verification.status !== version.verification ||
    checkStatus(d.verification.checks) !== version.verification ||
    !sameChecks(d.verification.checks, version.checks)
  )
    return;
  if ('inputs' in version) {
    if (
      !Array.isArray(plan.workInputs) ||
      plan.workInputs.length !== 2 ||
      tasks.some((task, i) => {
        const input = plan.workInputs[i];
        return (
          input?.id !== task.sessionId ||
          input.runId !== version.inputs[i] ||
          input.head !== version.heads[i] ||
          input.key !== book.entries.get(input.id)?.candidateKey
        );
      })
    )
      return;
  } else {
    const row = book.entries.get(owner);
    const part = run.results[0];
    if (
      !row ||
      row.candidateKey !== plan.workCandidateKey ||
      plan.workInputs ||
      plan.desktopRepairSource.head !== version.from ||
      part?.agent !== row.session.member.id ||
      part.mergedRange?.head !== version.head ||
      part.mergedRange?.base !== version.from
    )
      return;
  }
  if (version.phase === 'published') {
    if (!d.published || d.outcome !== 'completed' || run.publishedSha !== version.head) return;
  } else if (d.published || d.outcome !== 'pending' || projectKey(review.target) !== plan.workCandidateKey) return;
  return review;
}

function staleCombo(combo: WorkCombination) {
  combo.stale = true;
  combo.canReview = false;
  combo.message = '组合版本或检查依据已改变，请在工作会话中核对。';
}

// Work on a detached copy only. Do not poison the live worker, its previous
// reports or the user's ability to inspect a historical version independently.
export async function verifySnapshot(ledger: Ledger, view: WorkState, book: WorkBook, result: CoordinationRecord) {
  const { tasks, grant, combination: combo } = result;
  const group = view.groups?.find((g) => g.combination?.id === combo?.id);
  const current = group?.combination;
  if (combo) {
    if (
      !current ||
      current.stale ||
      current.head !== combo.head ||
      current.verification !== combo.verification ||
      !sameChecks(current.checks, combo.checks) ||
      !grant.combine ||
      tasks.length !== 2 ||
      tasks.some(
        (t, i) =>
          group!.ids[i] !== t.sessionId ||
          current.inputs[i] !== combo.inputs[i] ||
          current.heads[i] !== combo.heads[i] ||
          t.round?.id !== combo.inputs[i] ||
          t.round?.head !== combo.heads[i],
      )
    )
      staleCombo(combo);
    else {
      Object.assign(combo, current);
      if (combo.phase === 'discarded' || combo.phase === 'reverted') staleCombo(combo);
    }
  }
  // A goal publishes the last candidate, not a separate combination.
  // Check the final receipt before treating its head as the project revision.
  const final=tasks.at(-1);
  const end=final?.round;
  let applied = combo?.phase === 'published' && !combo.stale ? combo.head : undefined;
  if (result.progress?.state==='review' && end?.phase==='published' && end.head &&
      end.head===ledger.tasks.at(-1)?.resultHead && final?.sessionId && end.canReview) {
    try {
      if (matchesDelivery(end,book,result,final.sessionId)) applied=end.head;
    } catch { /* The per-round proof below will mark missing evidence. */ }
  }
  // Read the project once per snapshot, and only when there are actual
  // candidates. Ordinary queued/running updates should never launch Git.
  let root: Promise<string | undefined> | undefined;
  const revision = () =>
    (root ??= Promise.all([rootRevision(book.dir), isClean(book.dir)]).then(([r, clean]) =>
      clean && r?.ref === grant.ref ? r.head : undefined,
    ));
  async function prove(v: Version, owner: string): Promise<Evidence> {
    try {
      if (!v.canReview) return 'unknown';
      const review = matchesDelivery(v, book, result, owner);
      if (!review) return 'unknown';
      const published = v.phase === 'published';
      const expected = published ? v.head : (applied ?? grant.base);
      if ((await revision()) !== expected) return 'stale';
      if (!published) {
        try {
          await checkCandidate(review);
        } catch {
          return 'stale';
        }
      }
      // Re-read ownership and outcome after the asynchronous Git checks.
      if (projectKey(book.dir) !== grant.projectKey || !matchesDelivery(v, book, result, owner)) return 'unknown';
      return 'current';
    } catch {
      return 'unknown';
    }
  }

  await Promise.all(
    tasks.map(async (t, i) => {
      const r = t.round;
      if (!r) return;
      if (!r.head) {
        if (ledger.tasks[i].resultHead || r.phase === 'pending' || r.phase === 'published') invalidate(t, 'unknown');
        if (r.ended) {
          // Checks observed before cancellation or a failed save are not a delivery.
          r.checks = [];
          delete r.verification;
          delete r.recheck;
          r.canReview = false;
        }
        return;
      }
      if (r.recheck && r.recheck.head !== r.head) delete r.recheck;
      const fromPrevious = grant.tasks[i].candidateHead;
      const expectedSource = !grant.autonomy && grant.afterFirst && i === 1
        ? tasks[0].round?.head
        : (fromPrevious ?? grant.base);
      if (!expectedSource || r.from !== expectedSource) return invalidate(t, 'unknown');
      const member = grant.tasks[i];
      if (r.phase === 'discarded' || r.phase === 'reverted') return invalidate(t, 'stale', r.message);
      const currentRound = () => {
        const session = book.entries.get(t.sessionId!)?.session;
        return session?.candidateId === r.id && session.rounds.at(-1)?.id === r.id;
      };
      if (
        !currentRound() ||
        !view.members.some((m) => m.id === member.member && m.fingerprint === member.fingerprint && !m.blocked)
      )
        return invalidate(t, 'stale');
      if (ledger.tasks[i].resultHead && ledger.tasks[i].resultHead !== r.head) return invalidate(t, 'unknown');
      const status = await prove(r, t.sessionId!);
      if (!currentRound()) return invalidate(t, 'stale');
      if (status !== 'current') return invalidate(t, status);
      if (applied && (combo || r!==end)) r.canReview = false;
      t.evidence = 'current';
    }),
  );
  if (
    combo &&
    !combo.stale &&
    (tasks.some((t) => t.evidence !== 'current') || (combo.head && (await prove(combo, group!.id)) !== 'current'))
  )
    staleCombo(combo);
  if (result.phase === 'completed') {
    if (result.progress?.state==='review' && end?.phase==='published' && final?.evidence==='current') {
      result.message='已采纳到项目。';
      result.progress.reason=result.message;
    } else if (combo?.stale) result.message = combo.message;
    else if (combo?.phase === 'published') result.message = combo.message;
    else if (tasks.some((t) => t.evidence === 'stale' || t.evidence === 'unknown'))
      result.message = '本次委托已结束，部分检查仅供历史参考，请核对当前版本。';
    else if (tasks.every((t) => t.phase === 'published')) result.message = '已采纳到项目。';
  }
  return result;
}
