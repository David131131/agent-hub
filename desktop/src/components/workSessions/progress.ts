import { tr } from '../../i18n/index.js';
import type { WorkRound } from '../../shared/workSessions.js';
import { active, phaseName } from './model.js';

// Only the pre-live protocol used the status text to describe queue admission.
const legacyQueue = /排队|等待名额|并发|前置任务|同一账号(?:不允许并行|正在咨询)/;
export function queued(round?: WorkRound) {
  if (!round || round.awaitingApproval || round.ended != null || !['running', 'waiting'].includes(round.phase)) return false;
  return round.live ? round.live.stage === 'queued' : round.phase === 'waiting' && legacyQueue.test(round.message);
}

export function needsHelp(round: WorkRound) {
  return round.phase === 'waiting' && round.ended == null && !round.awaitingApproval && !queued(round);
}

export function approving(round: WorkRound) {
  return round.ended == null && round.phase !== 'stopping' && active(round) &&
    (round.awaitingApproval || round.phase === 'confirming' ||
      (round.phase === 'checking' && !!round.checkProgress && !round.checkProgress.started));
}

export function progressLabel(round: WorkRound) {
  if (approving(round)) return round.phase === 'checking' ? tr("检查待确认") : tr("等待确认");
  if (queued(round)) return tr("排队中");
  if (needsHelp(round)) return tr("待协助");
  if (round.phase === 'running' && round.ended == null) {
    switch (round.live?.stage) {
      case 'preparing': return tr("正在准备");
      case 'dispatching': return tr("正在派发");
      case 'finishing': return tr("正在整理改动");
    }
  }
  return phaseName[round.phase];
}

export function activityLabel(label: string) {
  const viewport = /^页面验收 · 视口 ([1-7])\/7 · 浅色与深色$/.exec(label);
  if (viewport) return tr('页面验收 · 视口 {0}/7 · 浅色与深色',viewport[1]);
  // Only the prefix is produced by Agent Hub. Keep the check command verbatim.
  if (label.startsWith('验收 · ')) return tr("验收 · {0}", label.slice('验收 · '.length));
  if (label.startsWith('基线 · ')) return tr("基线 · {0}", label.slice('基线 · '.length));
  const skipped = '已跳过 · ';
  return label.startsWith(skipped) ? tr(skipped) + label.slice(skipped.length) : tr(label);
}

// A pre-dispatch entry may still be the last log line minutes into a quiet
// process. Keep it in the turn history, never present it as the current step.
const early = new Set(['等待成员执行', '已请求原生续接', '核对委托额度和本次授权',
  '正在准备原生续接', '正在派发本轮工作', '等待你批准本次执行', '已取得执行名额，正在调用原成员', '准备独立工作目录', '正在核对来源，等待确认',
  '已收到答复，正在重新核对工作版本', '等待你在主对话中回应协助请求']);
export function recentActivity(round: WorkRound) {
  const entries = round.activity ?? [];
  return active(round) && !queued(round)
    ? entries.filter(line => !legacyQueue.test(line) && !['等待成员执行', '等待你批准本次执行', '等待你在主对话中回应协助请求'].includes(line))
    : entries;
}

export function progressMessage(round: WorkRound) {
  if (!active(round) || round.ended != null || round.phase === 'stopping') return tr(round.message ?? '');
  if (approving(round)) return tr("请查看 Agent Hub 的确认窗口。");
  if (queued(round) || needsHelp(round)) return tr(round.message ?? '');
  if (round.phase === 'checking') return '';
  if (round.live && round.live.stage !== 'executing') return '';
  const message = [round.message, round.activity?.at(-1)].find(line => line && !early.has(line) && !legacyQueue.test(line));
  return message ? activityLabel(message) : '';
}

export function extraActivity(round: WorkRound) {
  if (round.phase !== 'running' || round.ended != null || approving(round) ||
      (round.live && round.live.stage !== 'executing')) return;
  const latest = round.activity?.at(-1);
  if (latest && !early.has(latest) && !legacyQueue.test(latest) && activityLabel(latest) !== progressMessage(round)) {
    return activityLabel(latest);
  }
}

// The native observer reports activity without names. Only the final diff
// can tell us which paths actually changed.
export function observedFiles(round: WorkRound) {
  return round.phase === 'running' && round.ended == null && round.live?.stage === 'executing' &&
    round.live.lastFileAt != null && round.live.lastFileAt >= Math.max(round.started, round.live.since);
}

export function activitySince(round: WorkRound, now: number) {
  const live = round.live;
  if (round.phase !== 'running' || round.ended != null || approving(round) ||
      (live && live.stage !== 'executing')) return;
  const start = Math.max(round.started, live?.since ?? round.started);
  const observations = [
    { kind: 'tool', at: round.lastToolAt },
    { kind: 'file', at: live?.lastFileAt },
    { kind: 'output', at: live?.lastOutputAt },
  ] as const;
  let latest: { kind: typeof observations[number]['kind']; at: number } | undefined;
  let ahead = false;
  for (const {kind, at} of observations) {
    if (at == null || !Number.isFinite(at) || at < start) continue;
    if (at > now) ahead = true;
    else if (!latest || at > latest.at) latest = {kind, at};
  }
  // A client timestamp beyond this clock cannot be aged reliably.
  return { latest, quiet: !!live && !ahead && now - (latest?.at ?? start) >= 300_000 };
}
