import { phaseLabelFor } from '../../i18n/phase.js';
import { tr } from '../../i18n/index.js';
import type { AgentId, HubConfig, WorkspaceState } from '../../shared/types.js';
import type { ConsultationTopic } from '../../shared/consultations.js';
import type { WorkSession, WorkProgress, WorkRound } from '../../shared/workSessions.js';
import { active, phaseName } from '../workSessions/model.js';
import { approving, extraActivity, needsHelp, progressLabel, progressMessage, queued } from '../workSessions/progress.js';
import { busy, phaseLabel } from '../consultations/model.js';
import { byTask, preferred, requestStatus, type Card } from '../assistance/displayState.js';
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
  locate?: (target:{runId?:string;taskId?:string;requestId?:string})=>void;
  onOpen: (target: DeskTarget) => void;
}

// A project has one desk per exact member, independent of how many chats are open.
// Only live events get shortcuts. Reading history must never start a typing animation.
export function teamDesks(config: Pick<HubConfig,'enabledAgents'|'lead'|'reviewer'>,
  {workspace, sessions, topics, progress, onOpen, locate}: DeskContext): MemberDesk[] {
  const {lead, enabledAgents} = config;
  const ids = new Set(enabledAgents.includes(lead) ? [lead, ...enabledAgents] : enabledAgents);
  const desks = new Map<AgentId, MemberDesk>();
  const {activity, activeAgent, requests=[]} = workspace;
  const priority = new Map<AgentId, number>();
  function seat(agent:AgentId, target:DeskTarget, label:string, title:string,
    state:'working'|'thinking'|'merging'|'waiting'|'idle',
    extra:{id?:string; detail?:string; request?:Card; taskId?:string; runId?:string; round?:WorkRound}={}) {
    if (!ids.has(agent)) return;
    const {request,taskId,runId,detail}=extra;
    const status = state === 'idle' ? 'idle' : state === 'waiting' || request ? 'queued' : 'running';
    if (request) label=requestStatus(request).label;
    const previous=desks.get(agent);
    const activities=previous?.activities ?? [];
    const open = () => {
      if (locate && (request || taskId)) locate({runId,taskId,requestId:request?.id});
      else onOpen(target);
    };
    if (target.kind!=='member') {
      const id=target.kind+':'+(extra.id ?? ('id' in target ? target.id : agent));
      if (activities.some(row=>row.id===id)) return;
      activities.push({id,source:target.kind,title,label,detail:request?.query.question || detail,
        round:request ? undefined : extra.round,waiting:status==='queued',open});
    }
    // Keep all destinations even when one member has multiple live sessions.
    const rank = request ? 4 : status==='running' ? 3 : status==='queued' ? 2 : 1;
    const activeCount=(previous?.activeCount ?? 0)+Number(status==='running');
    if (previous && (priority.get(agent) ?? 0) >= rank) {
      previous.activeCount=activeCount;
      return;
    }
    priority.set(agent,rank);
    desks.set(agent, {
      agent, status, label, waitingText:title, open, activities,
      waitLabel:status==='queued' ? label : undefined,
      visualState: request && requestStatus(request).tone==='err' ? 'error' : state==='waiting' || request ? 'thinking' : state,
      seated: state==='working' && !request,
      activeCount, doneCount:0, totalTasks:0,
    });
  }
  const forRun = (id:string) => id ? preferred(requests.filter(r=>(r.repairId??r.runId)===id)) : undefined;
  for (const s of sessions ?? []) {
    const round = s.rounds.at(-1);
    if (!round || round.ended != null || !active(round)) continue;
    const waiting=approving(round) || queued(round) || needsHelp(round) || round.phase==='stopping';
    const typing=round.phase==='running' && (!round.live || round.live.stage==='executing');
    // The last history entry may still say "queued" after a process starts.
    // Use the same run stage as the work page, including approval waits.
    // Older snapshots can contain only a phase. Do not infer why the
    // member is waiting, or show elapsed time without a real start.
    const phaseOnly=!round.live && !round.message && !round.activity?.length && !round.checkProgress && !round.awaitingApproval;
    const detail=phaseOnly ? undefined : round.phase==='checking' ? round.checkProgress?.name :
      extraActivity(round) || progressMessage(round) || (needsHelp(round) && round.activity?.at(-1)) || undefined;
    seat(s.member.id,{kind:'work',id:s.id},phaseOnly ? phaseName[round.phase] : progressLabel(round),s.title,
      waiting ? 'waiting' : typing ? 'working' : 'thinking',
      {detail,round:Number.isFinite(round.started) ? round : undefined,runId:round.id,request:forRun(round.id)});
  }
  if (progress) for (const job of [progress,...(progress.others ?? [])]) {
    seat(job.member,{kind:'work',id:job.id},tr("工作会话"),job.title,'thinking',
      {detail:phaseLabelFor(job.message),runId:job.requestId,request:forRun(job.requestId)});
  }
  for (const topic of topics ?? []) {
    if (busy(topic)) seat(topic.member.id,{kind:'consult',id:topic.id},phaseLabel[topic.phase],topic.title,
      topic.phase==='running' ? 'working' : 'waiting');
  }
  if (activity==='running') {
    const links=byTask(requests,workspace.runId);
    const now=Date.now();
    for (const task of workspace.liveTasks) {
      if (!['running','queued','merging'].includes(task.status)) continue;
      const [slot]=studioSlotsForTasks([task],now,undefined,links);
      const wait=slot.waitLabel || (slot.status==='queued' ? tr("排队中") : '');
      seat(slot.agent,{kind:'board'},wait || (slot.status==='merging' ? tr("合并中") : tr("执行中")),task.task.title,
        wait ? 'waiting' : slot.status==='merging' ? 'merging' : 'working',
        {id:task.task.id,taskId:task.task.id,runId:workspace.runId ?? undefined,request:slot.request,
          detail:slot.waitLabel ? slot.waitingText : task.steps?.at(-1)?.label});
    }
  } else if (activity==='meeting') {
    const live=workspace.messages.at(-1)?.meetingLive;
    const speakers=live && !live.synthesizing ? live.speaking : [activeAgent ?? lead];
    for (const id of speakers) seat(id,{kind:'lead'},live?.synthesizing ? tr("汇总中") : tr("讨论中"),tr("主线评审"),'thinking');
  } else if (activity==='thinking' || activity==='reviewing') {
    const reviewing=activity==='reviewing';
    const request=preferred(requests.filter(r=>!r.runId || r.runId===workspace.runId));
    seat(activeAgent ?? (reviewing ? config.reviewer : lead),{kind:'lead'},
      reviewing ? tr("总结中") : tr("思考中"),workspace.conversationTitle || tr("主线对话"),'thinking',
      {detail:phaseLabelFor(workspace.phase),request,runId:workspace.runId ?? undefined});
  }
  for (const id of ids) seat(id,{kind:'member',agent:id},id===lead ? tr("负责人") : tr("待命"),'','idle');
  return Array.from(ids,id=>desks.get(id)!);
}
