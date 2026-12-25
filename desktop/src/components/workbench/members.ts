import { tr } from '../../i18n/index.js';
import type { AgentId } from '../../shared/types.js';
import type { ConsultationMember, ConsultationState } from '../../shared/consultations.js';
import type { WorkMember, WorkState } from '../../shared/workSessions.js';
import { phaseName } from '../workSessions/model.js';
import { phaseLabel } from '../consultations/model.js';

export type Route = {
  page: 'consult' | 'work';
  id: AgentId;
  projectKey: string;
  fingerprint: string;
};
type Task = {id:string; title:string; status:string; updated:number};
type Member = ConsultationMember | WorkMember;

// A provider, label or model alone cannot identify a conversation.
export function boundTo(member: Member, route: Route) {
  return member.id === route.id && !!route.fingerprint && member.fingerprint === route.fingerprint;
}

export function previousTasks(route: Route, topics: ConsultationState, work?: WorkState): Task[] {
  if (route.page === 'work') {
    if (!work || work.projectKey !== route.projectKey) return [];
    return work.sessions.filter(s => boundTo(s.member,route)).map(s => {
      const last=s.rounds.at(-1);
      return {id:s.id,title:s.title,updated:s.updated,
        status:last ? phaseName[last.phase] : s.draft ? tr("有草稿") : tr("未开始")};
    });
  }
  if (topics.projectKey !== route.projectKey) return [];
  return topics.topics.filter(t => boundTo(t.member,route)).map(t => ({
    id:t.id,title:t.title,updated:t.updated,status:phaseLabel[t.phase] || (t.draft ? tr("有草稿") : tr("只读")),
  }));
}

export function matchesRoute(route: Route, topics: ConsultationState, work?: WorkState) {
  const state=route.page === 'work' ? work : topics;
  return state?.projectKey===route.projectKey &&
    state.members.some(member=>boundTo(member,route) && !member.blocked);
}
