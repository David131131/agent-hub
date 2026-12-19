import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  GitBranch,
  KanbanSquare,
  Layers,
  Loader2,
  MessageSquare,
  Undo2,
} from 'lucide-react';
import { AGENT_META, formatDuration } from '../shared/routing';
import type { AgentId, IsolationMode, LiveTaskRecord } from '../shared/types';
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
  planTitle?: string;
  warnings: string[];
  tasks: LiveTaskRecord[];
  isRunning: boolean;
  review?: string;
  reviewer?: AgentId;
  onGoChat: () => void;
}

function TaskCard({
  rec,
  onClick,
}: {
  rec: LiveTaskRecord;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full text-left surface-card rounded-xl p-3.5 hover:bg-hover/70 transition-colors cursor-pointer space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] font-semibold text-ink-muted shrink-0">
            {rec.task.id}
          </span>
          <AgentBadge agent={rec.agent} pulse={rec.status === 'running'} />
        </div>
        <TaskStatusPill status={rec.status} />
      </div>

      <div className="text-[13.5px] font-medium text-ink leading-snug line-clamp-2">
        {rec.task.title}
      </div>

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
          {rec.durationMs !== undefined ? <span>{formatDuration(rec.durationMs)}</span> : null}
        </div>
      </div>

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
  planTitle,
  warnings,
  tasks,
  isRunning,
  review,
  reviewer = 'gemini',
  onGoChat,
}: BoardViewProps) {
  const [groupMode, setGroupMode] = useState<GroupMode>('waves');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copiedUndo, setCopiedUndo] = useState(false);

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

  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const failCount = tasks.filter((t) => t.status === 'failed' || t.status === 'merge-failed').length;
  const pct = Math.round(((doneCount + failCount + tasks.filter((t) => t.status === 'skipped').length) / tasks.length) * 100);

  const undoCmd = startSha ? `git reset --hard ${startSha.slice(0, 10)}` : '';
  const copyUndo = () => {
    void navigator.clipboard.writeText(undoCmd);
    setCopiedUndo(true);
    setTimeout(() => setCopiedUndo(false), 1600);
  };

  const maxWave = Math.max(...tasks.map((t) => t.waveIndex), 0);
  const waveGroups = Array.from({ length: maxWave + 1 }, (_, idx) => ({
    key: `wave-${idx}`,
    label: `第 ${idx + 1} 批`,
    sub: `${tasks.filter((t) => t.waveIndex === idx).length} 项任务`,
    items: tasks.filter((t) => t.waveIndex === idx),
  }));

  const statusGroups = [
    { key: 'queued', label: '待执行', sub: '等待依赖', items: tasks.filter((t) => t.status === 'queued') },
    { key: 'running', label: '执行中', sub: '并发工作中', items: tasks.filter((t) => t.status === 'running') },
    {
      key: 'finished',
      label: '已结束',
      sub: '完成 / 异常 / 跳过',
      items: tasks.filter((t) => ['done', 'failed', 'skipped', 'merge-failed'].includes(t.status)),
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
                  {mode === 'worktree' ? 'worktree 并行隔离' : '原目录串行'}
                </span>
              ) : null}
              <span className="text-[11px] font-medium tabular-nums text-ink-secondary">
                {doneCount}/{tasks.length} 完成
                {failCount > 0 ? <span className="text-err ml-1.5">{failCount} 异常</span> : null}
              </span>
            </div>
            <h2 className="text-[15px] font-semibold text-ink truncate">
              {planTitle || '当前执行计划'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {undoCmd ? (
              <button
                onClick={copyUndo}
                className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded-lg border border-line bg-surface hover:bg-hover text-[11.5px] font-mono text-ink-secondary cursor-pointer transition-colors"
                title="复制撤销本次运行的 Git 命令"
              >
                <Undo2 className="w-3.5 h-3.5 text-ink-muted" />
                <span>{undoCmd}</span>
                {copiedUndo ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3 text-ink-muted" />}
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
                    groupMode === item.id
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Clear 4-step workflow guide */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] pt-0.5">
          {[
            { label: '1. 需求讨论', state: 'done' as const },
            { label: '2. 并行执行', state: isRunning ? ('active' as const) : ('done' as const) },
            {
              label: '3. 自动合并',
              state: isRunning ? ('pending' as const) : ('done' as const),
            },
            {
              label: `4. ${AGENT_META[reviewer].shortName} 总结`,
              state: review ? ('done' as const) : isRunning ? ('pending' as const) : ('active' as const),
            },
          ].map((step, i) => (
            <div key={step.label} className="inline-flex items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium ${
                  step.state === 'done'
                    ? 'bg-ok-soft text-ok'
                    : step.state === 'active'
                      ? 'bg-gemini-soft text-gemini'
                      : 'bg-hover text-ink-muted'
                }`}
              >
                {step.state === 'done' ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : step.state === 'active' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : null}
                {step.label}
              </span>
              {i < 3 ? <span className="text-line-strong">→</span> : null}
            </div>
          ))}
        </div>

        {/* Thin progress track */}
        <div className="h-1.5 w-full rounded-full bg-hover overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${Math.max(pct, isRunning ? 6 : 0)}%`,
              backgroundColor: failCount > 0 ? 'var(--status-warn)' : 'var(--status-ok)',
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
        {review ? (
          <div className="surface-card rounded-2xl p-4 border-l-2 space-y-2 animate-fade-up" style={{ borderLeftColor: `var(--agent-${reviewer})` }}>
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
                    <TaskCard key={rec.task.id} rec={rec} onClick={() => setSelectedId(rec.task.id)} />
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

      <LogDrawer record={selectedRecord} onClose={() => setSelectedId(null)} />
    </div>
  );
}
