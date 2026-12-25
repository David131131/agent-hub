import { tr } from '../../i18n/index.js';
import type { WorkCommand, WorkRound, WorkSession, WorkState } from '../../shared/workSessions.js';
import { sameTarget } from './model.js';

export const maxGuidance = 4000;
export const maxEntries = 16;
export const receipts = {
  get sending() { return tr("等待确认"); }, get received() { return tr("本轮已收到"); }, get unknown() { return tr("送达状态未知"); }, get rejected() { return tr("本轮未接收"); },
};

export function supportsLive(state: WorkState, session: WorkSession) {
  const member = state.members.find(m => m.id === session.member.id);
  return !!member && member.engine === 'native' && member.fingerprint === session.member.fingerprint &&
    member.liveInput === true && !member.blocked;
}

export function liveRound(round?: WorkRound) {
  return round?.phase === 'running' && round.canSteer === true;
}

export function guidanceProblem(round: WorkRound, text: string) {
  if (!liveRound(round)) return tr("本轮暂不接受实时补充。");
  if ((round.guidance?.length ?? 0) >= maxEntries) return tr("本轮补充已达 16 条上限，请留到下一轮。");
  if (round.guidance?.some(item => item.status === 'sending')) return tr("上一条补充还在等待确认。");
  if (text.length > maxGuidance) return tr("实时补充最多 4000 字，长内容可留在下一轮草稿。");
  if (!text.trim()) return tr("请先填写补充内容。");
  const previous = round.guidance?.find(item => item.text.trim() === text.trim() && item.status !== 'rejected');
  if (previous) return previous.status === 'received' ? tr("本轮已收到相同内容。") : tr("相同内容的送达状态未知，请先核对本轮记录。");
}

// Validate again after draft persistence. Never fall back to a new run.
export function steerCommand(state: WorkState, source: WorkSession, projectKey: string, text: string, guidanceId: string):
  Extract<WorkCommand, {type:'steer'}> {
  const session = state.sessions.find(item => item.id === source.id);
  if (state.projectKey !== projectKey || !session || !sameTarget(source, session) || !supportsLive(state, session))
    throw Error(tr("项目、成员或轮次已变化，未发送补充。"));
  const last = session.rounds.at(-1);
  if (!last || session.draft !== text) throw Error(tr("本轮或草稿有变化，请重新核对。"));
  const problem = guidanceProblem(last, text);
  if (problem) throw Error(problem);
  return { type: 'steer', projectKey, id: session.id, requestId: last.id, text, guidanceId,
    fingerprint: session.member.fingerprint };
}
