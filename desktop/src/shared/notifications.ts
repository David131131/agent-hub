import { tr } from '../i18n/index.js';
import type { WorkspaceUpdate } from './types.js';

export interface NotificationTarget {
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

export function notificationIsCurrent(target: NotificationTarget, state: WorkspaceUpdate['state']) {
  if (target.workSessionId || target.consultationId) return target.path === state.path;
  if (target.path !== state.path || target.conversationId !== state.conversationId) return false;
  if (!target.requestId) return state.activity === 'idle';
  return !!state.requests?.some((r) => r.id === target.requestId && r.phase !== 'resuming');
}

// Only new requests and transitions out of a job can signal the user.
export function taskNotice({ state, reason, completedActivity }: WorkspaceUpdate) {
  if (reason === 'assistance' && state.requests?.length) {
    const target: NotificationTarget = {
      requestId: state.requests.at(-1)?.id,
      path: state.path,
      conversationId: state.conversationId,
      tab: 'chat',
    };
    return {
      title: state.requests.at(-1)?.query.kind === 'github' ? tr("需要你协助登录 GitHub") : tr("任务正在等待你的协助"),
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
  };
  return { title, target };
}
