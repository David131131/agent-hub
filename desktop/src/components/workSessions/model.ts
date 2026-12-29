import { language, tr } from '../../i18n/index.js';
import type { WorkCommand, WorkMember, WorkPhase, WorkRound, WorkSession, WorkState } from '../../shared/workSessions.js';

export const phaseName: Record<WorkPhase, string> = {
  get confirming() { return tr("等待确认"); }, get running() { return tr("执行中"); }, get waiting() { return tr("等待中"); }, get checking() { return tr("检查中"); }, get stopping() { return tr("正在停止"); },
  get pending() { return tr("待审阅"); }, get published() { return tr("已采纳"); }, get discarded() { return tr("已放弃"); }, get reverted() { return tr("已撤销"); },
  get failed() { return tr("执行失败"); }, get stopped() { return tr("已停止"); }, get interrupted() { return tr("已中断"); },
};
export const continuityName = { get new() { return tr("新会话"); }, get verified() { return tr("原生续接已确认"); }, get unverified() { return tr("续接未确认"); }, get history() { return tr("按历史继续"); } };
export const checkName = { get passed() { return tr("通过"); }, get failed() { return tr("失败"); }, get existing() { return tr("已有问题"); }, get skipped() { return tr("跳过"); } };
export const verificationName = { get passed() { return tr("检查通过"); }, get failed() { return tr("检查失败"); }, get unverified() { return tr("未完整验证"); }, get cancelled() { return tr("检查取消"); } };
export const maxPrompt = 16_000;
export type Mutation = Exclude<WorkCommand, {type:'list'}>;

export function modelLabel(member: WorkMember) {
  return (member.engine === 'native' ? tr("原生 CLI") : tr("Hub 工具")) +
    (member.resume === 'native' ? tr(" · 支持原生续接") : tr(" · 按历史继续"));
}

export function active(round?: WorkRound) {
  return !!round && ['confirming','running','checking','waiting','stopping'].includes(round.phase);
}

export function elapsedLabel(started: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return seconds < 60 ? seconds + tr(" 秒") : Math.floor(seconds / 60) + tr(" 分 ") + (seconds % 60) + tr(" 秒");
}

export function currentCandidate(session: WorkSession) {
  return session.candidateId ? session.rounds.find(r => r.id === session.candidateId) : undefined;
}

export function closedCandidate(session: WorkSession) {
  const phase = currentCandidate(session)?.phase;
  return phase === 'published' || phase === 'reverted' || phase === 'discarded';
}

export function blockReason(state: WorkState, session: WorkSession) {
  if (session.blocked) return session.blocked;
  if (closedCandidate(session)) return tr("备注仅保存在本机，不会发送给成员");
  const current = state.members.find(m => m.id === session.member.id);
  if (!current) return state.warning ? tr("暂时无法确认执行成员，请刷新。") : tr("原成员已不可用，可以查看历史记录。");
  if (current.fingerprint !== session.member.fingerprint) return tr("成员配置已变更。请另建工作会话，旧会话不会改派。");
  if (current.blocked) return current.blocked;
  if (state.busy) return state.busy;
  if (state.remaining !== undefined && state.remaining <= 0) return tr("今日项目调用次数已用完。");
  if (active(session.rounds.at(-1))) return tr("本轮尚未结束，可以先保存下一轮草稿。");
}

export function runCommand(state: WorkState, session: WorkSession, text: string): Extract<WorkCommand,{type:'run'}> {
  const reason = blockReason(state, session);
  if (reason) throw Error(reason);
  if (!text.trim() || text.length > maxPrompt) throw Error(tr("请输入 1 至 16000 字的工作目标。"));
  const lastId = session.rounds.at(-1)?.id;
  const groupId = state.groups?.find(g => g.ids.includes(session.id))?.id;
  return {type:'run', projectKey:state.projectKey, id:session.id, text, fingerprint:session.member.fingerprint,
    ...(groupId ? {groupId} : {}), ...(lastId ? {lastId} : {}), ...(session.candidateId ? {candidateId:session.candidateId} : {})};
}

// Never reinterpret a click against a different member, newer round or replacement candidate.
export function sameTarget(a: WorkSession, b: WorkSession) {
  const before = currentCandidate(a), now = currentCandidate(b);
  return a.id === b.id && a.member.id === b.member.id && a.member.fingerprint === b.member.fingerprint &&
    a.candidateId === b.candidateId && before?.head === now?.head && before?.phase === now?.phase &&
    a.rounds.at(-1)?.id === b.rounds.at(-1)?.id;
}

export function findWork(sessions: WorkSession[], id: string) {
  return sessions.find(s => s.id === id) ?? sessions.find(s => s.rounds.some(r => r.id === id));
}

export function matching(session: WorkSession, query: string) {
  const q = query.trim().toLowerCase();
  const has = (s: string) => s.toLowerCase().includes(q);
  return !q || has(session.title) || has(session.member.label) ||
    session.rounds.some(r => has(r.taskId) || has(r.id) || has(r.prompt));
}

export function usage(round: WorkRound) {
  if (round.revalidatedFrom && round.calls === 0) return tr("仅在本机检查 · 未调用模型");
  const calls = round.calls == null ? undefined : round.calls === 1 ? tr("1 次调用") : round.calls + tr(" 次调用");
  if (active(round)) {
    if (round.calls === undefined && round.tokens === undefined) return tr("本轮用量将在结束后汇总");
    return [calls,
      round.tokens === undefined ? tr("等待 Token 回报") : round.tokens.toLocaleString(language()) + ' Token'].filter(Boolean).join(' · ');
  }
  return (calls ?? tr("调用次数未记录")) + ' · ' +
    (round.tokens === undefined ? tr("Token 未上报") : round.tokens.toLocaleString(language()) + ' Token') +
    (round.tokens && round.includedCacheRead
      ? (language()==='en' ? ' ' : '') + tr("（含缓存读取 {0}）",round.includedCacheRead.toLocaleString(language()))
      : '');
}

export function forkRequest(state: WorkState, session: WorkSession): Extract<WorkCommand,{type:'fork'}>|undefined {
  const round=session.rounds.at(-1);
  const member=state.members.find(m=>m.id===session.member.id && m.fingerprint===session.member.fingerprint);
  if (!member || member.engine!=='native' || member.resume!=='native' || member.blocked || state.busy || state.warning ||
    session.blocked || session.forkedFrom || state.groups?.some(g=>g.ids.includes(session.id)) ||
    !round?.ended || round.phase!=='pending' || !round.canReview || round.id!==session.candidateId || !round.head) return;
  return {type:'fork',projectKey:state.projectKey,id:session.id,candidateId:round.id,head:round.head,fingerprint:member.fingerprint};
}
