import { tr } from '../../i18n/index.js';
import type { WorkSession } from '../../shared/workSessions.js';
import { checkEvidence } from '../briefs/result.js';
import { active, currentCandidate, phaseName } from '../workSessions/model.js';
import { approving, needsHelp, progressLabel, queued } from '../workSessions/progress.js';

// This describes a recorded version, never a prediction about the next run.
// A later failure may leave a candidate from a previous round in the session.
export function workIdentity(session: WorkSession, currentMember: boolean) {
  const last = session.rounds.at(-1);
  const live = !!last && last.ended == null && active(last);
  const candidate = currentCandidate(session);
  const previous = candidate && candidate !== last && candidate.phase === 'pending' && candidate.canReview;
  const previousHead = previous ? candidate.head : undefined;
  const origin = live ? last?.from : previousHead;
  const result = last && !live && last.head && last.canReview &&
    (last.phase === 'published' || (last.phase === 'pending' && candidate === last)) ? last : undefined;
  const version = result?.head ?? origin ?? (!last ? session.forkedFrom?.head : undefined);
  const versionLabel = previousHead && !live ? tr("上版") : result ?
    result.phase === 'published' ? tr("已采纳") : tr("待审阅") : tr("起点");
  const unknown = !live && last && (last.phase === 'pending' || last.phase === 'published') && !result;
  const deliveryUnknown = last?.guidance?.some(row=>row.status==='unknown');
  const failed = result && checkEvidence(result.checks, result.verification).failed;
  const state = !currentMember ? tr("旧配置") : deliveryUnknown ? tr("送达状态未知") :
    unknown ? tr("版本待核对") : !last ? tr("未开始") : live ? progressLabel(last) :
    active(last) ? tr("待核对") : failed ? tr("检查失败") : phaseName[last.phase];
  const problem = failed || last?.phase === 'failed' || last?.phase === 'interrupted';
  const waiting = !currentMember || unknown || deliveryUnknown || (last &&
    (approving(last) || queued(last) || needsHelp(last) || last.phase === 'pending'));
  const color = problem ? 'text-err' : waiting ? 'text-warn' :
    live ? 'text-activity' : result?.phase === 'published' ? 'text-ok' : 'text-ink-secondary';
  const source = version ? (state === versionLabel ? '' : versionLabel+' ') + version.slice(0,8) :
    !last ? tr("原项目") : '';
  return { state, color, version, source };
}
