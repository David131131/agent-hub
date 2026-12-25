import type { WorkCommand, WorkMember, WorkPhase, WorkRound, WorkSession, WorkState } from '../../shared/workSessions.js';

export const phaseName: Record<WorkPhase, string> = {
  confirming: '等待确认', running: '执行中', waiting: '等待中', checking: '检查中', stopping: '正在停止',
  pending: '待审阅', published: '已采纳', discarded: '已放弃', reverted: '已撤销',
  failed: '执行失败', stopped: '已停止', interrupted: '已中断',
};
export const continuityName = { new: '新会话', verified: '原生续接已确认', unverified: '续接未确认', history: '按历史继续' };
export const checkName = { passed: '通过', failed: '失败', existing: '已有问题', skipped: '跳过' };
export const verificationName = { passed: '检查通过', failed: '检查失败', unverified: '未完整验证', cancelled: '检查取消' };
export const maxPrompt = 16_000;
export type Mutation = Exclude<WorkCommand, {type:'list'}>;

export function modelLabel(member: WorkMember) {
  return (member.engine === 'native' ? '原生 CLI' : 'Hub 工具') +
    (member.resume === 'native' ? ' · 支持原生续接' : ' · 按历史继续');
}

export function active(round?: WorkRound) {
  return !!round && ['confirming','running','checking','waiting','stopping'].includes(round.phase);
}

export function elapsedLabel(started: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
}

export function currentCandidate(session: WorkSession) {
  return session.candidateId ? session.rounds.find(r => r.id === session.candidateId) : undefined;
}

export function blockReason(state: WorkState, session: WorkSession) {
  if (session.blocked) return session.blocked;
  const current = state.members.find(m => m.id === session.member.id);
  if (!current) return state.warning ? '暂时无法确认执行成员，请刷新。' : '原成员已不可用，可以查看历史记录。';
  if (current.fingerprint !== session.member.fingerprint) return '成员配置已变更。请另建工作会话，旧会话不会改派。';
  if (current.blocked) return current.blocked;
  if (state.busy) return state.busy;
  if (state.remaining !== undefined && state.remaining <= 0) return '今日项目调用次数已用完。';
  if (active(session.rounds.at(-1))) return '本轮尚未结束，可以先保存下一轮草稿。';
}

export function runCommand(state: WorkState, session: WorkSession, text: string): Extract<WorkCommand,{type:'run'}> {
  const reason = blockReason(state, session);
  if (reason) throw Error(reason);
  if (!text.trim() || text.length > maxPrompt) throw Error('请输入 1 至 16000 字的工作目标。');
  const lastId = session.rounds.at(-1)?.id;
  const groupId = state.groups?.find(g => g.ids.includes(session.id))?.id;
  return {type:'run', projectKey:state.projectKey, id:session.id, text, fingerprint:session.member.fingerprint,
    ...(groupId ? {groupId} : {}), ...(lastId ? {lastId} : {}), ...(session.candidateId ? {candidateId:session.candidateId} : {})};
}

// Never reinterpret a click against a different member, newer round or replacement candidate.
export function sameTarget(a: WorkSession, b: WorkSession) {
  return a.id === b.id && a.member.id === b.member.id && a.member.fingerprint === b.member.fingerprint &&
    a.candidateId === b.candidateId && a.rounds.at(-1)?.id === b.rounds.at(-1)?.id;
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
  if (round.revalidatedFrom && round.calls === 0) return '仅在本机检查 · 未调用模型';
  if (active(round)) {
    if (round.calls === undefined && round.tokens === undefined) return '本轮用量将在结束后汇总';
    return [round.calls === undefined ? undefined : round.calls + ' 次调用',
      round.tokens === undefined ? '等待 Token 回报' : round.tokens.toLocaleString() + ' Token'].filter(Boolean).join(' · ');
  }
  return (round.calls === undefined ? '调用次数未记录' : round.calls + ' 次调用') + ' · ' +
    (round.tokens === undefined ? 'Token 未上报' : round.tokens.toLocaleString() + ' Token') +
    (round.tokens && round.includedCacheRead ? '（含缓存读取 ' + round.includedCacheRead.toLocaleString() + '）' : '');
}

export function forkRequest(state: WorkState, session: WorkSession): Extract<WorkCommand,{type:'fork'}>|undefined {
  const round=session.rounds.at(-1);
  const member=state.members.find(m=>m.id===session.member.id && m.fingerprint===session.member.fingerprint);
  if (!member || member.engine!=='native' || member.resume!=='native' || member.blocked || state.busy || state.warning ||
    session.blocked || session.forkedFrom || state.groups?.some(g=>g.ids.includes(session.id)) ||
    !round?.ended || round.phase!=='pending' || !round.canReview || round.id!==session.candidateId || !round.head) return;
  return {type:'fork',projectKey:state.projectKey,id:session.id,candidateId:round.id,head:round.head,fingerprint:member.fingerprint};
}
