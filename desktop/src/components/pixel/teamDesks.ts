import { tr } from '../../i18n/index.js';
import type { AgentId, HubConfig, WorkspaceState } from '../../shared/types.js';
import type { ConsultationTopic } from '../../shared/consultations.js';
import type { WorkSession, WorkProgress } from '../../shared/workSessions.js';
import { active, phaseName } from '../workSessions/model.js';
import { busy, phaseLabel } from '../consultations/model.js';
import { byTask } from '../assistance/displayState.js';
import { studioSlotsForTasks, type MemberDesk } from './studioState.js';

export type DeskTarget =
  | { kind: 'member'; agent: AgentId }
  | { kind: 'work' | 'consult'; id: string }
  | { kind: 'board' | 'lead' };

export interface DeskContext {
  workspace: WorkspaceState;
  sessions?: WorkSession[];
  topics?: ConsultationTopic[];
  progress?: WorkProgress;
  onOpen: (target: DeskTarget) => void;
}

// A project has one desk per exact member, independent of how many chats are open.
// Only live events get shortcuts. Reading history must never start a typing animation.
export function teamDesks(config: Pick<HubConfig,'enabledAgents'|'lead'|'reviewer'>,
  {workspace, sessions, topics, progress, onOpen}: DeskContext): MemberDesk[] {
  const {lead, enabledAgents} = config;
  const ids = new Set(enabledAgents.includes(lead) ? [lead, ...enabledAgents] : enabledAgents);
  const desks = new Map<AgentId, MemberDesk>();
  function seat(agent: AgentId, target: DeskTarget, label: string, detail: string,
    state: 'working' | 'thinking' | 'merging' | 'waiting' | 'idle') {
    if (!ids.has(agent)) return;
    const status = state === 'idle' ? 'idle' : state === 'waiting' ? 'queued' : 'running';
    const previous = desks.get(agent);
    if (previous && (previous.status === 'running' || status !== 'running')) return;
    desks.set(agent, {
      agent, status, label, waitingText: detail, open: () => onOpen(target),
      visualState: state === 'waiting' ? 'thinking' : state, seated: state === 'working',
      activeCount: Number(status === 'running'), doneCount: 0, totalTasks: 0,
    });
  }
  for (const s of sessions ?? []) {
    const round = s.rounds.at(-1);
    if (!round || !active(round)) continue;
    const confirmingCheck = round.phase === 'checking' && round.checkProgress && !round.checkProgress.started;
    seat(s.member.id, {kind: 'work', id: s.id}, confirmingCheck ? tr("等待确认") : phaseName[round.phase], s.title,
      round.phase === 'running' ? 'working' : round.phase === 'checking' && !confirmingCheck ? 'thinking' : 'waiting');
  }
  // The overview has the global progress snapshot, not the editor's session channel.
  if (progress) for (const job of [progress, ...(progress.others ?? [])]) {
    seat(job.member, {kind: 'work', id: job.id}, tr("工作会话"), job.title, 'thinking');
  }
  for (const t of topics ?? []) {
    if (busy(t)) seat(t.member.id, {kind: 'consult', id: t.id}, phaseLabel[t.phase], t.title,
      t.phase === 'running' ? 'working' : 'waiting');
  }
  const {activity, activeAgent, requests} = workspace;
  if (activity === 'running') {
    const tasks = workspace.liveTasks.filter(t => ['running','queued','merging'].includes(t.status));
    for (const slot of studioSlotsForTasks(tasks, Date.now(), undefined, byTask(requests, workspace.runId))) {
      const wait = slot.request ? tr("待协助") : slot.waitLabel || (slot.status === 'queued' ? tr("排队中") : '');
      seat(slot.agent, {kind: 'board'}, wait || (slot.status === 'merging' ? tr("合并中") : tr("执行中")),
        slot.task.task.title, wait ? 'waiting' : slot.status === 'merging' ? 'merging' : 'working');
    }
  } else if (activity === 'meeting') {
    const live = workspace.messages.at(-1)?.meetingLive;
    const speakers = live && !live.synthesizing ? live.speaking : [activeAgent ?? lead];
    for (const id of speakers) seat(id, {kind:'lead'}, live?.synthesizing ? tr("汇总中") : tr("讨论中"), tr("主线评审"), 'thinking');
  } else if (activity === 'thinking' || activity === 'reviewing') {
    const reviewing = activity === 'reviewing';
    seat(activeAgent ?? (reviewing ? config.reviewer : lead), {kind:'lead'},
      requests?.length ? tr("待协助") : reviewing ? tr("总结中") : tr("思考中"), tr("主线对话"),
      requests?.length ? 'waiting' : 'thinking');
  }
  for (const id of ids) seat(id, {kind:'member', agent:id}, id === lead ? tr("负责人") : tr("待命"), '', 'idle');
  return Array.from(ids, id => desks.get(id)!);
}
