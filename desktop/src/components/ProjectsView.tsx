import { PlanReviews } from './PlanReviews';
import { DeliveryReport } from './DeliveryReport';
import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  Plus,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { AGENT_META, formatDuration, formatRelativeTime } from '../shared/routing';
import type { HistoricalRun, HistoricalRunDetail, ProjectActivity, ProjectEntry } from '../shared/types';
import { ProjectActionsMenu } from './ProjectActionsMenu';
import { AgentBadge, TaskStatusPill, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';

const ACTIVITY_LABEL: Record<Exclude<ProjectActivity, 'idle'>, string> = {
  thinking: '思考中',
  meeting: '讨论中',
  running: '工作中',
  reviewing: '总结中',
};

interface ProjectsViewProps {
  projects: ProjectEntry[];
  currentProject: ProjectEntry | null;
  projectActivities: Record<string, ProjectActivity>;
  runs: HistoricalRun[];
  onRefresh: () => void;
  onRetry: (runId: string) => void;
  onRecover: (detail: HistoricalRunDetail) => void;
  onOpenProject: (dir: string) => Promise<void>;
  onPickFolder: () => Promise<void>;
  onOpenNewProject: () => void;
  onEditProject: (project: ProjectEntry) => void;
  onOpenProjectConfig: (project: ProjectEntry) => void;
  onRemoveProjectRequest: (project: ProjectEntry, mode: 'remove' | 'trash') => void;
  onLoadRunDetail: (runId: string) => Promise<HistoricalRunDetail | null>;
  onOpenPath: (target: string) => void;
  isElectron: boolean;
}

export function ProjectsView({
  projects,
  currentProject,
  projectActivities,
  runs,
  onRefresh,
  onRecover,
  onRetry,
  onOpenProject,
  onPickFolder,
  onOpenNewProject,
  onEditProject,
  onOpenProjectConfig,
  onRemoveProjectRequest,
  onLoadRunDetail,
  onOpenPath,
  isElectron,
}: ProjectsViewProps) {
  const [runFilter, setRunFilter] = useState<'all' | 'current'>('all');
  const [detail, setDetail] = useState<HistoricalRunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeLogKey, setActiveLogKey] = useState<string>('');

  const filteredRuns =
    runFilter === 'current' && currentProject
      ? runs.filter((r) => r.cwd === currentProject.path)
      : runs;

  useEffect(() => {
    if (detail) {
      const firstKey = Object.keys(detail.logs)[0] ?? '';
      setActiveLogKey(firstKey);
    }
  }, [detail]);

  const openRun = async (runId: string) => {
    setDetailLoading(true);
    try {
      const d = await onLoadRunDetail(runId);
      setDetail(d);
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="max-w-[1040px] mx-auto space-y-8">
        {/* Projects section */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">项目工作区</h2>
              <p className="text-[13px] text-ink-muted mt-0.5">
                导入已有项目默认保留目录原状，项目备注保存在本机。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onRefresh} title="刷新列表">
                <RefreshCw className="w-3.5 h-3.5" />
                刷新
              </Button>
              <Button variant="secondary" size="sm" onClick={onPickFolder}>
                <FolderOpen className="w-3.5 h-3.5" />
                打开文件夹
              </Button>
              <Button variant="primary" size="sm" onClick={onOpenNewProject}>
                <Plus className="w-3.5 h-3.5" />
                新建项目
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {projects.map((proj) => {
              const active = currentProject?.path === proj.path;
              const activity = projectActivities[proj.path] ?? 'idle';
              const isWorking = activity !== 'idle';
              return (
                <div
                  key={proj.path}
                  className={`surface-card rounded-2xl p-4 flex flex-col gap-3 transition-colors ${
                    active ? 'ring-1 ring-ink/25' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="text-[14px] font-semibold text-ink truncate">{proj.name}</h3>
                        {isWorking ? (
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                            style={{ color: 'var(--agent-gemini)', backgroundColor: 'var(--agent-gemini-soft)' }}
                          >
                            <span className="w-1.5 h-1.5 rounded-full animate-pulse-dot" style={{ backgroundColor: 'var(--agent-gemini)' }} />
                            {ACTIVITY_LABEL[activity]}
                          </span>
                        ) : active ? (
                          <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium text-ok bg-ok-soft shrink-0">
                            <Check className="w-2.5 h-2.5" />
                            当前
                          </span>
                        ) : null}
                      </div>
                      <p className="m-0 text-[11px] font-mono text-ink-muted truncate mt-1" title={proj.path}>
                        {proj.path}
                      </p>
                    </div>
                    <ProjectActionsMenu
                      project={proj}
                      isElectron={isElectron}
                      alwaysVisible
                      onEdit={onEditProject}
                      onOpenConfig={onOpenProjectConfig}
                      onOpenFinder={(p) => onOpenPath(p.path)}
                      onRemoveRequest={onRemoveProjectRequest}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {proj.isGit ? (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-hover text-ink-secondary"
                      >
                        <GitBranch className="w-3 h-3" />
                        {proj.isClean === false ? '有改动' : 'Git 就绪'}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-warn-soft text-warn">非 Git</span>
                    )}
                    {proj.hasProjectMd ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-hover text-ink-muted font-mono text-[10px]">
                        <FileText className="w-3 h-3" />
                        PROJECT.md
                      </span>
                    ) : null}
                    {proj.hasLocalConfig ? (
                      <span className="px-2 py-0.5 rounded-md bg-hover text-ink-muted font-mono text-[10px]">
                        .agent-hub.json
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-auto pt-2 border-t border-line flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                    <span className="tabular-nums">
                      {proj.runCount} 次运行 · {formatRelativeTime(proj.lastOpenedAt ?? proj.lastRunAt)}
                    </span>
                    <div className="flex items-center gap-1">
                      {isElectron ? (
                        <button
                          onClick={() => onOpenPath(proj.path)}
                          className="p-1.5 rounded-md text-ink-muted hover:text-ink hover:bg-hover cursor-pointer"
                          title="在 Finder 中打开"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      ) : null}
                      <Button
                        variant={active ? 'ghost' : 'secondary'}
                        size="sm"
                        onClick={() => void onOpenProject(proj.path)}
                      >
                        {active ? '重新载入' : '打开'}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Historical runs */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-ink-muted" />
              <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">历史运行记录</h2>
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">{filteredRuns.length}</span>
            </div>
            <div className="inline-flex items-center rounded-lg bg-hover p-0.5 border border-line">
              <button
                onClick={() => setRunFilter('all')}
                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                  runFilter === 'all' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                全部项目
              </button>
              <button
                onClick={() => setRunFilter('current')}
                disabled={!currentProject}
                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors disabled:opacity-40 ${
                  runFilter === 'current' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                当前项目
              </button>
            </div>
          </div>

          <div className="surface-card rounded-2xl overflow-hidden divide-y divide-line">
            {filteredRuns.length === 0 ? (
              <div className="px-5 py-10 text-center text-[13px] text-ink-muted">
                暂无运行记录。每次执行计划后的计划、日志和审查总结都会保存在 <code className="font-mono">~/.agent-hub/runs/</code>。
              </div>
            ) : (
              filteredRuns.map((run) => (
                <button
                  key={run.runId}
                  onClick={() => void openRun(run.runId)}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-hover transition-colors cursor-pointer"
                >
                  {run.outcome === 'pending' ||
                  run.outcome === 'reverted' ||
                  run.outcome === 'discarded' ||
                  (run.verification === 'unverified' && run.ok) ? (
                    <Clock className="w-4 h-4 text-warn shrink-0" />
                  ) : run.ok === true ? (
                    <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                  ) : run.ok === false ? (
                    <XCircle className="w-4 h-4 text-err shrink-0" />
                  ) : (
                    <Clock className="w-4 h-4 text-ink-muted shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="text-[13.5px] font-medium text-ink truncate">
                        {run.summary || run.goal || run.runId}
                      </span>
                      <span className="text-[11px] text-ink-muted bg-hover px-1.5 py-0.5 rounded shrink-0">
                        {run.projectName}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-ink-muted font-mono">
                      <span>{run.runId}</span>
                      <span>·</span>
                      <span>{run.mode === 'snapshot' ? '快照并行' : run.mode === 'worktree' ? 'worktree 并行' : '原目录串行'}</span>
                      <span>·</span>
                      <span className="tabular-nums">
                        {run.doneTasks}/{run.totalTasks} 项完成
                        {run.outcome === 'pending'
                          ? ' · 待审阅'
                          : run.outcome === 'reverted'
                            ? ' · 已回滚'
                            : run.outcome === 'discarded'
                              ? ' · 已丢弃'
                              : run.outcome === 'interrupted'
                                ? ' · 运行中断'
                                : run.outcome === 'cancelled'
                                  ? ' · 已取消'
                                  : run.outcome === 'partial'
                                    ? ' · 部分完成'
                                    : run.verification === 'failed'
                                      ? ' · 验收失败'
                                      : run.outcome === 'failed'
                                        ? ' · 执行失败'
                                        : run.verification === 'unverified'
                                          ? ' · 未完整验证'
                                          : ''}
                      </span>
                      {run.hasReview ? <span className="text-ok font-sans">含审查总结</span> : null}
                    </div>
                  </div>
                  <span className="text-[11.5px] text-ink-muted shrink-0">
                    {formatRelativeTime(run.startedAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Historical run detail slide-over */}
      {detail || detailLoading ? (
        <div className="app-no-drag fixed inset-0 z-50 flex justify-end">
          <div className="app-no-drag flex-1 bg-black/15 backdrop-blur-[1px]" onClick={() => setDetail(null)} />
          <aside className="app-no-drag w-[620px] max-w-[92vw] h-full bg-surface border-l border-line flex flex-col animate-slide-in elevated-panel">
            {detailLoading && !detail ? (
              <div className="h-full flex items-center justify-center text-ink-muted gap-2 text-[13px]">
                <Loader2 className="w-4 h-4 animate-spin" />
                读取运行记录中…
              </div>
            ) : detail ? (
              <>
                <div className="app-no-drag px-5 py-4 border-b border-line flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-mono text-[11px] text-ink-muted">{detail.meta.runId}</span>
                      <span className="text-[11px] bg-hover px-1.5 py-0.5 rounded text-ink-secondary">
                        {detail.meta.projectName}
                      </span>
                    </div>
                    <h3 className="text-[15px] font-semibold text-ink leading-snug">
                      {detail.plan.summary || detail.plan.goal}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDetail(null)}
                    aria-label="关闭运行详情"
                    className="app-no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-hover cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                  {detail.result?.delivery && (
                    <DeliveryReport
                      key={detail.meta.runId}
                      delivery={detail.result.delivery}
                      runId={detail.meta.runId}
                      onChanged={() => {
                        onRefresh();
                        void openRun(detail.meta.runId);
                      }}
                    />
                  )}
                  <PlanReviews reviews={detail.result?.planReviews} />
                  {detail.result?.retryOf && (
                    <p className="text-[12px] text-ink-muted">本次重跑来自 {detail.result.retryOf}</p>
                  )}
                  {detail.retryTasks?.length && isElectron ? (
                    <section className="space-y-2 text-[12px] text-ink-secondary rounded-xl border border-line bg-canvas p-3">
                      <p>重跑失败和被跳过的任务（{detail.retryTasks.join('、')}）。已交付任务会保留，失败现场仍可单独查看。</p>
                      {currentProject?.path === detail.meta.cwd ? (
                        <Button variant="primary" size="sm"
                          disabled={(projectActivities[detail.meta.cwd] ?? 'idle') !== 'idle'}
                          onClick={() => { setDetail(null); onRetry(detail.meta.runId); }}>
                          重跑未完成任务（{detail.retryTasks.length}）
                        </Button>
                      ) : <p>请先打开对应项目，再从历史记录重跑。</p>}
                    </section>
                  ) : null}
                  {detail.recoveryPath && <section className="space-y-2 text-xs text-ink-secondary">
                    <p>{detail.meta.mode === 'worktree'
                      ? '中断时的现场已保留。打开原项目后可恢复已记录的提交，并在新副本里重新执行未完成的任务。'
                      : detail.meta.mode === 'snapshot' ? '快照执行中断，请检查保留的副本与原项目状态。' : '本次任务直接在原目录运行。请先检查已有改动，再决定是否重新执行。'}</p>
                    <div className="flex gap-2">
                      <Button variant="secondary" size="sm" onClick={() => onOpenPath(detail.recoveryPath!)}>查看现场</Button>
                      {detail.meta.mode === 'worktree' && currentProject?.path === detail.meta.cwd &&
                        <Button variant="primary" size="sm" disabled={(projectActivities[detail.meta.cwd] ?? 'idle') !== 'idle'} onClick={() => onRecover(detail)}>从检查点恢复</Button>}
                    </div>
                  </section>}
                  {detail.review ? (
                    <div className="rounded-xl border border-line bg-canvas p-4">
                      <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-2">
                        {AGENT_META[detail.meta.reviewer ?? 'claude'].shortName} 工作总结
                      </div>
                      <p className="m-0 text-[13px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                        {detail.review}
                      </p>
                    </div>
                  ) : null}

                  <div className="space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted">
                      任务结果
                    </div>
                    {(detail.result?.results ?? []).map((r) => (
                      <div key={r.task.id} className="rounded-xl border border-line bg-canvas/70 p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[11px] font-semibold text-ink-muted">{r.task.id}</span>
                            <AgentBadge agent={r.agent} />
                            <TaskTypeBadge type={r.task.type} />
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                              {formatDuration(r.durationMs)}
                            </span>
                            <TaskStatusPill status={r.status} />
                          </div>
                        </div>
                        <div className="text-[13px] font-medium text-ink">{r.task.title}</div>
                        {r.assignReason && <div className="mt-1 text-[11px] text-ink-muted">{r.assignReason === 'lead' ? '按 Lead 建议' : r.assignReason === 'routing' ? '按任务类型分配' : r.assignReason}</div>}
                        {r.retries?.map(a => (
                          <div key={a.number} className="text-[11.5px] text-ink-secondary">
                            {AGENT_META[a.agent].shortName} · {a.reason} · {a.started ? `第 ${a.number} 次自动重试` : '等待结束前已停止'}
                          </div>
                        ))}
                        {r.error ? <div className="text-[12px] text-err">{r.error}</div> : null}
                        {r.keptWorktree && <button className="cursor-pointer text-ink-muted break-all" onClick={() => onOpenPath(r.keptWorktree!)}>打开保留目录 · {r.keptWorktree}</button>}
                        {r.filesChanged.length > 0 ? (
                          <div className="font-mono text-[11px] text-ink-muted">
                            改动：{r.filesChanged.join(', ')}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {Object.keys(detail.logs).length > 0 ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted">
                          原始日志
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {Object.keys(detail.logs).map((key) => (
                            <button
                              key={key}
                              onClick={() => setActiveLogKey(key)}
                              className={`px-2 py-0.5 rounded font-mono text-[11px] cursor-pointer transition-colors ${
                                activeLogKey === key
                                  ? 'bg-accent text-accent-ink'
                                  : 'bg-hover text-ink-secondary hover:text-ink'
                              }`}
                            >
                              {key}
                            </button>
                          ))}
                        </div>
                      </div>
                      <pre className="terminal-surface rounded-xl p-3.5 font-mono text-[11.5px] leading-relaxed overflow-auto max-h-[280px] whitespace-pre-wrap break-words m-0">
                        {detail.logs[activeLogKey] ?? ''}
                      </pre>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
          </aside>
        </div>
      ) : null}
    </div>
  );
}
