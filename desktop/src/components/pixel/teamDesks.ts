import { phaseLabelFor } from '../../i18n/phase.js';
import { tr } from '../../i18n/index.js';
import type { AgentId, HubConfig, WorkspaceState } from '../../shared/types.js';
import type { ConsultationTopic } from '../../shared/consultations.js';
import type { WorkSession, WorkProgress, WorkRound } from '../../shared/workSessions.js';
import { active, phaseName } from '../workSessions/model.js';
import { approving, extraActivity, needsHelp, progressLabel, progressMessage, queued } from '../workSessions/progress.js';
import { busy, phaseLabel } from '../consultations/model.js';
import { byTask, preferred, priority, requestStatus, type Card } from '../assistance/displayState.js';
import { deskRequestLabel, studioSlotsForTasks, type MemberDesk } from './studioState.js';

export type DeskTarget =
  | { kind: 'member'; agent: AgentId }
  | { kind: 'work' | 'consult'; id: string }
  | { kind: 'board' | 'lead' };

export interface StudioDestination {
  runId?: string;
  taskId?: string;
  requestId?: string;
  kind?: 'work' | 'lead';
  sessionId?: string;
}

export interface DeskContext {
  workspace: WorkspaceState;
  sessions?: WorkSession[];
  topics?: ConsultationTopic[];
  progress?: WorkProgress;
  locate?: (target: StudioDestination) => void;
  onOpen: (target: DeskTarget) => void;
}

// A project has one desk per exact member. Titles, roles and short names are
// presentation only. They cannot identify an approval, a task or a session.
export function teamDesks(config: Pick<HubConfig,'enabledAgents'|'lead'|'reviewer'>,
  {workspace, sessions, topics, progress, onOpen, locate}: DeskContext): MemberDesk[] {
  const {lead, enabledAgents} = config;
  const ids = new Set(enabledAgents.includes(lead) ? [lead, ...enabledAgents] : enabledAgents);
  const desks = new Map<AgentId, MemberDesk>();
  const {activity, activeAgent, requests=[]} = workspace;
  const ranks = new Map<AgentId, number>();
  function seat(agent:AgentId, target:DeskTarget, label:string, title:string,
    state:'working'|'thinking'|'merging'|'waiting'|'idle'|'interrupted',
    extra:{id?:string; detail?:string; request?:Card; taskId?:string; runId?:string; round?:WorkRound; attention?:boolean}={}) {
    if (!ids.has(agent)) return;
    const {request,taskId,runId,detail}=extra;
    const status = state === 'idle' || state === 'interrupted' ? state :
      state === 'waiting' || request ? 'queued' : 'running';
    if (request) label = deskRequestLabel(request);
    const previous=desks.get(agent);
    const activities=previous?.activities ?? [];
    const open = () => {
      if (locate && (request || taskId)) {
        const owner = target.kind === 'work' ? {kind: target.kind, sessionId: target.id} :
          target.kind === 'lead' ? {kind: target.kind, sessionId: workspace.conversationId} : {};
        locate({runId, taskId, requestId: request?.id, ...owner});
      } else onOpen(target);
    };
    const id=target.kind+':'+(extra.id ?? ('id' in target ? target.id : agent));
    if (target.kind!=='member') {
      if (activities.some(row=>row.id===id)) return;
      activities.push({id,source:target.kind,title,label,detail:request?.query.question || detail,
        round:request ? undefined : extra.round,waiting:status==='queued',open,
        requestId:request?.id, runId, interrupted:status==='interrupted' || request?.phase==='interrupted'});
    }
    // Never hide a person waiting on a decision behind an unrelated typing
    // animation. Among requests use the same priority as the assistance inbox.
    const rank = request ? 8-priority(request) : extra.attention ? 5 :
      status==='running' ? 4 : status==='queued' ? 3 : status==='interrupted' ? 2 : 1;
    const activeCount=(previous?.activeCount ?? 0)+Number(status==='running');
    if (previous && (ranks.get(agent) ?? 0) >= rank) {
      previous.activeCount=activeCount;
      return;
    }
    ranks.set(agent,rank);
    desks.set(agent, {
      agent, status, label, waitingText:title, open, activities, request,
      destination: JSON.stringify([id, runId, request?.id]),
      waitLabel:status==='queued' || status==='interrupted' ? label : undefined,
      visualState: state==='interrupted' || (request && requestStatus(request).tone==='err') ? 'error' :
        state==='waiting' || request ? 'thinking' : state,
      seated: state==='working' && !request,
      activeCount, doneCount:0, totalTasks:0,
    });
  }

  // A native work request has a repairId, not the Lead runId, even while
  // the main conversation is planning or reviewing at the same time.
  const forWork = (agent: AgentId, id: string) => id ? preferred(requests.filter(card =>
    card.repairId === id && card.participants.some(p => p.agent === agent))) : undefined;
  const knownSessions = new Set<string>();
  const latestWork = new Set<AgentId>();
  for (const s of sessions ?? []) {
    knownSessions.add(s.id);
    const round = s.rounds.at(-1);
    if (!round) continue;
    const newest = !latestWork.has(s.member.id);
    latestWork.add(s.member.id);
    if (round.phase === 'interrupted' && newest) {
      // Keep only the most recent interruption. It is a link to a record,
      // never a running clock, typing animation or an offer to replay it.
      seat(s.member.id,{kind:'work',id:s.id},phaseName.interrupted,s.title,'interrupted',
        {detail:tr(round.message || ''),runId:round.id});
      continue;
    }
    if (round.ended != null || !active(round)) continue;
    const attention=approving(round) || needsHelp(round);
    const waiting=attention || queued(round) || round.phase==='stopping';
    const typing=round.phase==='running' && (!round.live || round.live.stage==='executing');
    const phaseOnly=!round.live && !round.message && !round.activity?.length && !round.checkProgress && !round.awaitingApproval;
    const detail=phaseOnly ? undefined : round.phase==='checking' && !approving(round) ? round.checkProgress?.name :
      extraActivity(round) || progressMessage(round) || (needsHelp(round) && round.activity?.at(-1)) || undefined;
    seat(s.member.id,{kind:'work',id:s.id},phaseOnly ? phaseName[round.phase] : progressLabel(round),s.title,
      waiting ? 'waiting' : typing ? 'working' : 'thinking',
      {detail,attention,round:Number.isFinite(round.started) ? round : undefined,runId:round.id,request:forWork(s.member.id,round.id)});
  }
  if (progress) for (const job of [progress,...(progress.others ?? [])]) {
    if (knownSessions.has(job.id)) continue;
    seat(job.member,{kind:'work',id:job.id},tr("工作会话"),job.title,'thinking',
      {detail:phaseLabelFor(job.message),runId:job.requestId,request:forWork(job.member,job.requestId)});
  }
  for (const topic of topics ?? []) {
    if (busy(topic)) seat(topic.member.id,{kind:'consult',id:topic.id},phaseLabel[topic.phase],topic.title,
      topic.phase==='running' ? 'working' : 'waiting');
  }

  // Older plans can reuse a task ID. A reassignment can keep both the task
  // ID and title, so the participant must still own it in this run.
  if (activity==='running' || requests.some(r=>r.phase==='interrupted')) {
    const tasks = workspace.liveTasks ?? [];
    const owners = new Map(tasks.map(t=>[t.task.id,t.agent]));
    const links=byTask(requests.filter(card=>!card.repairId && card.runId === workspace.runId &&
      (activity==='running' || card.phase==='interrupted')).map(card=>({
        ...card,participants:card.participants.filter(p=>p.taskId && owners.get(p.taskId)===p.agent)
      })),workspace.runId);
    const now=Date.now();
    for (const task of tasks) {
      const live = activity==='running' && ['running','queued','merging'].includes(task.status);
      if (!live && links.get(task.task.id)?.phase!=='interrupted') continue;
      const [slot]=studioSlotsForTasks([task],now,undefined,links);
      const wait=slot.waitLabel || (slot.status==='queued' ? tr("排队中") : '');
      seat(slot.agent,{kind:'board'},wait || (slot.status==='merging' ? tr("合并中") : tr("执行中")),task.task.title,
        wait ? 'waiting' : slot.status==='merging' ? 'merging' : 'working',
        {id:task.task.id,taskId:task.task.id,runId:workspace.runId ?? undefined,request:slot.request,
          detail:slot.waitLabel ? slot.waitingText : task.steps?.at(-1)?.label});
    }
  }
  const mainRequests = requests.filter(card=>!card.repairId && (!card.runId || card.runId===workspace.runId));
  const forLead = (agent: AgentId) => preferred(mainRequests.filter(card=>
    card.participants.some(p=>p.agent===agent && !p.taskId)));
  if (activity==='meeting') {
    const live=workspace.messages.at(-1)?.meetingLive;
    const speakers=live && !live.synthesizing ? live.speaking : [activeAgent ?? lead];
    for (const id of speakers) seat(id,{kind:'lead'},live?.synthesizing ? tr("汇总中") : tr("讨论中"),tr("主线评审"),'thinking',
      {request:forLead(id)});
  } else if (activity==='thinking' || activity==='reviewing') {
    const reviewing=activity==='reviewing';
    const agent=activeAgent ?? (reviewing ? config.reviewer : lead);
    const request=forLead(agent);
    seat(agent,{kind:'lead'},reviewing ? tr("总结中") : tr("思考中"),workspace.conversationTitle || tr("主线对话"),'thinking',
      {detail:phaseLabelFor(workspace.phase),request,runId:request?.runId});
  }
  for (const request of mainRequests) {
    if (request.phase!=='interrupted') continue;
    for (const p of request.participants) if (!p.taskId) {
      seat(p.agent,{kind:'lead'},tr("已中断"),p.title || workspace.conversationTitle || tr("主线对话"),'waiting',
        {request,runId:request.runId});
    }
  }
  for (const id of ids) seat(id,{kind:'member',agent:id},id===lead ? tr("负责人") : tr("待命"),'','idle');
  return Array.from(ids,id=>desks.get(id)!);
}
