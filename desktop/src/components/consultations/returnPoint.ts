import { tr } from '../../i18n/index.js';
import type { WorkState } from '../../shared/workSessions.js';
import type { ConsultationState } from '../../shared/consultations.js';
import type { Entry, Preferences } from './sessions.js';

// One opaque navigation checkpoint per project. CLI receipts, messages, file
// paths, user input and attachments must never become part of the checkpoint.
export type ReturnPoint = {
  key: string;
  binding: string;
  result?: string;
  phase?: string;
  head?: string;
};
export function parsePoint(raw: unknown):ReturnPoint | undefined {
  if (!raw || typeof raw !== 'object') return;
  const {key,binding,result,phase,head}=raw as ReturnPoint;
  if (typeof key!=='string' || !/^(work|consult):[\w-]{1,128}$/.test(key) ||
      typeof binding!=='string' || !/^[\da-f]{64}$/.test(binding) ||
      (result!==undefined && (typeof result!=='string'||!/^[\w-]{1,128}$/.test(result))) ||
      (phase!==undefined && (typeof phase!=='string'||!/^\w{1,32}$/.test(phase))) ||
      (head!==undefined && (typeof head!=='string'||!/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(head)))) return;
  return {key,binding,result,phase,head};
}

export function pointFor(entry:Entry|undefined,state:ConsultationState,work?:WorkState) {
  if (!entry || entry.page==='lead') return;
  if (entry.page==='work') {
    if (work?.projectKey!==state.projectKey) return;
    const session=work.sessions.find(s=>s.id===entry.id);
    const round=session?.rounds.at(-1);
    return session && parsePoint({key:entry.key,binding:session.member.fingerprint,
      result:round?.id,phase:round?.phase,head:round?.head});
  }
  const topic=state.topics.find(t=>t.id===entry.id);
  return topic && parsePoint({key:entry.key,binding:topic.member.fingerprint,
    result:topic.messages.at(-1)?.id,phase:topic.phase});
}

export function returnNotice(previous:Preferences, entry:Entry|undefined,
  state:ConsultationState, work?:WorkState) {
  const key=previous.recent[0];
  if (!key || key.startsWith('lead:')) return;
  if (!entry || entry.key!==key) return tr('无法定位上次的会话，请从会话列表重新选择。');
  const remembered=previous.point;
  const now=pointFor(entry,state,work);
  if (!remembered || remembered.key!==key || !now) return;
  const same = entry.page==='work' ? work?.sessions.find(s=>s.id===entry.id) :
    state.topics.find(t=>t.id===entry.id);
  const members=entry.page==='work'? work?.members : state.members;
  if (remembered.binding!==now.binding || !members?.some(m=>m.id===same?.member.id && m.fingerprint===now.binding))
    return tr('上次的成员配置已变化或无法核实。可查看记录，请重新确认收件人。');
  if (remembered.result!==now.result || remembered.head!==now.head)
    return tr('会话已有新进展。请核对当前版本，再使用上次的草稿。');
  if (remembered.phase===now.phase) return;
  if (now.phase==='reverted') return tr('上次的改动已撤销，记录仍可查看。');
  if (now.phase==='discarded') return tr('上次的候选已丢弃，记录仍可查看。');
  if (now.phase==='published') return tr('上次的改动已采纳，可从当前项目继续。');
  if (now.phase==='interrupted') return tr('上次工作已中断。请先核对结果，系统不会自动重发。');
}
