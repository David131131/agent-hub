import { PlanReviews } from './PlanReviews';
import { DeliveryReport } from './DeliveryReport';
import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileCode2,
  GitBranch,
  KanbanSquare,
  Layers,
  Loader2,
  MessageSquare,
} from 'lucide-react';
import { TaskActivity } from './TaskActivity';
import { AGENT_META } from '../shared/routing';
import type { AgentId, PlanReview, Delivery, IsolationMode, LiveTaskRecord } from '../shared/types';
import { AGENT_IDS } from '../shared/types';
import { LogDrawer } from './LogDrawer';
import { AgentBadge, TaskStatusPill, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { AgentDot } from './ui/Icons';
import { RichText } from './ui/RichText';

type GroupMode = 'waves' | 'status' | 'agent';

interface BoardViewProps {
  runId: string | null;
  mode: IsolationMode | null;
  startSha?: string;
  delivery?: Delivery;
  phase?: string;
  planTitle?: string;
  warnings: string[];
  planReviews?: PlanReview[];
  tasks: LiveTaskRecord[];
  isRunning: boolean;
  review?: string;
  reviewer?: AgentId;
  onGoChat: () => void;
  onRetry?: (id: string) => void;
}

function TaskCard({ rec, waiting, onClick }: { rec: LiveTaskRecord; waiting?: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="w-full text-left surface-card rounded-xl p-3.5 hover:bg-hover/70 transition-colors cursor-pointer space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] font-semibold text-ink-muted shrink-0">{rec.task.id}</span>
          <AgentBadge agent={rec.agent} pulse={rec.status === 'running'} />
        </div>
        <TaskStatusPill status={rec.status} />
      </div>

      <div className="text-[13.5px] font-medium text-ink leading-snug line-clamp-2">{rec.task.title}</div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-ink-muted">
        <div className="flex items-center gap-1.5">
          <TaskTypeBadge type={rec.task.type} />
          {rec.task.dependsOn.length > 0 ? (
            <span className="font-mono text-[10px]">← {rec.task.dependsOn.join(', ')}</span>
          ) : null}
        </div>
        <div className="flex items-center gap-2 font-mono tabular-nums">
          {rec.filesChanged.length > 0 ? (
            <span className="inline-flex items-center gap-0.5">
              <FileCode2 className="w-3 h-3" />
              {rec.filesChanged.length}
            </span>
          ) : null}
          {rec.status === 'running' || rec.durationMs !== undefined ? <TaskActivity record={rec} /> : null}
        </div>
      </div>

      {waiting && <div className="text-[11px] text-ink-muted">{waiting}</div>}
      {rec.status === 'running' &&
        rec.agent === 'claude' &&
        rec.output.trim().split('\n').at(-1)?.startsWith('Claude · ') && (
          <div className="text-[11px] text-ink-secondary truncate">
            {rec.output.trim().split('\n').at(-1)?.slice(0, 45)}
          </div>
        )}
      {rec.retries?.length ? (
        <div className="rounded-lg px-2.5 py-1.5 text-[11.5px] bg-hover text-ink-secondary">
          {rec.status === 'running' && !rec.retries.at(-1)?.started
            ? `${rec.retries.at(-1)?.reason} · 等待第 ${rec.retries.length} 次重试`
            : rec.retries.some((r) => r.started)
              ? `已自动重试 ${rec.retries.filter((r) => r.started).length} 次`
              : '重试前已停止'}
        </div>
      ) : null}
      {rec.handoffHistory?.length ? (
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[10.5px] truncate"
          style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
          title="原 agent 额度不足，已自动保留文件并交接给新 agent 接力完成"
        >
          <span className="truncate">
            接力：{rec.handoffHistory.map((h) => `${h.fromAgent} → ${h.toAgent}`).join(' · ')}
          </span>
        </div>
      ) : null}

      {rec.keptBranch ? (
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-md font-mono text-[10px] truncate"
          style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
        >
          <GitBranch className="w-3 h-3 shrink-0" />
          <span className="truncate">{rec.keptBranch}</span>
        </div>
      ) : rec.mergeDetail && rec.status === 'done' ? (
        <div className="text-[11px] text-ok truncate">↳ {rec.mergeDetail}</div>
      ) : null}
    </button>
  );
}

export function BoardView({
  runId,
  mode,
  startSha,
  delivery,
  phase,
  planTitle,
  warnings,
  planReviews,
  tasks,
  isRunning,
  review,
  reviewer = 'gemini',
  onGoChat,
  onRetry,
}: BoardViewProps) {
  const [groupMode, setGroupMode] = useState<GroupMode>('waves');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copiedDiff, setCopiedDiff] = useState(false);

  const selectedRecord = tasks.find((t) => t.task.id === selectedId) ?? null;

  if (!tasks.length) {
    return (
      <div className="h-full flex items-center justify-center">
        <EmptyState
          icon={<KanbanSquare className="w-5 h-5" />}
          title="还没有正在执行或完成的任务"
          description="先在「对话」中告诉 Claude 你想做什么，确认计划卡片后，所有并行批次与实时日志都会汇总到这里。"
          action={
            <Button variant="primary" size="sm" onClick={onGoChat}>
              <MessageSquare className="w-3.5 h-3.5" />
              前往对话
            </Button>
          }
        />
      </div>
    );
  }

  const running = tasks.filter((t) => t.status === 'running');
  const merging = tasks.filter((t) => t.status === 'merging');
  function waitReason(t: LiveTaskRecord) {
    if (!isRunning || t.status !== 'queued') return;
    const deps = t.task.dependsOn.filter((id) => !tasks.some((r) => r.task.id === id && r.status === 'done'));
    if (deps.length) return '等待前置任务 ' + deps.join('、');
    if (running.some((r) => r.waveIndex === t.waveIndex))
      return mode === 'in-place' ? '原目录串行，等待 ' + running[0].task.id + ' 结束' : '等待空闲执行名额';
    if (merging.length) return '等待本批合并';
    if (running.length) return '等待前一批结束';
    return '等待调度';
  }
  const retryCount = tasks.filter(t => ['failed', 'merge-failed', 'skipped'].includes(t.status)).length;
  const canRetry = !isRunning && mode === 'worktree' && retryCount > 0 && !delivery?.error &&
    (delivery?.outcome === 'failed' || delivery?.outcome === 'partial') &&
    !tasks.some(t => t.status === 'held' || t.status === 'cancelled');
  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const failCount = tasks.filter((t) => t.status === 'failed' || t.status === 'held' || t.status === 'merge-failed').length;
  const pct = Math.round(((doneCount + failCount + tasks.filter((t) => (t.status === 'skipped' || t.status === 'cancelled')).length) / tasks.length) * 100);

  const diffCmd = startSha ? `git diff ${startSha.slice(0, 10)} ${delivery?.candidate ?? 'HEAD'}` : '';
  const copyDiff = () => {
    void navigator.clipboard.writeText(diffCmd);
    setCopiedDiff(true);
    setTimeout(() => setCopiedDiff(false), 1600);
  };

  const maxWave = Math.max(...tasks.map((t) => t.waveIndex), 0);
  const waveGroups = Array.from({ length: maxWave + 1 }, (_, idx) => ({
    key: `wave-${idx}`,
    label: `第 ${idx + 1} 批`,
    sub: `${tasks.filter((t) => t.waveIndex === idx).length} 项任务`,
    items: tasks.filter((t) => t.waveIndex === idx),
  }));

  const statusGroups = [
    { key: 'queued', label: '待执行', sub: '排队或等待依赖', items: tasks.filter((t) => t.status === 'queued') },
    {
      key: 'running',
      label: '执行中',
      sub: merging.length ? `${merging.length} 项待合并` : mode === 'in-place' ? '依次执行' : '独立执行',
      items: [...running, ...merging],
    },
    {
      key: 'finished',
      label: '已结束',
      sub: '完成 / 异常 / 跳过',
      items: tasks.filter((t) => ['done', 'failed', 'skipped', 'cancelled', 'held', 'merge-failed'].includes(t.status)),
    },
  ];

  const agentGroups = (AGENT_IDS as readonly AgentId[]).map((id) => ({
    key: id,
    label: AGENT_META[id].name,
    sub: AGENT_META[id].role,
    items: tasks.filter((t) => t.agent === id),
  }));

  const columns = groupMode === 'waves' ? waveGroups : groupMode === 'status' ? statusGroups : agentGroups;

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Run summary header */}
      <div className="shrink-0 px-6 py-4 border-b border-line bg-canvas space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-0.5">
              <span className="font-mono text-[11px] text-ink-muted">{runId ?? '执行中'}</span>
              {mode ? (
                <span className="text-[11px] text-ink-muted bg-hover px-2 py-0.5 rounded-full">
                  {mode === 'worktree' ? 'worktree 并行隔离' : '原目录串行 · 同时执行 1 项'}
                </span>
              ) : null}
              <span className="text-[11px] font-medium tabular-nums text-ink-secondary">
                {doneCount}/{tasks.length} 完成
                {failCount > 0 ? <span className="text-err ml-1.5">{failCount} 异常</span> : null}
              </span>
            </div>
            <h2 className="text-[15px] font-semibold text-ink truncate">{planTitle || '当前执行计划'}</h2>
          </div>

          <div className="flex items-center gap-2">
            {canRetry && runId && onRetry && (
              <Button variant="primary" size="sm" onClick={() => onRetry(runId)}>
                重跑未完成任务（{retryCount}）
              </Button>
            )}
            {diffCmd ? (
              <button
                onClick={copyDiff}
                className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded-lg border border-line bg-surface hover:bg-hover text-[11.5px] font-mono text-ink-secondary cursor-pointer transition-colors"
                title="复制对比起始版本的 Git 命令"
              >
                <GitBranch className="w-3.5 h-3.5 text-ink-muted" />
                <span>{delivery?.candidate ? '对比候选版本' : diffCmd}</span>
                {copiedDiff ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3 text-ink-muted" />}
              </button>
            ) : null}

            <div className="inline-flex items-center rounded-lg bg-hover p-0.5 border border-line">
              {(
                [
                  { id: 'waves', label: '按批次' },
                  { id: 'status', label: '按状态' },
                  { id: 'agent', label: '按 Agent' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  onClick={() => setGroupMode(item.id)}
                  className={`px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                    groupMode === item.id ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {isRunning && (
          <div className="flex items-center gap-2 text-[12px] text-ink-secondary">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            {phase || '准备执行'}
            {running.length > 0 && (
              <span className="truncate text-ink">
                · {running.map((t) => t.task.id + ' ' + AGENT_META[t.agent].shortName).join('、')} 正在执行
              </span>
            )}
            {!!merging.length && <span className="text-warn">· {merging.map((t) => t.task.id).join('、')} 待合并</span>}
          </div>
        )}

        {/* Thin progress track */}
        <div className="h-1.5 w-full rounded-full bg-hover overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${Math.max(pct, isRunning ? 6 : 0)}%`,
              backgroundColor:
                failCount > 0 ||
                (delivery && (delivery.outcome !== 'completed' || delivery.verification.status !== 'passed'))
                  ? 'var(--status-warn)'
                  : 'var(--status-ok)',
            }}
          />
        </div>

        {warnings.length > 0 ? (
          <div className="space-y-1">
            {warnings.map((w, i) => (
              <div
                key={i}
                className="flex items-center gap-2 text-[12px] px-3 py-1.5 rounded-lg"
                style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Board columns + post-run summary */}
      <div className="flex-1 overflow-auto p-6 space-y-6">
        {delivery && <DeliveryReport delivery={delivery} />}
        <PlanReviews reviews={planReviews} />
        {review ? (
          <div
            className="surface-card rounded-2xl p-4 border-l-2 space-y-2 animate-fade-up"
            style={{ borderLeftColor: `var(--agent-${reviewer})` }}
          >
            <div className="flex items-center gap-2">
              <AgentDot agent={reviewer} size="sm" />
              <span className="text-[13px] font-semibold text-ink">
                {AGENT_META[reviewer].shortName} 工作总结（做了什么 / 还没做什么）
              </span>
            </div>
            <div className="pl-4">
              <RichText text={review} compact />
            </div>
          </div>
        ) : null}

        <div
          className={`grid gap-4 items-start ${
            columns.length === 1
              ? 'grid-cols-1 max-w-xl'
              : columns.length === 2
                ? 'grid-cols-1 md:grid-cols-2'
                : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
          }`}
        >
          {columns.map((col) => (
            <section key={col.key} className="space-y-2.5 min-w-0">
              <header className="flex items-center justify-between px-1">
                <div className="flex items-center gap-2 min-w-0">
                  <Layers className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                  <h3 className="text-[12.5px] font-semibold text-ink truncate">{col.label}</h3>
                  <span className="font-mono text-[11px] text-ink-muted tabular-nums">{col.items.length}</span>
                </div>
                <span className="text-[11px] text-ink-muted truncate">{col.sub}</span>
              </header>
              <div className="space-y-2.5">
                {col.items.length ? (
                  col.items.map((rec) => (
                    <TaskCard
                      key={rec.task.id}
                      rec={rec}
                      waiting={waitReason(rec)}
                      onClick={() => setSelectedId(rec.task.id)}
                    />
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[12px] text-ink-muted">
                    暂无任务
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>
      </div>

      <LogDrawer
        record={selectedRecord}
        waiting={selectedRecord ? waitReason(selectedRecord) : undefined}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}
