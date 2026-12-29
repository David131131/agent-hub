import { tr } from '../i18n/index.js';
import { useProjectAttention, projectAttention, attentionText } from './projectAttention';
import type { HubClient } from '../shared/client';
import type { GlobalSearch } from '../shared/workspaceSearch';
import { shortSummary } from './assistance/displayState';
import type { WorkspaceState } from '../shared/types';
import { PlanReviews } from './PlanReviews';
import { DeliveryReport } from './DeliveryReport';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderOpen,
  History,
  Loader2,
  Pin,
  Plus,
  RefreshCw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { agentMeta, formatDuration, formatRelativeTime } from '../shared/routing';
import type { HistoryRow } from '../shared/history';
import { filterProjects } from '../shared/projectSearch';
import type { HistoricalRunDetail, ProjectActivity, ProjectEntry } from '../shared/types';
import type { ProjectPins } from './useProjectPins';
import { ProjectActionsMenu } from './ProjectActionsMenu';
import { AgentBadge, TaskStatusPill, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';

const ACTIVITY_LABEL: Record<Exclude<ProjectActivity, 'idle'>, string> = {
  get thinking() { return tr("思考中"); },
  get meeting() { return tr("讨论中"); },
  get running() { return tr("工作中"); },
  get reviewing() { return tr("总结中"); },
};

const HISTORY_PAGE_SIZE = 40;

// Retain the list within this window only. Never write queries or paths to storage.
export interface ProjectListPosition { query:string; pending:boolean; top:number; key?:string; offset?:number }

function historyStatus(run: HistoryRow) {
  if (run.hasSuccessor) return tr(" · 已有后续版本") + (run.verification === 'failed' ? tr(" · 验收失败") : '');
  switch (run.outcome) {
    case 'reverted': return tr(" · 已回滚");
    case 'discarded': return tr(" · 已丢弃");
    case 'interrupted': return tr(" · 运行中断");
    case 'cancelled': return tr(" · 已取消");
    case 'partial': return tr(" · 部分完成");
  }
  if (run.verification === 'failed') return tr(" · 验收失败");
  if (run.outcome === 'pending') return tr(" · 待审阅");
  if (run.outcome === 'failed') return tr(" · 执行失败");
  return run.verification === 'unverified' ? tr(" · 未完整验证") : '';
}

interface ProjectsViewProps {
  position?: { current:ProjectListPosition };
  client?: HubClient;
  globalSearch?: Pick<GlobalSearch,'open'>;
  projects: ProjectEntry[];
  pins?: ProjectPins;
  currentProject: ProjectEntry | null;
  projectActivities: Record<string, ProjectActivity>;
  sessions: Record<string,WorkspaceState>;
  runs: HistoryRow[];
  opening?: string;
  onRefresh: () => Promise<void>;
  onRetry: (runId: string) => void;
  onRecover: (detail: HistoricalRunDetail) => void;
  onOpenProject: (dir: string) => Promise<void>;
  onPickFolder: () => Promise<void>;
  onOpenNewProject: () => void;
  onEditProject: (project: ProjectEntry) => void;
  onOpenProjectConfig: (project: ProjectEntry) => void;
  onRemoveProjectRequest: (project: ProjectEntry, mode: 'remove' | 'trash') => void;
  readRunLog?: (runId: string, name:string) => Promise<string>;
  onLoadRunDetail: (runId: string) => Promise<HistoricalRunDetail | null>;
  onOpenPath: (target: string) => void;
  isElectron: boolean;
}

export function ProjectsView({
  client,globalSearch,position,
  projects,
  pins,
  currentProject,
  projectActivities,
  sessions,
  runs,
  opening,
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
  readRunLog,
  onOpenPath,
  isElectron,
}: ProjectsViewProps) {
  const [projectQuery, setProjectQuery] = useState(position?.current.query ?? '');
  const scroll = useRef<HTMLDivElement>(null);
  const restoring = useRef(!!position);
  const projectSearchRef = useRef<HTMLInputElement>(null);
  const attention = useProjectAttention(client,globalSearch,projects,!!globalSearch,!!position?.current.pending);
  const isFiltered = !!globalSearch && attention.enabled;
  const action = (p:ProjectEntry) => isFiltered ? projectAttention(p,sessions[p.path],attention.index) : undefined;
  const filteredProjects = filterProjects(projects, projectQuery).filter(p => !isFiltered || action(p));

  useLayoutEffect(() => {
    if (!position || !scroll.current) return;
    const node = scroll.current;
    if (!projects.length || (isFiltered && !attention.ready)) return;
    if (!restoring.current) return;
    restoring.current = false;
    const saved = position.current;
    if (saved.query !== projectQuery || saved.pending !== isFiltered) return;
    const anchor = saved.key && Array.from(node.querySelectorAll<HTMLElement>('[data-project-key]'))
      .find(el => el.dataset.projectKey === saved.key);
    node.scrollTop = anchor && saved.offset !== undefined
      ? anchor.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop - saved.offset
      : saved.top;
  },[position,projectQuery,isFiltered,attention.ready,projects.length]);
  useLayoutEffect(() => {
    if (!position || !scroll.current) return;
    const node = scroll.current;
    position.current.query=projectQuery;
    position.current.pending=isFiltered;
    return () => {
      if (restoring.current) return;
      const edge=node.getBoundingClientRect().top;
      const anchor=node.scrollTop && Array.from(node.querySelectorAll<HTMLElement>('[data-project-key]'))
        .find(el => el.getBoundingClientRect().bottom>edge);
      position.current={query:projectQuery,pending:isFiltered,top:node.scrollTop,
        ...(anchor ? {key:anchor.dataset.projectKey,offset:anchor.getBoundingClientRect().top-edge} : {})};
    };
  },[position,projectQuery,isFiltered]);

  const [runFilter, setRunFilter] = useState<'all' | 'current'>('all');
  const [page, setPage] = useState(0);
  const historySection = useRef<HTMLElement>(null);
  const [refresh, setRefresh] = useState<'idle' | 'loading' | 'success' | 'failed'>('idle');
  const refreshing = useRef(false);
  const detailRequest = useRef(0);
  const [detailError, setDetailError] = useState('');
  const [detail, setDetail] = useState<HistoricalRunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeLogKey, setActiveLogKey] = useState<string>('');

  const [log, setLog] = useState<{runId:string; name:string; text:string}>();
  useEffect(() => {
    const runId = detail?.meta.runId;
    if (!detail || !runId || !readRunLog || !activeLogKey || !Object.hasOwn(detail.logs, activeLogKey)) {
      setLog(undefined);
      return;
    }
    let current = true;
    void readRunLog(runId, activeLogKey).catch(() => tr("日志已移除或暂时无法读取。")).then(text => {
      if (current) setLog({runId, name:activeLogKey, text});
    });
    return () => { current = false; };
  }, [detail,activeLogKey,readRunLog]);

  const currentPath = currentProject?.path;
  const filteredRuns = useMemo(() =>
    runFilter === 'current' && currentPath
      ? runs.filter((r) => !r.previousProject && r.cwd === currentPath)
      : runs, [runs, runFilter, currentPath]);
  const lastPage = Math.max(0, Math.ceil(filteredRuns.length / HISTORY_PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * HISTORY_PAGE_SIZE;
  const visibleRuns = filteredRuns.slice(start, start + HISTORY_PAGE_SIZE);
  useEffect(() => { setPage(p => Math.min(p, lastPage)); }, [lastPage]);
  useEffect(() => { setPage(0); }, [currentPath]);

  const changePage = (next: number) => {
    setPage(next);
    historySection.current?.scrollIntoView({ block: 'start' });
  };

  useEffect(() => {
    if (refresh !== 'success') return;
    const timer = setTimeout(() => setRefresh('idle'), 2200);
    return () => clearTimeout(timer);
  }, [refresh]);

  const refreshList = async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    setRefresh('loading');
    try {
      await onRefresh();
      attention.refresh.current();
      setRefresh('success');
    } catch {
      setRefresh('failed');
    } finally {
      refreshing.current = false;
    }
  };

  useEffect(() => {
    if (detail) {
      const firstKey = Object.keys(detail.logs)[0] ?? '';
      setActiveLogKey(firstKey);
    }
  }, [detail]);

  const closeDetail = () => {
    ++detailRequest.current;
    setDetailLoading(false);
    setDetail(null);
    setDetailError('');
  };
  const openRun = async (runId: string) => {
    const request = ++detailRequest.current;
    setDetailError('');
    setDetailLoading(true);
    try {
      const d = await onLoadRunDetail(runId);
      if (request !== detailRequest.current) return;
      if (!d) setDetailError(tr("找不到这条运行记录，请刷新列表。"));
      setDetail(d);
    } catch {
      if (request !== detailRequest.current) return;
      setDetail(null);
      setDetailError(tr("无法读取这条运行记录，请稍后重试。"));
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  };

  return (
    <div ref={scroll} data-project-list="" className="h-full overflow-y-auto px-6 py-6">
      <div className="max-w-[1040px] mx-auto space-y-8">
        {/* Projects section */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{tr("项目工作区")}</h2>
              <p className="text-[13px] text-ink-muted mt-0.5">
                {tr("导入已有项目默认保留目录原状，项目备注保存在本机。")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={refreshList} title={tr("刷新列表")}
                disabled={refresh === 'loading'} aria-busy={refresh === 'loading'}>
                <RefreshCw className={`w-3.5 h-3.5 ${refresh === 'loading' ? 'animate-spin' : ''}`} />
                <span role="status">{refresh === 'loading' ? tr("刷新中") : refresh === 'success' ? tr("已刷新") : tr("刷新")}</span>
              </Button>
              <Button variant="secondary" size="sm" onClick={onPickFolder}>
                <FolderOpen className="w-3.5 h-3.5" />
                {tr("打开文件夹")}
              </Button>
              <Button variant="primary" size="sm" onClick={onOpenNewProject}>
                <Plus className="w-3.5 h-3.5" />
                {tr("新建项目")}
              </Button>
            </div>
          </div>

          {refresh === 'failed' && <p role="alert" className="text-sm text-warn">{tr("刷新失败，保留上次的列表。请重试。")}</p>}
          {opening && <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
            <Loader2 size={14} className="animate-spin" />
            {tr("正在打开 ")}{opening.split(/[\\/]/).filter(Boolean).at(-1)}…
          </p>}
          <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-[165px] flex-1 max-w-sm h-9 pl-3 pr-1 rounded-lg bg-surface border border-line focus-within:border-line-strong">
            <Search aria-hidden="true" className="w-4 h-4 shrink-0 text-ink-muted" />
            <input
              ref={projectSearchRef}
              type="search"
              aria-label={tr("搜索项目名称或完整路径")}
              placeholder={tr("按项目名称或完整路径搜索")}
              value={projectQuery}
              onChange={(e) => setProjectQuery(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-ink-muted outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {projectQuery && (
              <button
                type="button"
                aria-label={tr("清空项目搜索")}
                title={tr("清空项目搜索")}
                onClick={() => {
                  setProjectQuery('');
                  projectSearchRef.current?.focus();
                }}
                className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-ink-muted hover:text-ink hover:bg-hover cursor-pointer"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            )}
          </div>

          {globalSearch && <button type="button" aria-pressed={isFiltered}
            onClick={()=>attention.toggle(!isFiltered)} data-project-attention=""
            className={`text-[12px] h-8 px-3 rounded-full border cursor-pointer ${isFiltered ?
              'border-ink-secondary bg-hover text-ink' : 'border-line text-ink-secondary hover:text-ink'}`}>
            {tr('只看等我处理')}{isFiltered && !attention.loading ? ' · '+filteredProjects.length : ''}
          </button>}
          {isFiltered && attention.loading && <Loader2 role="status" aria-label={tr('正在核对项目')} className="animate-spin text-ink-muted" size={14}/>}
          </div>
          {isFiltered && attention.warning && <p role="alert" className="text-xs text-warn">{attention.warning}</p>}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {filteredProjects.length === 0 && !(isFiltered && (attention.loading || attention.warning)) && (
              <p role="status" className="col-span-full surface-card rounded-2xl px-5 py-10 text-center text-[13px] text-ink-muted">
                {projects.length === 0
                  ? tr("暂无项目。打开文件夹或新建项目即可开始。")
                  : isFiltered && !projectQuery ? tr('暂时没有需要你处理的项目。') : tr("没有匹配的项目。请尝试其他关键词或清空搜索。")}
              </p>
            )}
            {filteredProjects.map((proj) => {
              const active = currentProject?.path === proj.path;
              const git = active && currentProject.projectKey===proj.projectKey ? currentProject : proj;
              const activity = projectActivities[proj.path] ?? 'idle';
              const isWorking = activity !== 'idle';
              const pending = action(proj);
              const requests = pending ? attentionText(pending) : shortSummary(sessions[proj.path]?.requests ?? []);
              const status = requests || (isWorking ? ACTIVITY_LABEL[activity] : active ? tr("当前项目") : tr("空闲"));
              const folder = proj.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || proj.path;
              const details = [
                proj.path,
                status,
                git.gitState==='checking' ? tr("正在检查 Git") : git.gitState==='unavailable' ? tr("Git 状态暂不可用") :
                  git.gitState ? tr("打开项目后检查 Git") : git.isGit ? (git.isClean === false ? tr("Git 有改动") : tr("Git 就绪")) : tr("非 Git"),
                proj.hasProjectMd && 'PROJECT.md',
                proj.hasLocalConfig && '.agent-hub.json',
                tr("{0} 次运行", proj.runCount),
              ].filter(Boolean).join(' · ');
              return (
                <div
                  key={proj.path} data-project-key={proj.projectKey}
                  className={`relative surface-card rounded-2xl ${active ? 'ring-1 ring-ink/25' : ''}`}
                >
                  <button
                    type="button"
                    onClick={() => pending ? void attention.open(pending) : void onOpenProject(proj.path)}
                    disabled={opening === proj.path || !!(pending && attention.opening)}
                    title={details}
                    aria-current={active || undefined}
                    aria-label={`${active ? tr("重新载入") : tr("打开")}「${proj.name}」 · ${status} · ${folder}`}
                    className="w-full rounded-2xl p-4 text-left cursor-pointer hover:bg-hover transition-colors"
                  >
                    <span className="flex items-center gap-2 pr-6">
                      <span
                        aria-hidden="true"
                        className={`size-2 shrink-0 rounded-full ${requests ? 'bg-warn' : isWorking ? 'bg-activity animate-pulse-dot' : active ? 'bg-ok' : 'bg-ink-muted/40'}`}
                      />
                      {pins?.has(proj) && <Pin aria-label={tr("已置顶")} size={13} className="shrink-0 text-ink-secondary" fill="currentColor"/>}
                      <span className="truncate text-[14px] font-semibold text-ink">{proj.name}</span>
                      {requests && <span className="text-warn text-[11px] shrink-0">{requests}</span>}
                    </span>
                    <span dir="ltr" className="block mt-1.5 text-[12px] text-ink-muted truncate">{folder}</span>
                    <span className="block truncate mt-4 text-[11.5px] text-ink-muted tabular-nums">
                      {pending ? [pending.member,pending.title].filter(Boolean).join(' · ') : proj.lastRunAt ? tr("最近运行 · {0}", formatRelativeTime(proj.lastRunAt)) : tr("暂无运行记录")}
                    </span>
                  </button>
                  <div className="absolute top-3 right-3">
                    <ProjectActionsMenu
                      project={proj}
                      pins={pins}
                      isElectron={isElectron}
                      alwaysVisible
                      onEdit={onEditProject}
                      onOpenConfig={onOpenProjectConfig}
                      onOpenFinder={(p) => onOpenPath(p.path)}
                      onRemoveRequest={onRemoveProjectRequest}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Historical runs */}
        <section ref={historySection} className="space-y-4">
          <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-canvas py-2">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-ink-muted" />
              <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">{tr("历史运行记录")}</h2>
              <span role="status" className="font-mono text-[11px] text-ink-muted tabular-nums">
                {lastPage > 0 && `${start+1}–${start+visibleRuns.length} / `}{filteredRuns.length}
              </span>
              {lastPage > 0 && <>
                <Button variant="ghost" size="sm" aria-label={tr("上一页运行记录")} disabled={!currentPage}
                  onClick={() => changePage(currentPage - 1)}><ChevronLeft size={16} /></Button>
                <Button variant="ghost" size="sm" aria-label={tr("下一页运行记录")} disabled={currentPage === lastPage}
                  onClick={() => changePage(currentPage + 1)}><ChevronRight size={16} /></Button>
              </>}
            </div>
            <div className="inline-flex items-center rounded-lg bg-hover p-0.5 border border-line">
              <button
                aria-pressed={runFilter === 'all'}
                onClick={() => { setRunFilter('all'); changePage(0); }}
                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                  runFilter === 'all' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {tr("全部项目")}
              </button>
              <button
                aria-pressed={runFilter === 'current'}
                onClick={() => { setRunFilter('current'); changePage(0); }}
                disabled={!currentProject}
                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors disabled:opacity-40 ${
                  runFilter === 'current' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {tr("当前项目")}
              </button>
            </div>
          </div>

          {detailError && <p role="alert" className="text-sm text-warn">{detailError}</p>}
          <div aria-label={tr("运行记录列表")} role="group" className="surface-card rounded-2xl overflow-hidden divide-y divide-line">
            {filteredRuns.length === 0 ? (
              <div className="px-5 py-10 text-center text-[13px] text-ink-muted">
                {tr("暂无运行记录。每次执行计划后的计划、日志和审查总结都会保存在 ")}<code className="font-mono">~/.agent-hub/runs/</code>。
              </div>
            ) : (
              visibleRuns.map((run) => run.unreadable || run.previousProject ? (
                <button
                  key={run.runId}
                  title={run.logDir}
                  onClick={() => onOpenPath(run.logDir)}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-hover transition-colors cursor-pointer"
                >
                  <XCircle className="w-4 h-4 text-warn shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium text-ink truncate">
                      {run.summary || run.goal || run.projectName}
                      {run.previousProject && tr(" · 原目录的历史记录")}
                      {run.unreadable && tr(" · {0} 无法读取", run.unreadable)}
                    </div>
                    <div className="text-[11px] text-ink-muted font-mono truncate">{run.runId}</div>
                  </div>
                  <span className="text-xs text-ink-secondary shrink-0">{tr("打开记录目录")}</span>
                </button>
              ) : (
                <button
                  key={run.runId}
                  onClick={() => void openRun(run.runId)}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-hover transition-colors cursor-pointer"
                >
                  {run.hasSuccessor ? (
                    <History className="w-4 h-4 text-ink-muted shrink-0" />
                  ) : run.verification === 'failed' && run.outcome === 'pending' ? (
                    <XCircle className="w-4 h-4 text-err shrink-0" />
                  ) : run.outcome === 'pending' ||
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
                        {run.singleWork && run.goal ? run.goal : run.summary || run.goal || run.runId}
                      </span>
                      <span className="text-[11px] text-ink-muted bg-hover px-1.5 py-0.5 rounded shrink-0">
                        {run.projectName}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-ink-muted font-mono">
                      <span>{run.runId}</span>
                      <span>·</span>
                      <span>{run.singleWork ? agentMeta(run.singleWork.member).shortName + ' · ' + run.singleWork.head.slice(0, 8) :
                        run.mode === 'snapshot' ? tr("快照并行") : run.mode === 'worktree' ? tr("worktree 并行") : tr("原目录串行")}</span>
                      <span>·</span>
                      <span className="tabular-nums">
                        {run.doneTasks}/{run.totalTasks}{tr(" 项完成")}
                        {historyStatus(run)}
                      </span>
                      {run.hasReview ? <span className="text-ok font-sans">{tr("含审查总结")}</span> : null}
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
          <div className="app-no-drag flex-1 bg-black/15 backdrop-blur-[1px]" onClick={closeDetail} />
          <aside className="app-no-drag w-[620px] max-w-[92vw] h-full bg-surface border-l border-line flex flex-col animate-slide-in elevated-panel">
            {detailLoading && !detail ? (
              <div className="h-full flex items-center justify-center text-ink-muted gap-2 text-[13px]">
                <Loader2 className="w-4 h-4 animate-spin" />
                {tr("读取运行记录中…")}
                <Button size="sm" onClick={closeDetail}>{tr("取消读取")}</Button>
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
                      {detail.meta.singleWork
                        ? agentMeta(detail.meta.singleWork.member).shortName + ' · ' + (detail.plan.goal || detail.meta.runId)
                        : detail.plan.summary || detail.plan.goal}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={closeDetail}
                    aria-label={tr("关闭运行详情")}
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
                      unconfirmedWork={detail.unconfirmedWork}
                      runId={detail.meta.runId}
                      onChanged={() => {
                        void refreshList();
                        void openRun(detail.meta.runId);
                      }}
                    />
                  )}
                  <PlanReviews reviews={detail.result?.planReviews} />
                  {detail.result?.retryOf && (
                    <p className="text-[12px] text-ink-muted">{tr("本次重跑来自 ")}{detail.result.retryOf}</p>
                  )}
                  {detail.retryTasks?.length && isElectron ? (
                    <section className="space-y-2 text-[12px] text-ink-secondary rounded-xl border border-line bg-canvas p-3">
                      <p>{tr("重跑失败和被跳过的任务（")}{detail.retryTasks.join('、')}{tr("）。已交付任务会保留，失败现场仍可单独查看。")}</p>
                      {currentProject?.path === detail.meta.cwd ? (
                        <Button variant="primary" size="sm"
                          disabled={(projectActivities[detail.meta.cwd] ?? 'idle') !== 'idle'}
                          onClick={() => { closeDetail(); onRetry(detail.meta.runId); }}>
                          {tr("重跑未完成任务（")}{detail.retryTasks.length}）
                        </Button>
                      ) : <p>{tr("请先打开对应项目，再从历史记录重跑。")}</p>}
                    </section>
                  ) : null}
                  {detail.recoveryPath && <section className="space-y-2 text-xs text-ink-secondary">
                    <p>{sessions[detail.meta.cwd]?.requests?.some(c=>c.runId===detail.meta.runId && c.phase==='interrupted')
                      ? tr("此任务在等待协助时中断。请回到对话查看恢复范围并确认。")
                      : detail.meta.mode === 'worktree'
                      ? tr("中断时的现场已保留。打开原项目后可恢复已记录的提交，并在新副本里重新执行未完成的任务。")
                      : detail.meta.mode === 'snapshot' ? tr("快照执行中断，请检查保留的副本与原项目状态。") : tr("本次任务直接在原目录运行。请先检查已有改动，再决定是否重新执行。")}</p>
                    <div className="flex gap-2">
                      <Button variant="secondary" size="sm" onClick={() => onOpenPath(detail.recoveryPath!)}>{tr("查看现场")}</Button>
                      {currentProject?.path === detail.meta.cwd && sessions[detail.meta.cwd]?.requests?.some(c=>c.runId===detail.meta.runId && c.phase==='interrupted') ?
                        <Button variant="primary" size="sm" onClick={()=>onRecover(detail)}>{tr("查看恢复请求")}</Button> :
                        detail.meta.mode === 'worktree' && currentProject?.path === detail.meta.cwd &&
                        <Button variant="primary" size="sm" disabled={(projectActivities[detail.meta.cwd] ?? 'idle') !== 'idle'} onClick={() => onRecover(detail)}>{tr("从检查点恢复")}</Button>}
                    </div>
                  </section>}
                  {detail.review ? (
                    <div className="rounded-xl border border-line bg-canvas p-4">
                      <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-2">
                        {detail.meta.reviewer ? agentMeta(detail.meta.reviewer).shortName + ' ' : ''}{tr("工作总结")}
                      </div>
                      <p className="m-0 text-[13px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                        {detail.review}
                      </p>
                    </div>
                  ) : null}

                  <div className="space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted">
                      {tr("任务结果")}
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
                        {r.assignReason && <div className="mt-1 text-[11px] text-ink-muted">{r.assignReason === 'lead' ? tr("按 Lead 建议") : r.assignReason === 'routing' ? tr("按任务类型分配") : r.assignReason}</div>}
                        {r.retries?.map(a => (
                          <div key={a.number} className="text-[11.5px] text-ink-secondary">
                            {agentMeta(a.agent).shortName} · {a.reason} · {a.started ? tr("第 {0} 次自动重试", a.number) : tr("等待结束前已停止")}
                          </div>
                        ))}
                        {r.error ? <div className="text-[12px] text-err">{r.error}</div> : null}
                        {r.keptWorktree && <button className="cursor-pointer text-ink-muted break-all" onClick={() => onOpenPath(r.keptWorktree!)}>{tr("打开保留目录 · ")}{r.keptWorktree}</button>}
                        {r.filesChanged.length > 0 ? (
                          <div className="font-mono text-[11px] text-ink-muted">
                            {tr("改动：")}{r.filesChanged.join(', ')}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {Object.keys(detail.logs).length > 0 ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted">
                          {tr("原始日志 · 最近 10 万字")}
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
                        {!readRunLog ? detail.logs[activeLogKey] ?? '' :
                          log?.runId === detail.meta.runId && log.name === activeLogKey ? log.text : tr("正在读取…")}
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
