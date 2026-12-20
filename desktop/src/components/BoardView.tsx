import { byTask, dependency, requestStatus, taskGroups, toneClass } from './assistance/displayState';
import { PlanReviews } from './PlanReviews';
import { ResultsGallery } from './ResultsGallery';
import { DeliveryReport } from './DeliveryReport';
import { useEffect, useState } from 'react';
import { AlertTriangle, FileCode2, GitBranch, KanbanSquare, Layers, MessageSquare } from 'lucide-react';
import { TaskActivity } from './TaskActivity';
import { agentMeta } from '../shared/routing';
import type { AgentId, PlanReview, Delivery, IsolationMode, LiveTaskRecord } from '../shared/types';
import { LogDrawer } from './LogDrawer';
import { AgentBadge, TaskStatusPill, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { AgentDot } from './ui/Icons';
import { RichText } from './ui/RichText';
import { AgentSprite } from './pixel/AgentSprite';
import { PixelBoardStudio } from './pixel/PixelBoardStudio';
import { shouldShowMascot, useMascotMode, visualStateForTaskStatus } from './pixel/registry';

type GroupMode = 'waves' | 'status' | 'agent';

interface BoardViewProps {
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

function TaskCard({ rec, waiting, help, onClick }: { rec: LiveTaskRecord; help?:import('../shared/types').HelpCard; waiting?: string; onClick: () => void }) {
  const mascotMode = useMascotMode();
  const dependencyWait = !!waiting && !!rec.task.dependsOn.length && waiting.startsWith('等待前置任务');
  const isActive = !help && (rec.status === 'running' || rec.status === 'merging');
  const showSprite = shouldShowMascot(mascotMode, isActive || !!help);
  const status = help && requestStatus(help);
  return (
    <button
      onClick={onClick}
      data-task={rec.task.id}
      className="w-full [overflow-wrap:anywhere] text-left surface-card rounded-xl p-3.5 hover:bg-hover/70 transition-colors cursor-pointer space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          {showSprite ? (
            <AgentSprite
              agent={rec.agent}
              state={help ? status?.tone==='err'?'error':'thinking' : visualStateForTaskStatus(rec.status)}
              size={30}
              shadow={isActive}
            />
          ) : null}
          <span className="font-mono text-[11px] font-semibold text-ink-muted truncate">{rec.task.id}</span>
          <AgentBadge agent={rec.agent} pulse={!help && rec.status === 'running'} />
        </div>
        {status ? <span className={'text-[11px] rounded-md px-2 py-1 shrink-0 '+toneClass[status.tone]}>{status.label}</span>
          : dependencyWait ? <span className="text-xs text-ink-secondary">等待前置任务</span> : <TaskStatusPill status={rec.status} />}
      </div>

      <div className="text-[13.5px] font-medium text-ink leading-snug line-clamp-2">{rec.task.title}</div>

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 pt-0.5 text-[11px] text-ink-muted">
        <div className="flex items-center gap-1.5">
          <TaskTypeBadge type={rec.task.type} />
          {rec.task.dependsOn.length > 0 ? (
            <span className="font-mono text-[10px]">← {rec.task.dependsOn.join(', ')}</span>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-2 font-mono tabular-nums">
          {rec.filesChanged.length > 0 ? (
            <span className="inline-flex items-center gap-0.5">
              <FileCode2 className="w-3 h-3" />
              {rec.filesChanged.length}
            </span>
          ) : null}
          {help ? <span className="text-warn">处理请求 →</span> : rec.status === 'running' || rec.durationMs !== undefined ? <TaskActivity record={rec} /> : null}
        </div>
      </div>

      {waiting && <div className="text-[11px] text-ink-muted">{waiting}</div>}
      {help ? <div className="text-xs text-ink-secondary line-clamp-2">{help.query.question}</div> : rec.status === 'running' && rec.steps?.length ? (
        <div className="text-[11px] text-ink-secondary truncate">
          {[rec.steps.at(-1)?.label, rec.steps.at(-1)?.files?.[0] ?? rec.workerId].filter(Boolean).join(' · ')}
        </div>
      ) : null}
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
            接力：{rec.handoffHistory.map((h) => `${agentMeta(h.fromAgent).shortName} → ${agentMeta(h.toAgent).shortName}`).join(' · ')}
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
  const requestMap = byTask(requests,runId);
  const selectTask = (id:string) => {
    const request = requestMap.get(id);
    if (request) onRequest(request.id);
    else setSelectedId(id);
  };
  const mascotMode = useMascotMode();
  const [section, setSection] = useState<'tasks' | 'report' | 'results'>('tasks');
  const hasReport = !!(delivery || review || planReviews?.length);
  const hasResults = !!(runId && (delivery?.published || delivery?.outcome === 'pending'));
  const page = (section === 'results' && !hasResults) || (section === 'report' && !hasReport) ? 'tasks' : section;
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
      <div className="h-full flex items-center justify-center">
        <EmptyState
          icon={<KanbanSquare className="w-5 h-5" />}
          title="还没有正在执行或完成的任务"
          description="先在「对话」中告诉 Lead 你想做什么，确认计划卡片后，所有并行批次与实时日志都会汇总到这里。"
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

  const { help, queued, running, merging, finished } = taskGroups(tasks, requestMap);
  function waitReason(t: LiveTaskRecord) {
    const request = requestMap.get(t.task.id);
    if (request) return requestStatus(request).label;
    if (!isRunning || t.status !== 'queued') return;
    const deps = dependency(t,tasks);
    if (deps) return deps;
    if (running.some((r) => r.waveIndex === t.waveIndex))
      return mode === 'in-place' ? '原目录串行，等待 ' + running[0].task.id + ' 结束' : '等待空闲执行名额';
    if (merging.length) return '等待本批合并';
    if (running.length) return '等待前一批结束';
    return '等待调度';
  }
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
  const pct = Math.round(
    ((doneCount + failCount + tasks.filter((t) => t.status === 'skipped' || t.status === 'cancelled').length) /
      tasks.length) *
      100,
  );

  const maxWave = Math.max(...tasks.map((t) => t.waveIndex), 0);
  const waveGroups = Array.from({ length: maxWave + 1 }, (_, idx) => ({
    key: `wave-${idx}`,
    label: `第 ${idx + 1} 批`,
    sub: `${tasks.filter((t) => t.waveIndex === idx).length} 项任务`,
    items: tasks.filter((t) => t.waveIndex === idx),
  }));

  const statusGroups = [
    ...(help.length ? [{ key:'help', label:'协助请求', sub:help.length+' 项任务',items:help }] : []),
    { key: 'queued', label: '待执行', sub: '排队或等待依赖', items: queued },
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
            {planTitle || '当前执行计划'}
          </h2>
          {isRunning && phase && !help.length && (
            <span className="text-xs text-activity truncate max-w-[32%]" role="status">
              {phase}
            </span>
          )}
          <span className="text-xs text-ink-secondary tabular-nums shrink-0">
            {doneCount}/{tasks.length} 完成{failCount > 0 && <span className="text-err ml-1.5">{failCount} 异常</span>}
          </span>
        </div>
        <div
          className="h-1 rounded-full bg-hover overflow-hidden"
          role="progressbar"
          aria-label="任务进度"
          aria-valuenow={pct}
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
          <div role="group" aria-label="看板内容" className="inline-flex items-center rounded-lg p-0.5 bg-hover">
            {(
              [
                { id: 'tasks', label: '任务', enabled: true },
                { id: 'report', label: '验收与总结', enabled: hasReport },
                { id: 'results', label: '成果', enabled: hasResults },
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
                      ? '本次运行暂无可查看的成果'
                      : '验收或评审完成后可查看'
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
                  <span aria-label="待审阅" className="rounded-full size-1.5 bg-warn" />
                )}
              </button>
            ))}
          </div>
          {page === 'tasks' && (
            <div className="flex items-center gap-2">
              {canRetry && runId && onRetry && (
                <Button variant="primary" size="sm" onClick={() => onRetry(runId)}>
                  重跑未完成任务（{retryCount}）
                </Button>
              )}

              <div role="group" aria-label="任务分组" className="inline-flex items-center gap-0.5">
                {(
                  [
                    { id: 'waves', label: '按批次' },
                    { id: 'status', label: '按状态' },
                    { id: 'agent', label: '按 Agent' },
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
                <span>{w}</span>
              </div>
            ))}
          </div>
        ) : null}
        {page === 'report' && (
          <>
            <p className="text-xs text-ink-muted">
              {runId}{' '}
              {mode &&
                ' · ' +
                  (mode === 'snapshot' ? '快照并行隔离' : mode === 'worktree' ? 'worktree 并行隔离' : '原目录串行')}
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
                    {agentMeta(reviewer).shortName} 工作总结（做了什么 / 还没做什么）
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
              本次未记录文件改动，可在「验收与总结」中查看交付说明。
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
                        help={requestMap.get(rec.task.id)}
                        onClick={() => selectTask(rec.task.id)}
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
