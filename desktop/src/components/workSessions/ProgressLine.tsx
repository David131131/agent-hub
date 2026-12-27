import { useSyncExternalStore } from 'react';
import { language, tr } from '../../i18n';
import type { WorkMember, WorkRound } from '../../shared/workSessions';
import { active, elapsedLabel, usage } from './model';
import { activitySince, approving, progressLabel, queued } from './progress';

// All mounted timers share one local clock. No polling of the worker or IPC.
let now = Date.now();
const listeners = new Set<() => void>();
let timer: number | undefined;
function tick() {
  now = Date.now();
  for (const update of listeners) update();
}
// A macOS window may be marked hidden merely because another window
// covers it. Keep the shared timer alive. Resync from wall time even when
// Chromium has suspended the renderer and not delivered any interval.
function observeClock(add: boolean) {
  for (const event of ['visibilitychange', 'resume']) {
    if (add) document.addEventListener(event, tick);
    else document.removeEventListener(event, tick);
  }
  for (const event of ['focus', 'pageshow']) {
    if (add) window.addEventListener(event, tick);
    else window.removeEventListener(event, tick);
  }
}
function subscribe(update: () => void) {
  listeners.add(update);
  if (listeners.size === 1) {
    observeClock(true);
    timer = window.setInterval(tick, 1000);
    tick();
  }
  return () => {
    listeners.delete(update);
    if (!listeners.size) {
      observeClock(false);
      window.clearInterval(timer);
    }
  };
}
const readClock = () => now;

function useClock() {
  useSyncExternalStore(subscribe, readClock, readClock);
  // A new IPC snapshot can arrive between ticks. Its observations must
  // not look like future timestamps against the previous local tick.
  return Date.now();
}

export function ActivityClock(props: { round: WorkRound } | { started: number; label: string }) {
  const round = 'round' in props ? props.round : undefined;
  const at = useClock();
  const observed = round && activitySince(round, at);
  const seen = observed?.latest;
  const latest = seen?.kind === 'tool' ? tr("上次工具活动 {0}前", elapsedLabel(seen.at, at)) :
    seen?.kind === 'output' ? tr("上次输出 {0}前", elapsedLabel(seen.at, at)) :
    seen?.kind === 'file' ? tr("上次文件变动 {0}前", elapsedLabel(seen.at, at)) : undefined;
  return (
    <span className="tabular-nums text-ink-secondary" role="timer">
      {'round' in props ? tr("本轮已过 {0}", elapsedLabel(props.round.started, at)) : props.label + ' ' + elapsedLabel(props.started, at)}
      {latest && <> · {latest}</>}
      {observed && round?.live && (round.lastToolAt == null || round.lastToolAt < round.live.since) &&
        <> · {tr("客户端尚未报告工具明细")}</>}
      {observed?.quiet && <span className="block text-warn">{tr("近 5 分钟没有可见活动，客户端可能仍在执行。")}</span>}
    </span>
  );
}

export function CheckActivity({ progress }: { progress: NonNullable<WorkRound['checkProgress']> }) {
  const at = useClock();
  const { index, total, name, started, lastOutput } = progress;
  return (
    <span className="flex flex-wrap items-center gap-x-2 tabular-nums" data-live-check="">
      <span role="status" className="text-activity">
        {tr("第 {0}/{1} 项 · {2}",index,total,name==='项目检查'?tr("项目检查"):name)}
      </span>
      <span className="text-ink-secondary" role="timer">
        {!started ? tr("等待你确认") : <>
          {tr("已运行 ")}{elapsedLabel(started, at)} ·{' '}
          {lastOutput ? tr("上次输出 {0}前", elapsedLabel(lastOutput, at)) : tr("等待首次输出")}
        </>}
      </span>
    </span>
  );
}

export function Phase({ round }: { round?: WorkRound }) {
  if (!round) return <span className="text-ink-muted">{tr("未开始")}</span>;
  const tone = ['failed', 'interrupted'].includes(round.phase) ? 'text-err' :
    approving(round) || queued(round) || ['waiting', 'pending'].includes(round.phase) ? 'text-warn' :
    active(round) ? 'text-activity' : round.phase === 'published' ? 'text-ok' : 'text-ink-secondary';
  return <span className={'shrink-0 font-medium ' + tone}>{progressLabel(round)}</span>;
}

const count = (value?:number) => value == null ? tr("未报告") : value.toLocaleString(language());
export function RoundUsage({round, engine}: {round: WorkRound; engine?: WorkMember['engine']}) {
  const {inputTokens, outputTokens, includedCacheRead, cacheRead} = round;
  if (round.revalidatedFrom && round.calls === 0) return <span>{usage(round)}</span>;
  const hasBreakdown = [inputTokens, outputTokens, includedCacheRead, cacheRead].some(value => value != null);
  return <div className="text-ink-secondary tabular-nums space-y-0.5" data-round-usage="">
    <p>{engine === 'native' && round.calls != null && !active(round)
      ? <>{tr("原生调用 {0} 次", round.calls)} · {round.tokens == null ? tr("Token 未上报") : count(round.tokens) + ' Token'}</>
      : usage(includedCacheRead == null ? round : {...round, includedCacheRead:undefined})}</p>
    {hasBreakdown && <p className="flex flex-wrap gap-x-3">
      <span>{engine === 'native' ? tr("原生输入") : tr("输入")} {count(inputTokens)}
        {includedCacheRead != null && <> {tr("（含缓存读取 {0}）", count(includedCacheRead))}</>}</span>
      <span>{tr("输出")} {count(outputTokens)}</span>
      {includedCacheRead == null && cacheRead != null && <span>{tr("缓存读取")} {count(cacheRead)} · {tr("与输入的关系未报告")}</span>}
    </p>}
    {!hasBreakdown && !active(round) && !!round.calls && <p>{tr("客户端未报告输入和输出明细。")}</p>}
  </div>;
}
