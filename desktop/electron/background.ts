import { tr } from '../src/i18n/index.js';
import { basename } from 'node:path';
import type { QuietTask } from '../src/shared/desktop.js';
import { requestDestination, requestMatchesTask, type NotificationTarget } from '../src/shared/notifications.js';
import type { HelpCard, WorkspaceState } from '../src/shared/types.js';

export const quietAfter = 5 * 60_000;

function busyWithHelp(s: WorkspaceState) {
  const held = new Set<string|undefined>();
  for (const card of s.requests ?? []) {
    if (card.repairId || card.phase === 'resuming' || (card.runId && card.runId !== s.runId)) continue;
    for (const p of card.participants) {
      if (!p.taskId || requestMatchesTask(s, card.id, p.taskId)) held.add(p.taskId);
    }
  }
  return held;
}
export function requestLabel(r: HelpCard) {
  if (r.phase === 'interrupted') return '待恢复';
  if (r.phase === 'resuming') return '恢复执行中';
  if (r.phase === 'checking' || r.verification?.status === 'checking')
    return r.query.kind === 'permission' ? '等待系统确认' : '正在验证';
  if (r.verification?.status === 'failed') return '验证失败';
  if (r.verified || r.verification?.status === 'verified') return r.repo ? '待手动核对' : '账号已验证';
  if (r.autoVerify) return '自动检测中';
  return '待协助';
}
export function needsAnswer(c: HelpCard) {
  return ['待恢复', '待协助', '验证失败', '待手动核对', '账号已验证'].includes(requestLabel(c));
}
export function destination(s: WorkspaceState, taskId?: string): NotificationTarget {
  const r = taskId
    ? s.requests?.find(c => requestMatchesTask(s, c.id, taskId))
    : (s.requests?.find(needsAnswer) ?? s.requests?.find(request => request.phase !== 'resuming'));
  if (r && !taskId) return requestDestination(s, r);
  return {
    path: s.path,
    conversationId: s.conversationId,
    tab:
      r ||
      (!taskId &&
        (s.activity === 'thinking' ||
          s.activity === 'meeting' ||
          s.notice === '待确认' ||
          s.notice === '新回复' ||
          !s.liveTasks.length))
        ? 'chat'
        : 'board',
    ...(r ? { requestId: r.id } : {}),
    ...(taskId ? { taskId, runId: s.runId ?? undefined } : {}),
  };
}

function label(s: string) {
  return s
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/&/g, '&&')
    .slice(0, 56);
}
export function menuProjects(states: WorkspaceState[], quiet: QuietTask[], approvals: Pick<Set<string>, 'has'>) {
  return states
    .filter((s) => s.activity !== 'idle' || s.notice || s.requests?.length || approvals.has(s.path))
    .map((s) => {
      const done = s.liveTasks.filter((t) => !['queued', 'running', 'merging'].includes(t.status)).length;
      const help = s.requests ?? [];
      const waiting = help.filter(needsAnswer).length;
      const held = busyWithHelp(s);
      const tasks = s.liveTasks.filter(
        (t) => s.activity === 'running' && !held.has(t.task.id) && ['running', 'queued', 'merging'].includes(t.status),
      );
      const active = tasks.filter((t) => t.status !== 'queued' && t.retries?.at(-1)?.started !== false).length;
      const projectQuiet = new Set(
        quiet.filter((q) => q.path === s.path && q.conversationId === s.conversationId).map((q) => q.taskId),
      );
      const status = approvals.has(s.path)
        ? tr("等待系统确认")
        : s.activity === 'idle'
          ? s.notice && tr(s.notice)
          : s.activity === 'meeting'
            ? tr("讨论中")
            : s.activity === 'thinking'
              ? tr("思考中")
              : s.activity === 'reviewing'
                ? tr("整理报告")
                : active
                  ? active + tr(" 项工作中")
                  : !help.length
                    ? tr("执行中")
                    : undefined;
      const labels = [
        label(basename(s.path)),
        s.liveTasks.length && s.activity === 'running' ? done + '/' + s.liveTasks.length : '',
        !help.length || active || approvals.has(s.path) ? status : undefined,
        waiting
          ? waiting + tr(" 项") + (help.every((r) => r.phase === 'interrupted') ? tr("待恢复") : tr("待处理"))
          : help.length
            ? tr(requestLabel(help[0]))
            : '',
        projectQuiet.size ? tr("暂无新输出") : '',
      ];
      const target = destination(s);
      return {
        label: labels.filter(Boolean).join(' · '),
        target,
        waiting,
        items: [
          ...help.map((r) => ({
            label:
              tr(requestLabel(r)) +
              ' · ' +
              label(r.participants.map((p) => p.title || p.agent).join('、') || r.query.question),
            target: requestDestination(s, r),
          })),
          ...tasks.map((t) => ({
            label:
              (t.status === 'queued'
                ? tr("排队中")
                : t.status === 'merging'
                  ? tr("合并中")
                  : t.retries?.at(-1)?.started === false
                    ? tr("等待重试")
                    : projectQuiet.has(t.task.id)
                      ? tr("暂无新输出")
                      : tr("工作中")) +
              ' · ' +
              label(t.task.title),
            target: destination(s, t.task.id),
          })),
        ],
      };
    })
    .sort((a, b) => b.waiting - a.waiting);
}

// Only time active workers. A dependency, permission dialog, retry delay,
// suspended laptop, or a verification round must never age into a warning.
export class SilenceTracker {
  private starts = new Map<string, number>();
  private previous = 0;
  private warned = new Set<string>();
  reset() {
    this.starts.clear();
    this.warned.clear();
    this.previous = 0;
  }
  sample(states: WorkspaceState[], approvals: Pick<Set<string>, 'has'>, now = Date.now()) {
    if (now < this.previous || now - this.previous > 90_000) this.reset();
    this.previous = now;
    const live = new Map<string, number>();
    const warnings = new Set<string>();
    const quiet: QuietTask[] = [],
      fresh: QuietTask[] = [];
    for (const s of states) {
      if (!s.jobId || approvals.has(s.path)) continue;
      const track = (last: number, taskId?: string) => {
        // A meeting speaker or report update advances the revision. Running workers
        // are timed independently so an active sibling cannot hide a quiet one.
        const key = JSON.stringify([
          s.path,
          s.conversationId,
          s.jobId,
          taskId,
          taskId ? undefined : [s.activity, s.phase, s.revision],
        ]);
        const since = Math.max(this.starts.get(key) ?? now, Math.min(now, last));
        live.set(key, since);
        if (now - since < quietAfter) return;
        const entry = { path: s.path, conversationId: s.conversationId, taskId, runId: s.runId ?? undefined, since };
        quiet.push(entry);
        if (!this.warned.has(key)) fresh.push(entry);
        warnings.add(key);
      };
      if (['thinking', 'meeting', 'reviewing'].includes(s.activity) && !s.requests?.length) {
        track(s.jobStartedAt ?? now);
      } else if (s.activity === 'running') {
        const held = busyWithHelp(s);
        for (const t of s.liveTasks) {
          const retry = t.retries?.at(-1);
          if (t.status !== 'running' || held.has(t.task.id) || held.has(undefined) || (retry && !retry.started))
            continue;
          track(Math.max(t.lastOutputAt ?? 0, t.startedAt ?? s.jobStartedAt ?? now), t.task.id);
        }
      }
    }
    this.starts = live;
    this.warned = warnings;
    return { quiet, fresh };
  }
}
