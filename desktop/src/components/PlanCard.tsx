import { tr } from '../i18n/index.js';
import { applyUsageSettings, forecastPlan } from '../../../src/core/usage';
import { proposalAssignments } from '../../../src/core/router';
import { PlanSummary } from './PlanSummary';
import { PlanForecast, useUsage } from './UsageControls';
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
import { canWork, canHostHub, providerId, roster } from '../shared/types';
import {
  agentMeta,
  previewAssignments,
  overrideFor,
  availableAgentSet,
  groupPlanWaves,
  type RoutingSignals,
} from '../shared/routing';
import type { AgentId, ChatMessage, AgentSnapshot, HubConfig, IsolationMode, Plan, PlanDecision } from '../shared/types';
import { AgentBadge, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';

interface PlanCardProps {
  busy: boolean;
  plan: Plan;
  decision: PlanDecision;
  config: HubConfig;
  statuses: AgentSnapshot[];
  signals?: RoutingSignals;
  planIsolation?: IsolationMode;
  fullAccess?: boolean;
  overrides?: ChatMessage['overrides'];
  assignments?: ChatMessage['assignments'];
  adaptive: boolean;
  onAdaptive?: (enabled: boolean) => void;
  onAssign: (taskId: string, agent?: AgentId) => void;
  onExecute: () => void;
  onCoordinate?: () => void;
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
  signals,
  planIsolation,
  fullAccess,
  overrides,
  assignments,
  adaptive,
  onAdaptive,
  onAssign,
  onExecute,
  onCoordinate,
  onRevise,
  onCancel,
  onOpenBoard,
}: PlanCardProps) {
  const [showTasks, setShowTasks] = useState(false);
  const [expandedTask, setExpandedTask] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');

  const usage = useUsage();
  const available = availableAgentSet(statuses);
  const runtime = usage ? applyUsageSettings(config, usage.settings, available) : config;
  const waves = groupPlanWaves(plan);
  const inPlace = !signals?.snapshotAvailable &&
    (planIsolation === 'in-place' || (!planIsolation && signals?.snapshotAvailable === false));
  const slots = inPlace ? 1 : signals?.slotLimit ?? runtime.concurrency;
  const automatic = previewAssignments(waves, runtime, available, signals, overrides, slots);
  const proposal = onCoordinate && decision === 'pending'
    ? proposalAssignments(plan.tasks, overrides) : undefined;
  const preview = proposal ? previewAssignments(waves, runtime, available, signals, proposal, slots) : automatic;
  const conflicts = plan.tasks.filter(t => !overrideFor(overrides, t.id) && t.agent &&
    (t.agent !== automatic.get(t.id)?.agent || automatic.get(t.id)?.noneAvailable));
  const maySkipSummary = !!usage?.settings.localReport && runtime.review && plan.tasks.length===1 && !onCoordinate;
  const estimate = decision === 'pending' && forecastPlan(
    waves, slots,
    id => preview.get(id)?.noneAvailable ? undefined : preview.get(id)?.agent,
    usage?.report?.records ?? [], runtime, adaptive && !inPlace, usage?.report?.modelKeys ?? {},
  );
  if (estimate && maySkipSummary) estimate.calls[0] = Math.max(1, estimate.calls[0]-1);
  const hubCount = [...preview.values()].filter(a => !a.noneAvailable && canHostHub(a.agent)).length;
  const minimumCalls = plan.tasks.length + hubCount;
  const budgetBlocked =
    usage?.report?.settingsInvalid ||
    (!!usage?.settings.dailyLimit && usage.settings.dailyLimit - (usage.report?.today ?? 0) < minimumCalls);
  const hubTask = hubCount > 0;
  const hasUnavailable = [...preview.values()].some((a) => a.noneAvailable);

  const submitRevision = () => {
    const trimmed = feedback.trim();
    if (!trimmed || busy) return;
    onRevise(trimmed);
    setFeedback('');
    setRevising(false);
  };

  return (
    <div className="surface-card rounded-2xl overflow-hidden mt-3 animate-fade-up [overflow-wrap:anywhere]">
      {/* Header */}
      <div className="px-4 pt-4 pb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[11px] font-mono font-medium uppercase tracking-[0.05em] text-ink-muted">
              {tr("执行计划")}
            </span>
            <span className="text-[11px] text-ink-muted tabular-nums">
              {plan.tasks.length}{tr(" 个任务 · ")}{waves.length}{tr(" 批")}{signals?.snapshotAvailable && slots > 1 ? tr(" · 可选快照并行") : ''}
            </span>
          </div>
          <h4 className="text-[14px] font-semibold text-ink leading-snug">{plan.summary || plan.goal}</h4>
          {decision==='pending' && maySkipSummary && <p className="text-xs text-ink-muted mt-1">{tr("顺利通过全部检查后可省一次总结调用")}</p>}
        </div>
        {decision === 'executed' ? (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0"
            style={{ color: 'var(--text-muted)', backgroundColor: 'var(--bg-hover)' }}
          >
            <Check className="w-3 h-3" />
            {tr("已结束")}
          </span>
        ) : decision === 'running' ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0"
            style={{ color: 'var(--status-active)', backgroundColor: 'var(--status-active-soft)' }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full animate-pulse-dot"
              style={{ backgroundColor: 'var(--status-active)' }}
            />
            {tr("执行中")}
          </span>
        ) : decision === 'cancelled' ? (
          <span className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium bg-hover text-ink-muted shrink-0">
            {tr("已取消")}
          </span>
        ) : decision === 'revised' ? (
          <span className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium bg-hover text-ink-muted shrink-0">
            {tr("已调整")}
          </span>
        ) : null}
      </div>

      {decision === 'pending' && conflicts.length > 0 && (
        <div className="mx-4 mt-2 text-xs leading-5 text-warn" role="status">
          {conflicts.map(t => <p key={t.id}>
            {t.title}{tr(" · Lead 建议 ")}{agentMeta(t.agent!).shortName}{tr(" · 批量执行默认 ")}
            {automatic.get(t.id)?.noneAvailable ? tr("暂不可用") : agentMeta(automatic.get(t.id)!.agent).shortName}
          </p>)}
          {onCoordinate ? tr("协调时按计划确认人选。批量执行前请在任务详情中指定负责人。") : tr("批量执行前请在任务详情中指定负责人。")}
          <button type="button" className="ml-1 underline" onClick={() => setShowTasks(true)}>{tr("查看分工")}</button>
        </div>
      )}
      {estimate && (
        <>
          <section aria-label={tr("执行前摘要")}>
            <PlanSummary
              plan={plan}
              preview={preview}
              calls={usage ? undefined : estimate.calls}
              isolation={planIsolation}
              snapshotAvailable={signals?.snapshotAvailable}
              fullAccess={fullAccess}
            />
            {hubTask && <p className="px-4 pb-2 text-xs text-ink-secondary">
              {inPlace ? tr("Hub Agent 需要隔离副本，请启用 Git 或快照，或改派原生成员。") :
                tr("Hub Agent 使用隔离副本，可能多轮调用模型。每轮单独计入用量，运行检查会再次询问。")}
            </p>}
            {usage && <PlanForecast config={runtime} taskCount={minimumCalls} estimate={estimate} />}
          </section>
          <button
            type="button"
            aria-expanded={showTasks}
            onClick={() => setShowTasks(!showTasks)}
            className="w-full flex items-center gap-1.5 px-4 py-2.5 text-xs text-ink-secondary hover:text-ink hover:bg-hover cursor-pointer"
          >
            {showTasks ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {tr("任务明细与分工")}
            {hasUnavailable && <span className="text-warn">{tr("有任务待分配")}</span>}
          </button>
        </>
      )}
      {/* Wave-grouped tasks */}
      <div hidden={decision === 'pending' && !showTasks} className="space-y-4 px-4 py-3">
        {waves.map((wave, wIdx) => (
          <div key={wIdx}>
            <div className="flex items-center gap-2 mb-2">
              <span className="font-mono text-[11px] font-semibold tracking-[0.03em] text-ink-muted">
                {tr("第 ")}{wIdx + 1}{tr(" 批")}
              </span>
              {wave.length > 1 && slots > 1 ? (
                <span className="inline-flex items-center gap-1 text-[10px] text-ink-muted">
                  <GitMerge className="w-3 h-3" />
                  {tr("最多并行 ")}{Math.min(slots, wave.length)}{tr(" 项")}
                </span>
              ) : (
                <span className="text-[10px] text-ink-muted">{wave.length === 1 ? tr("单独执行") : tr("依次执行")}</span>
              )}
            </div>
            <div className="space-y-1.5">
              {wave.map((task) => {
                const suggestion = preview.get(task.id)!;
                const assigned = assignments && Object.hasOwn(assignments, task.id) ? assignments[task.id] : undefined;
                const assign = assigned ?? suggestion;
                const manual = overrideFor(overrides, task.id);
                const pending = decision === 'pending';
                const unavailable = pending && suggestion.noneAvailable;
                const open = expandedTask === task.id;
                return (
                  <div
                    key={task.id}
                    className="rounded-xl bg-hover hover:bg-active transition-colors"
                  >
                    <button
                      aria-expanded={open}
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
                      {unavailable ? <span className="text-xs text-warn">{tr("待分配")}</span>
                        : pending || assigned ? <AgentBadge agent={assign.agent} /> : null}
                      <span className="text-[13px] text-ink font-medium truncate flex-1 min-w-0">{task.title}</span>
                      <div className="hidden sm:flex items-center gap-2 shrink-0">
                        <TaskTypeBadge type={task.type} />
                        {task.dependsOn.length > 0 ? (
                          <span className="font-mono text-[10px] text-ink-muted max-w-24 truncate">← {task.dependsOn.join(', ')}</span>
                        ) : null}
                      </div>
                    </button>

                    {(pending || assigned) && (
                      <div className="mx-3 pb-2.5 flex flex-wrap gap-x-3 gap-y-1.5 items-center">
                        {pending && (
                          <select
                            className="ml-6 max-w-[calc(100%-1.5rem)] h-7 rounded-lg bg-surface border border-line px-2 text-[11.5px] text-ink cursor-pointer disabled:opacity-60"
                            aria-label={tr("{0}的负责人", task.title)}
                            disabled={busy}
                            value={manual ?? ''}
                            onChange={(e) => onAssign(task.id, (e.target.value || undefined) as AgentId | undefined)}
                          >
                            <option value="">{proposal && task.agent ? tr("按 Lead 建议") : tr("自动分配")}</option>
                            {roster(runtime.enabledAgents).filter(id=>canWork(runtime,id)).map((id) => {
                              const why = !runtime.enabledAgents.includes(id) ? tr("未启用") : !available.has(id)
                                ? tr("不可用")
                                : config.smartRouting.enabled && (signals?.remaining?.[providerId(id)] ?? signals?.remaining?.[id]) === 0
                                  ? tr("额度已用完")
                                  : '';
                              return (
                                <option key={id} value={id} disabled={!!why}>
                                  {agentMeta(id).shortName}{canHostHub(id) ? ' · Hub' : ''}
                                  {why && `（${why}）`}
                                </option>
                              );
                            })}
                          </select>
                        )}
                        <span
                          className="flex flex-1 min-w-[140px] gap-1.5 items-center text-[11.5px] text-ink-muted leading-relaxed"
                          style={unavailable ? { color: 'var(--status-warn)' } : undefined}
                        >
                          {unavailable && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                          {!assigned && !manual && proposal && task.agent && !unavailable ? tr("按 Lead 建议") : assign.reason}
                        </span>
                      </div>
                    )}

                    {open ? (
                      <div className="px-3 pb-3.5 pt-1.5 space-y-2.5 text-[12px]">
                        <div>
                          <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                            {tr("执行说明")}
                          </div>
                          <p className="text-ink-secondary leading-relaxed whitespace-pre-wrap">{task.instructions}</p>
                        </div>
                        {task.acceptance ? (
                          <div>
                            <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                              {tr("完成标准")}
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
          {onAdaptive && !inPlace && waves.length > 1 && (
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input type="checkbox" className="mt-0.5 w-4 h-4 accent-current shrink-0" checked={adaptive}
                disabled={busy} onChange={e => onAdaptive(e.target.checked)} aria-label={tr("本次动态调整计划")} />
              <span>
                <span className="block text-[12.5px] font-medium text-ink">{tr("本次动态调整计划")}</span>
                <span className="block text-[11.5px] text-ink-muted mt-0.5 leading-relaxed">
                  {tr("隔离执行时，Lead 可在批次间补充任务说明和前置依赖。最多额外调用 ")}{config.adaptivePlanning.maxReviews}{tr(" 次。")}
                </span>
              </span>
            </label>
          )}
          {config.smartRouting.enabled && (
            <p className="text-[11.5px] text-ink-muted">
              {tr("自动分配会在任务启动时复核。手动指定仅对本次计划生效，执行中若触发限流仍会交接。")}
            </p>
          )}
          {revising ? (
            <div className="flex items-center gap-2">
              <textarea
                rows={2}
                autoFocus
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                onKeyDown={(e) => {
                  if(e.nativeEvent.isComposing || e.nativeEvent.keyCode===229)return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitRevision();
                  }
                  if (e.key === 'Escape') setRevising(false);
                }}
                placeholder={tr("输入调整要求，例如“移除测试任务”或“将文案改为英文”…")}
                className="flex-1 min-w-0 min-h-14 max-h-40 resize-y py-2 px-3 rounded-lg bg-surface border border-line text-[13px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong"
              />
              <Button variant="primary" size="sm" onClick={submitRevision} disabled={busy || !feedback.trim()}>
                {tr("发送修改")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setRevising(false)}>
                {tr("取消")}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {onCoordinate && <Button size="sm" variant="primary" disabled={busy||usage?.saving} onClick={onCoordinate}>
                {tr("交给 Lead 协调")}
              </Button>}
              <Button
                variant={onCoordinate?'secondary':'primary'}
                size="sm"
                onClick={onExecute}
                disabled={busy || conflicts.length > 0 || hasUnavailable || (inPlace && hubTask) || budgetBlocked || usage?.saving}
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                {onCoordinate?tr("批量执行"):tr("执行计划")}
              </Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setRevising(true)}>
                <MessageSquarePlus className="w-3.5 h-3.5" />
                {tr("提出修改")}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel} className="ml-auto">
                <X className="w-3.5 h-3.5" />
                {tr("取消")}
              </Button>
            </div>
          )}
        </div>
      ) : decision === 'running' || decision === 'executed' ? (
        <div className="px-4 py-2.5 bg-canvas border-t border-line flex items-center justify-between">
          <span className="text-[12px] text-ink-muted">
            {decision === 'running' ? tr("执行中，进度和验收结果见看板…") : tr("运行已结束，交付情况见验收报告")}
          </span>
          <Button variant="ghost" size="sm" onClick={onOpenBoard}>
            {tr("查看看板")}
            <ArrowRight className="w-3.5 h-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
