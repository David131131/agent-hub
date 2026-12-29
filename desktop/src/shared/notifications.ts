import { tr } from '../i18n/index.js';
import type { WorkspaceUpdate } from './types.js';

export interface NotificationTarget {
  projectKey?: string;
  /** A result notification refers to one message / round, never the next one. */
  resultId?: string;
  resultPhase?: string;
  head?: string;
  consultationId?: string;
  workSessionId?: string;
  requestId?: string;
  taskId?: string;
  runId?: string;
  path: string;
  conversationId: string;
  tab: 'chat' | 'board';
}

export function notificationKey(target: NotificationTarget) {
  if (target.workSessionId) return JSON.stringify([target.path,'work',target.workSessionId]);
  if (target.consultationId) return JSON.stringify([target.path, 'consultation', target.consultationId]);
  return JSON.stringify([target.path, target.conversationId, target.requestId ?? null]);
}

/** A late click must not select a different result from the same session. */
export function resultLinkCurrent(target: NotificationTarget,
  data: import('./workSessions.js').WorkState | import('./consultations.js').ConsultationState) {
  if (target.projectKey && data.projectKey !== target.projectKey) return false;
  if ('sessions' in data) {
    const s = data.sessions.find(s => s.id === target.workSessionId);
    const last = s?.rounds.at(-1);
    return !!s && (!target.resultId || (last?.id === target.resultId &&
      (!target.resultPhase || last.phase === target.resultPhase) && (!target.head || last.head === target.head)));
  }
  const t = data.topics.find(t => t.id === target.consultationId);
  return !!t && (!target.resultId || t.messages.at(-1)?.id === target.resultId) &&
    (!target.resultPhase || t.phase === target.resultPhase);
}

export function requestMatchesTask(state: WorkspaceUpdate['state'], id: string, taskId: string) {
  const task = state.liveTasks.find(t => t.task.id === taskId);
  return !!task && state.requests?.some(card => card.id === id && !card.repairId &&
    card.phase !== 'resuming' && card.runId === state.runId &&
    card.participants.some(p => p.taskId === taskId && p.agent === task.agent)) === true;
}

export function requestDestination(state: WorkspaceUpdate['state'],
  card: NonNullable<WorkspaceUpdate['state']['requests']>[number]): NotificationTarget {
  // A group question has one request, not one arbitrary participant. Repairs
  // are rooted in their own session and must not borrow a Lead run ID.
  const taskId = card.participants.length === 1 ? card.participants[0].taskId : undefined;
  return {
    path: state.path, conversationId: state.conversationId, tab: 'chat', requestId: card.id,
    ...(!card.repairId && card.runId ? { runId: card.runId } : {}),
    ...(taskId && requestMatchesTask(state, card.id, taskId) ? { taskId } : {}),
  };
}

export function leadLinkCurrent(target: NotificationTarget, state: WorkspaceUpdate['state']) {
  if (target.path !== state.path || target.conversationId !== state.conversationId) return false;
  if (target.runId && state.runId !== target.runId) return false;
  if (target.resultId && state.messages.at(-1)?.id !== target.resultId) return false;
  if (target.taskId) return target.requestId ? requestMatchesTask(state,target.requestId,target.taskId)
    : state.liveTasks.some(t => t.task.id === target.taskId);
  if (!target.requestId) return true;
  return !!state.requests?.some(r => r.id === target.requestId && r.phase !== 'resuming' &&
    (r.repairId || !r.runId || r.runId === state.runId));
}

export function notificationIsCurrent(target: NotificationTarget, state: WorkspaceUpdate['state']) {
  if (target.workSessionId || target.consultationId) return target.path === state.path;
  return leadLinkCurrent(target,state) && (!!target.requestId || state.activity === 'idle');
}

// Only new requests and transitions out of a job can signal the user.
export function taskNotice({ state, reason, completedActivity }: WorkspaceUpdate) {
  if (reason === 'assistance' && state.requests?.length) {
    const request = state.requests.at(-1)!;
    if (request.phase === 'resuming') return;
    const target = requestDestination(state, request);
    return {
      title: request.query.kind === 'github' ? tr("需要你协助登录 GitHub") : tr("任务正在等待你的协助"),
      target,
    };
  }
  if (reason !== 'finished' || !completedActivity || completedActivity === 'idle') return;
  const run = completedActivity === 'running' || completedActivity === 'reviewing';
  let title: string;
  switch (state.notice) {
    case '待确认':
      title = tr("执行计划需要你确认");
      break;
    case '待审阅':
      title = tr("任务完成，请确认是否采纳改动");
      break;
    case '失败':
      title = run ? tr("任务执行失败") : tr("请求失败");
      break;
    case '已完成':
      title = tr("任务已完成");
      break;
    case '部分完成':
      title = tr("任务部分完成，请查看报告");
      break;
    case '需检查':
      title = run ? tr("任务结束，请检查结果") : tr("计划需要你检查");
      break;
    default:
      return;
  }
  const target: NotificationTarget = {
    path: state.path,
    conversationId: state.conversationId,
    tab: run ? 'board' : 'chat',
    ...(run && state.runId ? {runId:state.runId} : {}),
  };
  return { title, target };
}
