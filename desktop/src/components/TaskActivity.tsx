import { useEffect, useState } from 'react';
import type { LiveTaskRecord } from '../shared/types';
import { formatDuration } from '../shared/routing';

export function TaskActivity({ record }: { record: LiveTaskRecord }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (record.status !== 'running') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [record.status]);
  if (record.status !== 'running' || record.startedAt === undefined) return <>{formatDuration(record.durationMs)}</>;
  if (record.retries?.at(-1)?.started === false) return <>等待重试</>;
  const elapsed = Math.max(0, now - record.startedAt);
  const quiet = Math.max(0, now - (record.lastOutputAt ?? record.startedAt));
  const note =
    quiet >= 60000
      ? `${Math.floor(quiet / 60000)} 分钟无输出`
      : !record.lastOutputAt
        ? '等待首次输出'
        : quiet < 5000
          ? '刚有输出'
          : `${Math.floor(quiet / 1000)} 秒前有输出`;
  return (
    <span
      className="inline-flex flex-wrap gap-x-2 tabular-nums"
      title="部分工具会在执行结束时集中返回结果。点开任务可查看日志。"
    >
      <span>已运行 {elapsed < 1000 ? '0s' : formatDuration(elapsed)}</span>
      <span className={quiet >= 120000 ? 'text-warn' : 'text-ink-muted'}>{note}</span>
    </span>
  );
}
