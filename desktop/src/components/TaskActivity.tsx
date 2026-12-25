import { tr } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import type { LiveTaskRecord } from '../shared/types';
import { formatDuration } from '../shared/routing';
import { controlWait, latestActivity, pendingRetry, quietAfterMs, silentFor } from './taskProgress';

export function TaskActivity({ record, now }: { record: LiveTaskRecord; now?: number }) {
  const [clock, setClock] = useState(Date.now);
  const externalClock = now !== undefined;
  useEffect(() => {
    if (externalClock || record.status !== 'running') return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [record.status, externalClock]);
  if (record.status !== 'running') return <>{formatDuration(record.durationMs)}</>;
  if (controlWait(record)) return <>{controlWait(record)}</>;
  if (pendingRetry(record)) return <>{tr("等待重试")}</>;
  const current = now ?? clock;
  const elapsed = record.startedAt === undefined ? undefined : Math.max(0, current - record.startedAt);
  const quiet = silentFor(record, current);
  const silent = quiet !== undefined && quiet >= quietAfterMs;
  const note = quiet === undefined
    ? tr("暂无活动时间")
    : quiet >= 60000
      ? Math.floor(quiet / 60000) + tr(" 分钟无输出")
      : latestActivity(record) === undefined
        ? tr("等待首次输出")
        : quiet < 5000
          ? tr("刚有活动")
          : Math.floor(quiet / 1000) + tr(" 秒前有活动");
  return (
    <span className="inline-flex flex-wrap gap-x-2 tabular-nums" title={tr("部分工具会在执行结束时集中返回结果。点开任务可查看日志。")}>
      {elapsed !== undefined && <span>{tr("已运行 ")}{elapsed < 1000 ? '0s' : formatDuration(elapsed)}</span>}
      <span className={silent ? 'text-warn' : 'text-ink-muted'}>{note}</span>
      {silent && <span className="text-warn">{tr("工具可能仍在运行，可查看日志")}</span>}
    </span>
  );
}
