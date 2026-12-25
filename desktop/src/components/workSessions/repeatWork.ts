import { tr } from '../../i18n/index.js';
import type { WorkRound, WorkSession } from '../../shared/workSessions.js';
import { active } from './model.js';

function attempted(round: WorkRound) {
  return !!round.ended && !round.revalidatedFrom && (round.calls === undefined
    ? !!round.approvedAt || !!round.head : round.calls > 0);
}

const unchanged = (r: WorkRound) => attempted(r) &&
  ((r.phase === 'failed' && !r.head) || (r.phase === 'pending' && !!r.head && r.head === r.from));

// A hint only. Never infer a duplicate from a shared title, another member's
// text, a denied approval, or a check on another commit.
export function repeatWork(session: WorkSession, draft: string, hasEvidence = false) {
  const last = session.rounds.at(-1);
  if (!last?.ended || active(last) || ['published', 'discarded', 'reverted'].includes(last.phase)) return;
  const text = draft.trim();
  if (text && !hasEvidence) {
    for (const r of session.rounds.slice(-4).reverse()) {
      if (r.revalidatedFrom) continue;
      if (attempted(r) && r.prompt?.trim() === text)
        return { kind: 'task', id: r.id, label: tr("最近已提交过相同要求。可以只补充变化，或照常继续。") };
    }
  }
  const prev = session.rounds.at(-2);
  if (prev && unchanged(prev) && unchanged(last)) {
    return { kind: 'progress', id: last.id, label: tr("连续两轮没有新版本。建议先查看上轮结果，再补充具体要求。") };
  }
  if (last.phase !== 'pending' || !last.head || session.candidateId !== last.id || text || hasEvidence) return;
  const checked = (r: WorkRound['checks']) => r.some(c => c.state !== 'skipped');
  if (checked(last.checks) && ((last.recheck?.head === last.head && checked(last.recheck.checks)) ||
      (last.revalidatedFrom && session.rounds.some(r=>r.id === last.revalidatedFrom && r.head === last.head && checked(r.checks))))) {
    return { kind: 'checks', id: last.id, label: tr("这个版本已复验，可先查看检查结果。") };
  }
}
