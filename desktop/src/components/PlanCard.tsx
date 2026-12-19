import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  GitMerge,
  MessageSquarePlus,
  Play,
  X,
} from 'lucide-react';
import { assignAgentPreview, availableAgentSet, groupPlanWaves } from '../shared/routing';
import type { AgentSnapshot, HubConfig, Plan, PlanDecision } from '../shared/types';
import { AgentBadge, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';

interface PlanCardProps {
  busy: boolean;
  plan: Plan;
  decision: PlanDecision;
  config: HubConfig;
  statuses: AgentSnapshot[];
  onExecute: () => void;
  onRevise: (feedback: string) => void;
  onCancel: () => void;
  onOpenBoard: () => void;
}

export function PlanCard({
  busy,
  plan,
  decision,
  config,
  statuses,
  onExecute,
  onRevise,
  onCancel,
  onOpenBoard,
}: PlanCardProps) {
  const [expandedTask, setExpandedTask] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');

  const waves = groupPlanWaves(plan);
  const available = availableAgentSet(statuses);
  const hasUnavailable = plan.tasks.some((t) => assignAgentPreview(t, config, available).noneAvailable);

  const submitRevision = () => {
    const trimmed = feedback.trim();
    if (!trimmed || busy) return;
    onRevise(trimmed);
    setFeedback('');
    setRevising(false);
  };

  return (
    <div className="surface-card rounded-2xl overflow-hidden mt-3 animate-fade-up">
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-line flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[11px] font-mono font-medium uppercase tracking-[0.05em] text-ink-muted">
              执行计划
            </span>
            <span className="text-[11px] text-ink-muted tabular-nums">
              {plan.tasks.length} 个任务 · {waves.length} 批
            </span>
          </div>
          <h4 className="text-[14px] font-semibold text-ink leading-snug">
            {plan.summary || plan.goal}
          </h4>
        </div>
        {decision === 'executed' ? (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0"
            style={{ color: 'var(--text-muted)', backgroundColor: 'var(--bg-hover)' }}
          >
            <Check className="w-3 h-3" />
            已结束
          </span>
        ) : decision === 'running' ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0"
            style={{ color: 'var(--agent-gemini)', backgroundColor: 'var(--agent-gemini-soft)' }}
          >
            <span className="w-1.5 h-1.5 rounded-full animate-pulse-dot" style={{ backgroundColor: 'var(--agent-gemini)' }} />
            执行中
          </span>
        ) : decision === 'cancelled' ? (
          <span className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium bg-hover text-ink-muted shrink-0">
            已取消
          </span>
        ) : decision === 'revised' ? (
          <span className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium bg-hover text-ink-muted shrink-0">
            已调整
          </span>
        ) : null}
      </div>

      {/* Wave-grouped tasks */}
      <div className="divide-y divide-line">
        {waves.map((wave, wIdx) => (
          <div key={wIdx} className="px-4 py-3">
            <div className="flex items-center gap-2 mb-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                第 {wIdx + 1} 批
              </span>
              {wave.length > 1 ? (
                <span className="inline-flex items-center gap-1 text-[10px] text-ink-muted">
                  <GitMerge className="w-3 h-3" />
                  可并行 {wave.length} 项
                </span>
              ) : (
                <span className="text-[10px] text-ink-muted">单独执行</span>
              )}
            </div>
            <div className="space-y-1.5">
              {wave.map((task) => {
                const assign = assignAgentPreview(task, config, available);
                const open = expandedTask === task.id;
                return (
                  <div
                    key={task.id}
                    className="rounded-xl border border-line bg-canvas/60 hover:border-line-strong transition-colors"
                  >
                    <button
                      onClick={() => setExpandedTask(open ? null : task.id)}
                      className="w-full px-3 py-2.5 flex items-center gap-2.5 text-left cursor-pointer"
                    >
                      {open ? (
                        <ChevronDown className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                      )}
                      <span className="font-mono text-[11px] font-semibold text-ink-muted w-12 shrink-0 truncate">
                        {task.id}
                      </span>
                      <AgentBadge agent={assign.agent} />
                      <span className="text-[13px] text-ink font-medium truncate flex-1 min-w-0">
                        {task.title}
                      </span>
                      <div className="hidden sm:flex items-center gap-2 shrink-0">
                        <TaskTypeBadge type={task.type} />
                        {task.dependsOn.length > 0 ? (
                          <span className="font-mono text-[10px] text-ink-muted">
                            ← {task.dependsOn.join(', ')}
                          </span>
                        ) : null}
                      </div>
                    </button>

                    {assign.isFallback ? (
                      <div
                        className="mx-3 mb-2 px-2.5 py-1.5 rounded-lg text-[11px] flex items-center gap-1.5"
                        style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{assign.reason}</span>
                      </div>
                    ) : null}

                    {open ? (
                      <div className="px-3 pb-3 pt-1 border-t border-line/70 space-y-2 text-[12px]">
                        <div>
                          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                            执行说明
                          </div>
                          <p className="text-ink-secondary leading-relaxed whitespace-pre-wrap">
                            {task.instructions}
                          </p>
                        </div>
                        {task.acceptance ? (
                          <div>
                            <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                              完成标准
                            </div>
                            <p className="text-ink-secondary leading-relaxed">{task.acceptance}</p>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Action footer */}
      {decision === 'pending' ? (
        <div className="px-4 py-3 bg-canvas border-t border-line space-y-2.5">
          {revising ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                autoFocus
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitRevision();
                  }
                  if (e.key === 'Escape') setRevising(false);
                }}
                placeholder="说说你想怎么调整，比如「去掉测试任务」或「文案改用英文」..."
                className="flex-1 h-8.5 px-3 rounded-lg bg-surface border border-line text-[13px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong"
              />
              <Button variant="primary" size="sm" onClick={submitRevision} disabled={busy || !feedback.trim()}>
                发送修改
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setRevising(false)}>
                取消
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={onExecute} disabled={busy || hasUnavailable}>
                <Play className="w-3.5 h-3.5 fill-current" />
                执行计划
              </Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setRevising(true)}>
                <MessageSquarePlus className="w-3.5 h-3.5" />
                提出修改
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel} className="ml-auto">
                <X className="w-3.5 h-3.5" />
                取消
              </Button>
            </div>
          )}
        </div>
      ) : decision === 'running' || decision === 'executed' ? (
        <div className="px-4 py-2.5 bg-canvas border-t border-line flex items-center justify-between">
          <span className="text-[12px] text-ink-muted">
            {decision === 'running' ? '执行中，进度和验收结果见看板…' : '运行已结束，交付情况见验收报告'}
          </span>
          <Button variant="ghost" size="sm" onClick={onOpenBoard}>
            查看看板
            <ArrowRight className="w-3.5 h-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
