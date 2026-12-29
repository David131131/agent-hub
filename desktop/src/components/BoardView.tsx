import { phaseLabelFor } from '../i18n/phase';
import { tr } from '../i18n/index.js';
import { byTask, taskGroups } from './assistance/displayState';
import { PlanReviews } from './PlanReviews';
import { ResultsGallery } from './ResultsGallery';
import { DeliveryReport } from './DeliveryReport';
import { useEffect, useState } from 'react';
import { AlertTriangle, KanbanSquare, Layers, MessageSquare } from 'lucide-react';
import { StudioTaskCard, type RenderTaskControls } from './StudioTaskCard';
import { isWaiting, waitingFor } from './taskProgress';
import { agentMeta } from '../shared/routing';
import type { AgentId, PlanReview, Delivery, IsolationMode, LiveTaskRecord } from '../shared/types';
import { LogDrawer } from './LogDrawer';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { AgentDot } from './ui/Icons';
import { RichText } from './ui/RichText';
import { AgentSprite } from './pixel/AgentSprite';
import { PixelBoardStudio } from './pixel/PixelBoardStudio';
import { shouldShowMascot, useMascotMode } from './pixel/registry';

type GroupMode = 'waves' | 'status' | 'agent';

interface BoardViewProps {
  emptyStudio?: React.ReactNode;
  onInspect?: (tab:'changes'|'checks'|'preview')=>void;

  renderTaskControls?: RenderTaskControls;
  focusTask?: { taskId: string };
  requests?: import('../shared/types').HelpCard[];
  runId: string | null;
  mode: IsolationMode | null;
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
  onRequest: (id:string) => void;
  onRetry?: (id: string) => void;
}

export function BoardView({
  emptyStudio,
  onInspect,
  renderTaskControls,
  focusTask,
  requests,
  runId,
  mode,
  delivery,
  planTitle,
  phase,
  warnings,
  planReviews,
  tasks,
  isRunning,
  review,
  reviewer = 'gemini',
  onGoChat,
  onRequest,
  onRetry,
}: BoardViewProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isRunning) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning, runId]);
  const requestMap = byTask(requests,runId,tasks);
  const selectTask = (id:string) => {
    const request = requestMap.get(id);
    if (request) onRequest(request.id);
    else setSelectedId(id);
  };
  const mascotMode = useMascotMode();
  const [section, setSection] = useState<'tasks' | 'report' | 'results'>('tasks');
  const hasReport = !!(delivery || review || planReviews?.length);
  const hasResults = !!(runId && (delivery?.published || delivery?.outcome === 'pending'));
  const page = (onInspect && delivery) || (section === 'results' && !hasResults) || (section === 'report' && !hasReport)
    ? 'tasks' : section;
  const [groupMode, setGroupMode] = useState<GroupMode>('waves');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!focusTask) return;
    setSection('tasks');
    setSelectedId(focusTask.taskId);
  }, [focusTask]);

  const selectedRecord = tasks.find((t) => t.task.id === selectedId) ?? null;

  if (!tasks.length) {
    return (
      <div className="h-full flex flex-col overflow-y-auto">
        {emptyStudio}
        <div className="my-auto">
          <EmptyState
            icon={<KanbanSquare className="w-5 h-5" />}
            title={tr("暂无执行中或已完成的任务")}
            description={tr("主线计划开始执行后，这里会显示各项任务的进度。")}
            action={
              <Button variant="primary" size="sm" onClick={onGoChat}>
                <MessageSquare className="w-3.5 h-3.5" />
                {tr("前往对话")}
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const { help, queued, running, merging, finished } = taskGroups(tasks, requestMap);
  const waitReason = (task: LiveTaskRecord) => waitingFor(task, tasks, requestMap, mode, isRunning);
  const retryCount = tasks.filter((t) => ['failed', 'merge-failed', 'skipped'].includes(t.status)).length;
  const canRetry =
    !isRunning &&
    mode === 'worktree' &&
    retryCount > 0 &&
    !delivery?.error &&
    (delivery?.outcome === 'failed' || delivery?.outcome === 'partial') &&
    !tasks.some((t) => t.status === 'held' || t.status === 'cancelled');
  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const failCount = tasks.filter(
    (t) => t.status === 'failed' || t.status === 'held' || t.status === 'merge-failed',
  ).length;
  const pct = Math.round(finished.length / tasks.length * 100);

  const maxWave = Math.max(...tasks.map((t) => t.waveIndex), 0);
  const taskCount = (n:number) => n===1 ? tr("1 项任务") : tr("{0} 项任务",n);
  const waveGroups = Array.from({ length: maxWave + 1 }, (_, idx) => {
    const items = tasks.filter(t=>t.waveIndex===idx);
    return {key: `wave-${idx}`,label:tr("第 {0} 批",idx+1),sub:taskCount(items.length),items};
  });

  const waiting = [...queued, ...running, ...merging].filter(isWaiting);
  const statusGroups = [
    ...(help.length ? [{ key:'help', label:tr("协助请求"), sub:taskCount(help.length),items:help }] : []),
    ...(waiting.length ? [{ key: 'paused', label: tr("暂停与等待"), sub: tr("暂停 / 受阻 / 重试"), items: waiting }] : []),
    { key: 'queued', label: tr("待执行"), sub: tr("排队或等待依赖"), items: queued.filter(t => !isWaiting(t)) },
    {
      key: 'running',
      label: tr("执行中"),
      sub: merging.some(t => !isWaiting(t)) ? merging.filter(t => !isWaiting(t)).length + tr(" 项待合并") : mode === 'in-place' ? tr("依次执行") : tr("独立执行"),
      items: [...running, ...merging].filter(t => !isWaiting(t)),
    },
    {
      key: 'finished',
      label: tr("已结束"),
      sub: tr("完成 / 异常 / 跳过"),
      items: finished,
    },
  ];

  const agentGroups = [...new Set(tasks.map(t=>t.agent))].map((id) => ({
    key: id,
    label: agentMeta(id).name,
    sub: agentMeta(id).role,
    items: tasks.filter((t) => t.agent === id),
  }));

  const columns = groupMode === 'waves' ? waveGroups : groupMode === 'status' ? statusGroups : agentGroups;

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="shrink-0 px-5 pt-2 pb-3 bg-canvas space-y-2.5">
        <div className="flex items-center gap-3">
          <h2
            className="flex-1 min-w-0 truncate font-semibold text-[15px]"
            title={[planTitle, runId, mode].filter(Boolean).join(' · ')}
          >
            {planTitle || tr("当前执行计划")}
          </h2>
          {isRunning && phase && !help.length && (
            <span className="text-xs text-activity truncate max-w-[32%]" role="status">
              {phaseLabelFor(phase)}
            </span>
          )}
          <span className="text-xs text-ink-secondary tabular-nums shrink-0">
            {doneCount}/{tasks.length}{tr(" 完成")}{failCount > 0 && <span className="text-err ml-1.5">{failCount}{tr(" 异常")}</span>}
          </span>
        </div>
        <div
          className="h-1 rounded-full bg-hover overflow-hidden"
          role="progressbar"
          aria-label={tr("任务进度")}
          aria-valuenow={finished.length}
          aria-valuemax={tasks.length}
          aria-valuetext={tr("{0} 项已结束，{1} 项完成", finished.length,doneCount)}
        >
          <div
            className={
              'h-full rounded-full transition-[width] duration-300 ' +
              (failCount ||
              (delivery && (delivery.outcome !== 'completed' || delivery.verification.status !== 'passed'))
                ? 'bg-warn'
                : isRunning
                  ? 'bg-activity'
                  : 'bg-ok')
            }
            style={{ width: pct + '%' }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {onInspect && delivery ? <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={()=>onInspect(delivery.outcome==='pending'?'changes':'checks')}>
              {delivery.outcome==='pending'?tr("审阅改动"):tr("查看检查结果")}
            </Button>
            {hasResults && <Button size="sm" variant="ghost" onClick={()=>onInspect('preview')}>{tr("预览")}</Button>}
          </div> : <div role="group" aria-label={tr("看板内容")} className="inline-flex items-center rounded-lg p-0.5 bg-hover">
            {(
              [
                { id: 'tasks', label: tr("任务"), enabled: true },
                { id: 'report', label: tr("验收与总结"), enabled: hasReport },
                { id: 'results', label: tr("成果"), enabled: hasResults },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                disabled={!item.enabled}
                aria-pressed={page === item.id}
                title={
                  item.enabled
                    ? undefined
                    : item.id === 'results'
                      ? tr("本次运行暂无可查看的成果")
                      : tr("验收或评审完成后可查看")
                }
                onClick={() => setSection(item.id)}
                className={
                  'flex items-center gap-1.5 rounded-md py-1 px-3 text-[12px] cursor-pointer disabled:cursor-default disabled:opacity-55 ' +
                  (page === item.id
                    ? 'bg-surface font-medium text-ink shadow-xs'
                    : 'text-ink-secondary enabled:hover:text-ink')
                }
              >
                {item.label}
                {item.id === 'report' && delivery?.outcome === 'pending' && (
                  <span aria-label={tr("待审阅")} className="rounded-full size-1.5 bg-warn" />
                )}
              </button>
            ))}
          </div>}
          {page === 'tasks' && (
            <div className="flex items-center gap-2">
              {canRetry && runId && onRetry && (
                <Button variant="primary" size="sm" onClick={() => onRetry(runId)}>
                  {tr("重跑未完成任务（")}{retryCount}）
                </Button>
              )}

              <div role="group" aria-label={tr("任务分组")} className="inline-flex items-center gap-0.5">
                {(
                  [
                    { id: 'waves', label: tr("按批次") },
                    { id: 'status', label: tr("按状态") },
                    { id: 'agent', label: tr("按 Agent") },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    aria-pressed={groupMode === item.id}
                    onClick={() => setGroupMode(item.id)}
                    className={`px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                      groupMode === item.id ? 'bg-hover text-ink' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <div key={page} className="flex-1 min-h-0 overflow-auto px-5 pt-1 pb-6 space-y-4">
        {warnings.length > 0 ? (
          <div className="space-y-1">
            {warnings.map((w, i) => (
              <div
                key={i}
                className="flex items-center gap-2 text-[12px] px-3 py-1.5 rounded-lg"
                style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{w}</span>
              </div>
            ))}
          </div>
        ) : null}
        {onInspect && delivery && (review || !!planReviews?.length) && (
          <details key={runId} className="space-y-2">
            <summary className="cursor-pointer text-xs text-ink-secondary">{review ? tr("本次工作总结") : tr("计划评审")}</summary>
            {review && <RichText text={review} compact />}
            <PlanReviews reviews={planReviews} />
          </details>
        )}
        {page === 'report' && (
          <>
            <p className="text-xs text-ink-muted">
              {runId}{' '}
              {mode &&
                ' · ' +
                  (mode === 'snapshot' ? tr("快照并行隔离") : mode === 'worktree' ? tr("worktree 并行隔离") : tr("原目录串行"))}
            </p>
            {delivery && <DeliveryReport delivery={delivery} runId={runId ?? undefined} />}
            <PlanReviews reviews={planReviews} />
            {review ? (
              <div
                className="surface-card rounded-2xl p-4 border-l-2 space-y-2 animate-fade-up"
                style={{ borderLeftColor: `var(--agent-${reviewer})` }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {mascotMode === 'always' ? (
                    <AgentSprite agent={reviewer} state="done" size={28} />
                  ) : (
                    <AgentDot agent={reviewer} size="sm" />
                  )}
                  <span className="text-[13px] font-semibold text-ink">
                    {agentMeta(reviewer).shortName}{tr(" 工作总结（已完成与待处理事项）")}
                  </span>
                </div>
                <div className="pl-4">
                  <RichText text={review} compact />
                </div>
              </div>
            ) : null}
          </>
        )}
        {page === 'results' &&
          delivery &&
          runId &&
          (delivery.verification.files.length ? (
            <ResultsGallery
              key={delivery.outcome}
              runId={runId}
              files={delivery.verification.files}
              pending={delivery.outcome === 'pending'}
              expanded
            />
          ) : (
            <p className="text-sm text-ink-muted py-8 text-center">
              {tr("本次未记录文件改动，可在「验收与总结」中查看交付说明。")}
            </p>
          ))}
        {page === 'tasks' && (
          <div className="space-y-4">
            {shouldShowMascot(mascotMode, isRunning || help.length>0 || running.length > 0 || merging.length > 0) && (
              <PixelBoardStudio
                tasks={tasks}
                requests={requestMap}
                waitReason={waitReason}
                onSelectTask={selectTask}
              />
            )}
            <div
              className={`grid gap-4 items-start ${
              columns.length === 1
                ? 'grid-cols-1 max-w-xl'
                : columns.length === 2
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1 md:grid-cols-2 min-[70rem]:grid-cols-3'
            }`}
          >
            {columns.map((col) => (
              <section key={col.key} className="space-y-2.5 min-w-0">
                <header className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <Layers className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    <h3 className="text-[12.5px] font-semibold text-ink truncate">{col.label}</h3>
                    {groupMode!=='waves' && <span className="font-mono text-[11px] text-ink-muted tabular-nums">{col.items.length}</span>}
                  </div>
                  <span className="text-[11px] text-ink-muted truncate">{col.sub}</span>
                </header>
                <div className="space-y-2.5">
                  {col.items.length ? (
                    col.items.map((rec) => (
                      <StudioTaskCard
                        key={rec.task.id}
                        now={now}
                        record={rec}
                        renderTaskControls={renderTaskControls}
                        onLog={() => setSelectedId(rec.task.id)}
                        waiting={waitReason(rec)}
                        help={requestMap.get(rec.task.id)}
                        onOpen={() => selectTask(rec.task.id)}
                      />
                    ))
                  ) : (
                    <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[12px] text-ink-muted">
                      {tr("暂无任务")}
                    </div>
                  )}
                </div>
              </section>
            ))}
            </div>
          </div>
        )}
      </div>

      <LogDrawer
        record={selectedRecord}
        runId={runId ?? undefined}
        delivery={delivery}
        waiting={selectedRecord ? waitReason(selectedRecord) : undefined}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}
