import { tr } from '../../i18n/index.js';
import type { ChatMessage, HelpCard, HelpResponse, LiveTaskRecord } from '../../shared/types.js';

// Renderer-only view of the optional fields. A v0.6.0 workspace supplies none of them.
// Keep IPC and the persisted workspace owned by the host.
export type Card = 'stableId' extends keyof HelpCard
  ? HelpCard
  : HelpCard & {
      stableId?: string;
      query: { reason?: string; completed?: string; nextStep?: string };
      autoVerify?: boolean;
      verification?: { status: 'checking' | 'failed' | 'verified'; code?: string; message: string; retryable: boolean };
      recovery?: {
        canResume: boolean;
        reason?: string;
        scope: 'request' | 'run';
        taskIds: string[];
        requestIds: string[];
      };
    };
export type Action = 'watch' extends HelpResponse['action']
  ? HelpResponse['action']
  : HelpResponse['action'] | 'watch' | 'unwatch' | 'dismissAll';
export type HistoryEntry = ChatMessage extends { assistance?: infer Entry }
  ? NonNullable<Entry>
  : {
      kind: HelpCard['query']['kind'];
      question: string;
      participants: HelpCard['participants'];
      decision: string;
      result: string;
      outcome: 'answered' | 'skipped' | 'declined' | 'dismissed' | 'cancelled';
      resolvedAt: number;
    };
export const historyEntry = (message: ChatMessage) =>
  (message as ChatMessage & { assistance?: HistoryEntry }).assistance;
export const identity = (card: Card) => card.stableId || card.id;
export const labels = {
  get choice() { return tr("选择方案"); },
  get input() { return tr("补充资料"); },
  get github() { return tr("GitHub 登录"); },
  get login() { return tr("账号登录"); },
  get manual() { return tr("手动操作"); },
  get permission() { return tr("申请权限"); },
};
export function requestStatus(card: Card) {
  if (card.phase === 'interrupted') return { label: tr("待恢复"), tone: 'warn' } as const;
  if (card.phase === 'resuming') return { label: tr("恢复执行中"), tone: 'activity' } as const;
  if (card.phase === 'checking' || card.verification?.status === 'checking')
    return { label: card.query.kind === 'permission' ? tr("等待系统确认") : tr("正在验证"), tone: 'activity' } as const;
  if (card.verification?.status === 'failed') return { label: tr("验证失败"), tone: 'err' } as const;
  if (card.verified || card.verification?.status === 'verified')
    return card.repo
      ? ({ label: tr("待手动核对"), tone: 'warn' } as const)
      : ({ label: tr("账号已验证"), tone: 'ok' } as const);
  if (card.autoVerify) return { label: tr("自动检测中"), tone: 'activity' } as const;
  return { label: tr("等待你处理"), tone: 'warn' } as const;
}
export const toneClass = {
  warn: 'text-warn bg-warn-soft',
  activity: 'text-activity bg-activity-soft',
  ok: 'text-ok bg-ok-soft',
  err: 'text-err bg-err-soft',
};
export const statusColor = (card: Card) => {
  const { tone } = requestStatus(card);
  return 'var(--status-' + (tone === 'activity' ? 'active' : tone) + ')';
};
export function priority(card: Card) {
  if (card.phase === 'interrupted') return 1;
  if (card.verification?.status === 'failed' && card.phase === 'waiting') return -1;
  if (requestStatus(card).tone === 'activity') return 2;
  return 0;
}
export function preferred(cards: Card[]) {
  return cards.reduce<Card | undefined>(
    (best, card) => (!best || priority(card) < priority(best) ? card : best),
    undefined,
  );
}
export function requestSummary(cards: Card[]) {
  const groups = new Map<string, number>();
  for (const card of cards) {
    const label = requestStatus(card).label;
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  return [...groups].map(([label, n]) => n + tr(" 项") + label).join(' · ');
}
export function shortSummary(cards: Card[]) {
  const first = preferred(cards);
  if (!first) return '';
  const status = requestStatus(first);
  const count = cards.filter((c) => priority(c) === priority(first)).length;
  if (count !== cards.length) {
    const actionable = cards.filter((c) => priority(c) <= 0).length;
    return actionable ? tr("待协助 ") + actionable : status.label + ' ' + count;
  }
  if (count > 1 && priority(first) === 0) return tr("待协助 ") + count;
  return (status.label === tr("等待你处理") ? tr("待协助") : status.label) + (count > 1 ? ' ' + count : '');
}
export function byTask(cards: Card[] = [], runId?: string | null, tasks?: LiveTaskRecord[]) {
  const owners = tasks && new Map(tasks.map(t => [t.task.id, t.agent]));
  const map = new Map<string, Card>();
  for (const card of cards) {
    if (card.repairId || (owners ? card.runId !== runId : runId && card.runId && runId !== card.runId)) continue;
    for (const { taskId, agent } of card.participants) {
      if (!taskId || (owners && owners.get(taskId) !== agent)) continue;
      const prev = map.get(taskId);
      if (!prev || priority(card) < priority(prev)) map.set(taskId, card);
    }
  }
  return map;
}
export function taskGroups(tasks: LiveTaskRecord[], requests: Map<string, Card>) {
  const help: LiveTaskRecord[] = [],
    queued: LiveTaskRecord[] = [],
    running: LiveTaskRecord[] = [],
    merging: LiveTaskRecord[] = [],
    finished: LiveTaskRecord[] = [];
  for (const task of tasks) {
    if (requests.has(task.task.id)) help.push(task);
    else if (task.status === 'running') running.push(task);
    else if (task.status === 'merging') merging.push(task);
    else if (task.status === 'queued') queued.push(task);
    else finished.push(task);
  }
  return { help, queued, running, merging, finished };
}
export function dependency(task: LiveTaskRecord, tasks: LiveTaskRecord[]) {
  if (task.status !== 'queued') return;
  const deps = task.task.dependsOn.filter((id) => !tasks.some((t) => t.task.id === id && t.status === 'done'));
  return deps.length ? tr("等待前置任务 ") + deps.join('、') : undefined;
}

export function recoveryScope(card: Card, cards: Card[], full: boolean, runMode: boolean) {
  const interrupted = cards.filter((c) => c.phase === 'interrupted');
  const run = card.runId ? interrupted.filter((c) => c.runId === card.runId) : [card];
  const recovery = card.recovery;
  const batch = recovery ? recovery.scope === 'run' : !!card.runId;
  const count = batch ? Math.max(1, recovery?.requestIds.length ?? run.length) : 1;
  return {
    canResume: (!card.direct || full) && (recovery?.canResume ?? !!(card.planning || card.direct || runMode)),
    reason:
      recovery?.reason || (card.direct && !full ? tr("请先在侧栏确认当前项目的完全访问权限，再恢复直接执行。") : undefined),
    resumeCount: count,
    taskCount: recovery?.taskIds.length || (batch ? run : [card]).flatMap((c) => c.participants).length,
    // Legacy dismiss clears ALL interrupted cards in this conversation.
    dismissCount: recovery ? 1 : interrupted.length,
    allCount: recovery && card.runId ? Math.max(run.length, count) : 0,
  };
}
