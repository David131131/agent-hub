import type { WorkGroup, WorkPair, WorkSession, WorkSessionProps, WorkState, WorkVersions } from '../../shared/workSessions.js';
import { active, currentCandidate } from './model.js';

export const groupOf = (state: WorkState, id: string) => state.groups?.find(g => g.ids.includes(id));
export const byId = (state: WorkState, id: string) => state.sessions.find(s => s.id === id);
export const sessionName = (s: WorkSession) => s.member.label + ' · ' + s.title;
export const badge = (group: WorkGroup, id: string) => group.ids[0] === id ? 'A' : 'B';
export const otherId = (group: WorkGroup, id: string) => group.ids[group.ids[0] === id ? 1 : 0];

export function versionText(s: WorkSession) {
  const head = currentCandidate(s)?.head;
  return head ? '候选 ' + head.slice(0,10) : s.candidateId ? '候选运行 ' + s.candidateId : '无待采纳候选';
}

export function versions(state: WorkState, ids: WorkPair): WorkVersions {
  const [a,b] = ids.map(id => byId(state,id));
  if (!a || !b || a.id === b.id) throw Error('协作会话已变化，请重新核对。');
  return [a.candidateId ?? null, b.candidateId ?? null];
}

export function groupTarget(state: WorkState, group: WorkGroup, id: string) {
  if (!group.ids.includes(id)) throw Error('发起人不在此协作组。');
  return {projectKey:state.projectKey, groupId:group.id, id, versions:versions(state,group.ids)};
}

export function outdated(state: WorkState, group: WorkGroup) {
  const result = group.combination;
  if (!result) return false;
  if (result.stale) return true;
  if (['published','reverted','discarded'].includes(result.phase)) return false;
  return group.ids.some((id,i) => {
    const s = byId(state,id);
    const head = s && currentCandidate(s)?.head;
    return !s || s.candidateId !== result.inputs[i] || (!!head && head !== result.heads[i]);
  });
}

export function stamp(s: WorkSession) {
  return JSON.stringify([s.id,s.member.id,s.member.fingerprint,s.candidateId,currentCandidate(s)?.head,s.rounds.at(-1)?.id]);
}

export function groupStamp(state: WorkState, group: WorkGroup) {
  return JSON.stringify([state.projectKey,group.id,group.ids.map(id=>{
    const s = byId(state,id);
    return s && stamp(s);
  }), group.transfer, group.combination?.id, group.combination?.head,group.combination?.stale]);
}

export function draftWith(draft:string, text:string) {
  const result = draft ? draft + '\n\n' + text : text;
  if (result.length > 16000) throw Error('追加后超过 16000 字，请先精简目标草稿。');
  return result;
}

export function unavailable(state:WorkState, s:WorkSession) {
  const match = state.members.find(m => m.id === s.member.id && m.fingerprint === s.member.fingerprint);
  if (!match) return '成员配置不可用或已变更';
  if (match.blocked) return match.blocked;
  if (active(s.rounds.at(-1))) return '该会话仍在工作';
  return s.blocked;
}

export function transferReason(group:WorkGroup, source:WorkSession, dest:WorkSession) {
  if (group.transfer) return '已有交接记录';
  if (!source.candidateId) return '请从有候选的会话发起转交';
  if (dest.candidateId) return '接收会话已有候选，无法覆盖';
  if (active(source.rounds.at(-1)) || active(dest.rounds.at(-1))) return '请等待两边结束当前工作';
  if (group.combination?.phase === 'checking') return '组合检查尚未完成';
}

export const combinationPhase = {
  checking:'正在组合检查', pending:'组合候选待审阅', conflict:'组合冲突', failed:'组合失败',
  stopped:'组合已停止', published:'组合已采纳', discarded:'组合已放弃', reverted:'组合已撤销',
};

export type Evidence = NonNullable<WorkSessionProps['evidence']>;

export function evidenceIssue(state: WorkState, session: WorkSession, evidence: Evidence) {
  if (evidence.projectKey !== state.projectKey || session.id !== evidence.id) return '截图接收方不匹配，请移除。';
  const group = groupOf(state,session.id);
  const result = group?.combination;
  const last = session.rounds.at(-1);
  if (evidence.runId === session.candidateId) {
    if (!last?.head || last.id !== evidence.runId || last.head !== evidence.head || !last.ended ||
        !last.canReview || last.phase !== 'pending') return '截图对应的工作版本已失效，请移除后重新预览。';
  } else if (!group || !result?.head || result.id!==evidence.runId || result.head!==evidence.head || outdated(state,group) ||
      !['pending','failed'].includes(result.phase)) return '截图对应的组合版本已失效，请移除后重新预览。';
  const member = state.members.find(m=>m.id===session.member.id && m.fingerprint===session.member.fingerprint);
  if (member?.images!==true || session.member.images===false) return '当前执行成员无法接收图片，请移除截图。';
  const {file} = evidence;
  if (!file.size || file.size>8*1024*1024 || (file.type ? file.type!=='image/png' : !/\.png$/i.test(file.name))) {
    return '仅支持 8 MiB 以内的 PNG 截图，请移除。';
  }
}

export async function readEvidence({file,runId,head}:Evidence) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size || bytes.length > 8*1024*1024 ||
    ![137,80,78,71,13,10,26,10].every((n,i)=>n===bytes[i])) throw Error('截图内容不是有效的 PNG，请移除后重新添加。');
  return {runId,head,bytes};
}
