import { tr } from '../i18n/index.js';
import { SearchWithoutProject } from './workbench/SearchScope';
import { SessionLabel } from './workbench/SessionLabel';
import { useWorkbench } from './workbench';
import { Settings, ChevronRight, ChevronDown } from 'lucide-react';
import { shortcut } from '../shared/platform';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { projectLocationHints } from '../shared/projectSearch';
import { providerId } from '../shared/types';
import { preferred, requestSummary, requestStatus, shortSummary, statusColor, toneClass } from './assistance/displayState';
import { agentMeta } from '../shared/routing';
import {
  ChevronUp,
  Search,
  X,
  Folder,
  FolderKanban,
  History,
  KanbanSquare,
  PackageOpen,
  Pin,
  MessageSquare,
  Moon,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from 'lucide-react';
import { PermissionPicker } from './PermissionPicker';
import { DraftPreference, LanguagePicker } from './DesktopPreferences';
import { AppUpdate } from './AppUpdate';
import { MASCOT_MODE_LABELS, type MascotMode } from './pixel/registry';
import { formatUsd } from '../shared/routing';
import type { AgentQuota, NavTab, ProjectActivity, ProjectEntry, WorkspaceState } from '../shared/types';
import type { ProjectPins } from './useProjectPins';
import { ProjectActionsMenu } from './ProjectActionsMenu';
import { AgentDot, HubLogo } from './ui/Icons';

const ACTIVITY_LABEL: Record<Exclude<ProjectActivity, 'idle'>, string> = {
  get thinking() { return tr("思考中"); },
  get meeting() { return tr("讨论中"); },
  get running() { return tr("工作中"); },
  get reviewing() { return tr("总结中"); },
};

import { workingCount, quotaPercent, lowestQuota } from '../shared/activity';
import { Signal } from './LiveActivity';
export type ProjectAnchor = { path: string; offset: number; search: string };
interface SidebarProps {
  projectAnchor?: { current: ProjectAnchor | null };
  goalInbox?:React.ReactNode;
  projectTools?:React.ReactNode;
  onSessionDock?: (node: HTMLDivElement | null) => void;
  updateBlocker: string;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  projects: ProjectEntry[];
  pins?: ProjectPins;
  currentProject: ProjectEntry | null;
  onPermissionChange: (mode: WorkspaceState['permissionMode']) => Promise<void>;
  projectActivities: Record<string, ProjectActivity>;
  sessions: Record<string, WorkspaceState>;
  opening: string;
  onSelectProject: (dir: string) => void;
  hasFileChanges?: (dir: string) => boolean;
  onNewProject: () => void;
  onEditProject: (project: ProjectEntry) => void;
  onOpenProjectConfig: (project: ProjectEntry) => void;
  onOpenProjectFinder: (project: ProjectEntry) => void;
  onRemoveProjectRequest: (project: ProjectEntry, mode: 'remove' | 'trash') => void;
  quotas: AgentQuota[];
  quotasLoading: boolean;
  onRefreshQuotas: () => void;
  runningCount: number;
  totalCostUsd: number;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  mascotMode: MascotMode;
  onCycleMascotMode: () => void;
  isElectron: boolean;
}

const NAV_ITEMS: { id: NavTab; label: string; shortcut: string; icon: typeof MessageSquare }[] = [
  { id: 'chat', get label() { return tr("对话"); }, shortcut: shortcut + '1', icon: MessageSquare },
  { id: 'board', get label() { return tr("看板"); }, shortcut: shortcut + '2', icon: KanbanSquare },
  { id: 'deliverables', get label() { return tr("成果"); }, shortcut: shortcut + '6', icon: PackageOpen },
  { id: 'projects', get label() { return tr("项目"); }, shortcut: shortcut + '3', icon: FolderKanban },
  { id: 'accounts', get label() { return tr("账号"); }, shortcut: shortcut + '4', icon: ShieldCheck },
  { id: 'config', get label() { return tr("配置"); }, shortcut: shortcut + '5', icon: SlidersHorizontal },
];

function formatResetShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return tr("{0}:{1} 重置", hh, mm);
  return tr("{0}/{1} {2}:{3} 重置", d.getMonth() + 1, d.getDate(), hh, mm);
}

function quotaBarColor(agentColor: string, fraction: number): string {
  if (fraction <= 0.1) return 'var(--status-err)';
  if (fraction <= 0.25) return 'var(--status-warn)';
  return agentColor;
}

function QuotaBlock({
  agent,
  name,
  quota,
  loading,
  onAccounts,
  count,
}: {
  agent: AgentQuota['id'];
  name: string;
  quota: AgentQuota;
  loading: boolean;
  onAccounts: () => void;
  count: number;
}) {
  const agentColor = `var(--agent-${agentMeta(agent).color})`;
  return (
    <div className="space-y-2">
      <button
        className="flex gap-2 items-center w-full rounded text-left text-[12px] text-ink-secondary hover:text-ink cursor-pointer"
        onClick={onAccounts}
        title={tr("管理账号")}
      >
        {count ? <Signal agent={agent} /> : <AgentDot agent={agent} size="sm" />}
        <strong className="font-medium">{name}</strong>
        <span className={'ml-auto text-[11px] ' + (count ? 'text-activity' : 'text-ok')}>
          {count ? tr("工作中 × ") + count : tr("就绪")}
        </span>
      </button>
      {(!quota.available || quota.note) && (
        <p className="text-[11px] text-ink-muted break-words pl-4">
          {quota.note || (loading ? tr("读取中…") : tr("暂无额度数据"))}
        </p>
      )}
      {quota.available ? (
        <div className="space-y-2 pl-4">
          {quota.buckets.map((b) => {
            const pct = quotaPercent(b.remainingFraction);
            if (pct === undefined) return null;
            const resetLabel = formatResetShort(b.resetTime);
            const color = quotaBarColor(agentColor, b.remainingFraction);
            return (
              <div
                key={b.id}
                className="space-y-0.5"
                title={tr("{0} {1} 剩余 {2}%{3}", name, b.label, pct, resetLabel ? ` · ${resetLabel}` : '')}
              >
                <div className="flex items-center justify-between leading-none">
                  <span className="text-[10px] text-ink-muted">{b.label}</span>
                  <span className="text-ink-muted text-[10.5px]">{resetLabel}</span>
                  <span className="font-mono text-[10.5px] font-medium text-ink tabular-nums">{pct}%</span>
                </div>
                <div className="h-1 w-full rounded-full bg-hover overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${pct}%`, backgroundColor: color }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function TeamSummary({
  sessions,
  quotas,
  quotasLoading,
  onRefreshQuotas,
  totalCostUsd,
  onSelectTab,
}: Pick<
  SidebarProps,
  'sessions' | 'quotas' | 'quotasLoading' | 'onRefreshQuotas' | 'totalCostUsd' | 'onSelectTab'
>) {
  const [mode, show] = useState<'hover' | 'pinned'>();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Let the pointer cross the quota strip on its way to the permission picker.
  const hover = useRef<number | undefined>(undefined);
  const close = () => {
    window.clearTimeout(hover.current);
    show(undefined);
  };
  useEffect(() => () => window.clearTimeout(hover.current), []);
  useEffect(() => {
    if (!mode) return;
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('blur', close);
    };
  }, [mode]);
  const members = quotas.map((quota) => {
    const id = quota.id;
    return {
      id,
      quota,
      pct: lowestQuota(quota),
      count: workingCount(sessions, id),
      help: shortSummary(Object.values(sessions).flatMap(ws=>ws.requests?.filter(c=>c.participants.some(p=>providerId(p.agent)===id)) ?? [])),
    };
  });
  const local = Object.values(sessions).some(
    (s) =>
      s.activity === 'running' &&
      !s.activeAgent &&
      !s.liveTasks.some((t) => t.status === 'running' || t.status === 'merging'),
  );
  return (
    <div
      ref={panel}
      className="relative"
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse' && !mode)
          hover.current = window.setTimeout(() => show((prev) => prev ?? 'hover'), 220);
      }}
      onPointerLeave={() => {
        window.clearTimeout(hover.current);
        if (mode === 'hover') close();
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={
          tr("团队状态和剩余额度，") +
          members
            .map(
              (m) =>
                agentMeta(m.id).shortName +
                (m.count ? tr("工作中") : '') + m.help +
                (m.pct === undefined ? tr("暂无数据") : m.pct + '%'),
            )
            .join('，')
        }
        aria-expanded={!!mode}
        aria-controls={mode ? 'team-detail' : undefined}
        className={
          'w-full h-9 rounded-lg px-2 flex justify-between items-center gap-1 text-[11px] tabular-nums cursor-pointer hover:bg-hover ' +
          (mode ? 'bg-hover' : '')
        }
        title={mode === 'pinned' ? tr("收起团队与额度") : tr("点击固定团队与额度")}
        onClick={() => show(mode === 'pinned' ? undefined : 'pinned')}
      >
        {(members.length <= 4 ? members : [...members].sort((a,b) =>
          Number(!!b.help || !!b.count) - Number(!!a.help || !!a.count)).slice(0,3)).map(({ id, pct, count, help }) => (
          <span key={id} className="flex gap-1 items-center">
            <span className="relative font-semibold" style={{ color: 'var(--agent-' + id + ')' }}>
              {members.length === 1 ? agentMeta(id).shortName : agentMeta(id).initial}
              {help ? <span title={help} className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-warn"/> : !!count && (
                <span
                  aria-hidden
                  className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-activity animate-pulse-dot"
                />
              )}
            </span>
            <span
              className={
                pct === undefined
                  ? 'text-ink-muted'
                  : pct <= 10
                    ? 'text-err'
                    : pct <= 25
                      ? 'text-warn'
                      : 'text-ink-secondary'
              }
            >
              {pct === undefined ? '—' : pct + '%'}
            </span>
          </span>
        ))}
        {members.length > 4 && <span className="text-ink-muted">+{members.length - 3}</span>}
        <ChevronUp size={12} className={'text-ink-muted ' + (mode ? 'rotate-180' : '')} />
      </button>
      {mode && (
        <div className="absolute left-0 bottom-full pb-1.5 w-[286px] z-40">
          <section
            id="team-detail"
            aria-label={tr("团队状态和剩余额度")}
            className="rounded-2xl border border-line bg-surface p-4 shadow-xl max-h-[calc(100vh-105px)] overflow-auto"
          >
            <div className="flex items-center gap-1 mb-2">
              <h2 className="font-semibold text-[13px] flex-1">{tr("团队与剩余额度")}</h2>
              <button
                title={tr("刷新模型额度")}
                aria-label={tr("刷新模型额度")}
                disabled={quotasLoading}
                onClick={onRefreshQuotas}
                className="p-1.5 rounded-lg hover:bg-hover text-ink-secondary disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw size={13} className={quotasLoading ? 'animate-spin' : ''} />
              </button>
              <button
                aria-label={tr("关闭额度面板")}
                className="p-1.5 rounded-lg hover:bg-hover text-ink-secondary cursor-pointer"
                onClick={() => {
                  close();
                  trigger.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            </div>
            <p className="text-[11px] text-ink-muted">{tr("摘要显示各家最低剩余额度 · 所有项目")}</p>
            {local && <p className="text-xs text-activity my-1">{tr("本机正在处理任务")}</p>}
            <div className="divide-y divide-line/70">
              {members.map(({ id, quota, count, help }) => (
                <div key={id} className="py-3 last:pb-0">
                  {help && <p className="text-warn text-[11px] mb-1">{agentMeta(id).shortName} · {help}</p>}
                  <QuotaBlock
                    agent={id}
                    name={agentMeta(id).shortName}
                    quota={quota}
                    count={count}
                    loading={quotasLoading}
                    onAccounts={() => {
                      close();
                      onSelectTab('accounts');
                    }}
                  />
                </div>
              ))}
            </div>
            {totalCostUsd > 0 && (
              <p className="text-[11px] text-ink-muted mt-3">{tr("本次 API 等价估算 ")}{formatUsd(totalCostUsd)}</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export function Sidebar({
  projectAnchor,
  goalInbox,
  projectTools,
  onSessionDock,
  updateBlocker,
  activeTab,
  onSelectTab,
  projects,
  pins,
  currentProject,
  onPermissionChange,
  projectActivities,
  sessions,
  opening,
  onSelectProject,
  hasFileChanges,
  onNewProject,
  onEditProject,
  onOpenProjectConfig,
  onOpenProjectFinder,
  onRemoveProjectRequest,
  quotas,
  quotasLoading,
  onRefreshQuotas,
  runningCount,
  totalCostUsd,
  theme,
  onToggleTheme,
  mascotMode,
  onCycleMascotMode,
  isElectron,
}: SidebarProps) {
  const shell=useWorkbench();
  const [menu,showMenu]=useState(false);
  const [folded,fold]=useState(false);
  const settings=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{fold(false);showMenu(false);},[currentProject?.path,activeTab]);
  useEffect(()=>{
    if (!menu) return;
    const outside=(e:PointerEvent)=>{
      if (!settings.current?.contains(e.target as Node)) showMenu(false);
    };
    const escape=(e:KeyboardEvent)=>{
      if (e.key==='Escape' && !document.querySelector('dialog[open]')) {
        showMenu(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('keydown',escape);
    };
  },[menu]);
  const [standalone,showStandalone]=useState(false);
  const summary=shell?.summary;
  useEffect(()=>{if (currentProject) showStandalone(false);},[currentProject?.path]);
  const showSessions=(type:'new'|'search'|'last')=>{
    if (type==='new') {
      setSearch('');
      fold(false);
    }
    if (activeTab!=='chat') onSelectTab('chat');
    shell?.request(type);
  };
  useEffect(()=>{
    if (!shell || (currentProject ? activeTab==='chat' : !shell.globalSearch)) return;
    const keys=(e:KeyboardEvent)=>{
      if ((!e.ctrlKey && !e.metaKey) || e.code!=='KeyK' || e.isComposing || e.defaultPrevented || e.repeat ||
          document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (!currentProject) { showStandalone(true);return; }
      onSelectTab('chat');
      shell.request(e.shiftKey?'last':e.altKey?'history':'search');
    };
    window.addEventListener('keydown',keys);
    return ()=>window.removeEventListener('keydown',keys);
  },[activeTab,shell,currentProject,onSelectTab]);
  const background = Object.values(sessions).filter(
    (s) => s.activity !== 'idle' && s.path !== currentProject?.path,
  ).length;
  // Project-specific providers remount this sidebar. Keep the clicked row's
  // viewport offset, not scrollTop: the old session tree above it may collapse.
  const list = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState(() => {
    const anchor = projectAnchor?.current;
    return anchor && anchor.path === currentProject?.path ? anchor.search : '';
  });
  const selectProject = (path: string, button: HTMLButtonElement) => {
    if (projectAnchor && list.current && path !== currentProject?.path && path !== opening) {
      projectAnchor.current = {
        path, search, offset: (button.parentElement ?? button).getBoundingClientRect().top - list.current.getBoundingClientRect().top,
      };
    }
    onSelectProject(path);
  };
  const selectedPath = currentProject?.path;
  const previousIndex = useRef(-1);
  useLayoutEffect(() => {
    const index = projects.findIndex(p => p.path === selectedPath);
    const anchor = projectAnchor?.current;
    const row = selectedRow.current;
    const container = list.current;
    if (anchor && anchor.path === selectedPath && container && row) {
      container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top - anchor.offset;
    } else if (index >= 0 && index < previousIndex.current && row && container && !search) {
      // A reply or an explicit pin promoted the active project above the viewport.
      if (row.getBoundingClientRect().top < container.getBoundingClientRect().top)
        row.scrollIntoView({ block: 'start' });
    }
    previousIndex.current = index;
    if (projectAnchor && !opening) projectAnchor.current = null;
  }, [projects, selectedPath, opening, projectAnchor, search]);
  const locations=useMemo(()=>projectLocationHints(projects),[projects]);
  const searchable = projects.length > 6;
  const query = searchable ? search.trim().toLowerCase() : '';
  const visible = projects.filter(
    (p) => !query || p.name.toLowerCase().includes(query) || p.path.toLowerCase().includes(query),
  );
  useEffect(() => {
    if (!searchable) setSearch('');
  }, [searchable]);

  return (
    <aside
      className="relative w-[224px] shrink-0 h-full bg-sidebar border-r border-line flex flex-col select-none"
      data-mac={isElectron && navigator.platform.startsWith('Mac')}
    >
      {/* Top macOS traffic light drag space */}
      <div className={`app-drag flex items-center gap-2 px-4 ${isElectron ? 'sidebar-title pb-3' : 'pt-5 pb-3'}`}>
        <HubLogo className="w-5 h-5 text-ink" />
        <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">Agent Hub</span>
      </div>

      {shell?.globalSearch && !currentProject && <>
        <button className="app-no-drag flex items-center text-xs gap-2 mx-2.5 px-2 mb-2 h-8 rounded-lg bg-surface border border-line cursor-pointer"
          onClick={()=>showStandalone(true)} aria-haspopup="dialog"><Search size={14}/>{tr("搜索所有项目")}
          <kbd className="ml-auto text-ink-muted">{shortcut}K</kbd>
        </button>
        {standalone && <SearchWithoutProject api={shell.globalSearch} close={()=>showStandalone(false)}/>}
      </>}
      {shell && currentProject && (
        <div className="app-no-drag shrink-0 flex items-center gap-1 mx-2.5 mb-2">
          <button
            type="button"
            aria-label={tr("搜索全部会话")}
            aria-haspopup="dialog"
            title={shell.globalSearch ? tr("搜索本项目或所有项目，打开快捷操作") : tr("搜索「{0}」的全部会话", currentProject.name) + (summary ? tr(" · 共 {0} 条，{1} 条未读", summary.total, summary.unread) : '')}
            onClick={() => showSessions('search')}
            className="flex flex-1 min-w-0 h-8 items-center gap-1.5 px-2 rounded-lg border border-line bg-surface text-ink-secondary hover:text-ink hover:border-line-strong cursor-pointer"
          >
            <Search size={14} className="shrink-0 text-ink-muted" />
            <span className="text-[12px] whitespace-nowrap">{tr("全部会话")}</span>
            {summary && <span className={`truncate text-[10px] tabular-nums ${summary.unread ? 'text-activity' : 'text-ink-muted'}`}>
              {summary.unread ? tr("{0} 未读", summary.unread) : summary.total}
            </span>}
            <kbd className="ml-auto shrink-0 text-[10px] font-mono text-ink-muted">{shortcut}K</kbd>
          </button>
          <button
            type="button"
            aria-label={tr("上次会话")}
            title={tr("上次会话 · ⌘ / Ctrl + Shift + K")}
            disabled={!summary?.hasPrevious}
            onClick={() => showSessions('last')}
            className="size-8 shrink-0 inline-flex items-center justify-center rounded-lg text-ink-muted enabled:hover:text-ink enabled:hover:bg-hover enabled:cursor-pointer disabled:opacity-40"
          >
            <History size={16} />
          </button>
        </div>
      )}

      {/* Primary navigation */}
      <nav className="px-2.5 shrink-0 space-y-0.5" aria-label={tr("主导航")}>
        {goalInbox}
        {(shell ? NAV_ITEMS.slice(0,3) : NAV_ITEMS).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors cursor-pointer ${
                active ? 'bg-active text-ink font-medium' : 'text-ink-secondary hover:bg-hover hover:text-ink'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" strokeWidth={active ? 2 : 1.75} />
              <span>{shell?(item.id==='chat'?tr("工作台"):item.id==='board'?tr("总览"):tr("成果")):item.label}</span>
              {item.id === 'board' && runningCount > 0 ? (
                <span
                  className="ml-auto inline-flex items-center gap-1 text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-full tabular-nums"
                  style={{ color: 'var(--status-active)', backgroundColor: 'var(--status-active-soft)' }}
                >
                  <span
                    className="w-1 h-1 rounded-full animate-pulse-dot"
                    style={{ backgroundColor: 'var(--status-active)' }}
                  />
                  {runningCount}
                </span>
              ) : (
                <span className="ml-auto text-[10px] font-mono text-ink-muted opacity-55">{item.shortcut}</span>
              )}
            </button>
          );
        })}
      </nav>
      <div className="pt-4 px-3 flex flex-col flex-1 min-h-0">
        <div className="flex items-center justify-between mb-1.5 px-1.5">
          <button type="button" onClick={()=>onSelectTab('projects')} title={tr("项目管理")} className="cursor-pointer text-[11px] font-medium text-ink-muted hover:text-ink">
            {tr("我的项目")}
            {!!background && <span className="ml-2 text-activity">{tr("后台 ")}{background}</span>}
          </button>
          <button
            type="button"
            onClick={onNewProject}
            title={tr("新建或导入项目")}
            className="app-no-drag p-1 -mr-1 rounded text-ink-muted hover:text-ink hover:bg-hover transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1 text-[11px]"><Plus className="w-3.5 h-3.5" />{shell && tr("新项目")}</span>
          </button>
        </div>
        {projects.length === 0 ? (
          <button
            type="button"
            onClick={onNewProject}
            className="app-no-drag w-full px-2 py-2 rounded-lg border border-dashed border-line text-[11.5px] text-ink-muted hover:text-ink hover:border-line-strong text-left cursor-pointer transition-colors"
          >
            {tr("+ 创建第一个项目")}
          </button>
        ) : (
          <>
            {searchable && (
              <label className="mb-1.5 px-2 flex gap-1.5 items-center h-7 bg-hover rounded-lg text-ink-muted focus-within:ring-1 ring-line-strong">
                <Search size={13} />
                <input
                  aria-label={tr("搜索项目")}
                  placeholder={tr("搜索项目")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setSearch('');
                  }}
                  className="text-[12px] flex-1 min-w-0 bg-transparent outline-none text-ink placeholder:text-ink-muted"
                />
                {search && (
                  <button type="button" aria-label={tr("清除搜索")} className="cursor-pointer" onClick={() => setSearch('')}>
                    <X size={13} />
                  </button>
                )}
              </label>
            )}
            <div ref={list} className="space-y-0.5 min-h-0 flex-1 overflow-y-auto pb-2">
              {!visible.length && <p className="text-xs p-2 text-ink-muted">{tr("没有找到项目")}</p>}
              {visible.map((proj) => {
                const isCurrent = currentProject?.path === proj.path;
                const location = locations.get(proj.path);
                const activity = projectActivities[proj.path] ?? 'idle';
                const isWorking = activity !== 'idle';
                const ws = sessions[proj.path];
                const request = preferred(ws?.requests ?? []);
                const notice = ws?.saveError ? tr("需检查") : ws?.notice;
                const count = ws?.liveTasks.filter((t) => t.status === 'done').length ?? 0;
                const progress =
                  activity === 'running' && ws?.liveTasks.length && ws.phase !== '检查工作区'
                    ? ` ${count}/${ws.liveTasks.length}`
                    : '';
                const tone =
                  notice === '失败'
                    ? 'text-err bg-err-soft'
                    : notice === '已完成'
                      ? 'text-ok bg-ok-soft'
                      : notice === '待确认' || notice === '新回复'
                        ? 'text-codex bg-codex-soft'
                        : 'text-warn bg-warn-soft';
                return (
                  <div key={proj.path}>
                  <div ref={isCurrent ? selectedRow : undefined}
                    className={`group/proj app-no-drag w-full flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-lg text-[12px] transition-colors ${
                      isCurrent
                        ? 'bg-surface text-ink font-medium shadow-xs'
                        : 'text-ink-secondary hover:bg-hover hover:text-ink'
                    }`}
                  >
                    {shell && <button aria-label={tr("展开项目 ")+proj.name+(location?' · '+location:'')} className="shrink-0 text-ink-muted cursor-pointer"
                      aria-expanded={isCurrent && (activeTab==='chat' || !!shell.quick.length) && !folded} onClick={e=>{
                        if (isCurrent && (activeTab==='chat' || shell.quick.length)) fold(!folded);
                        else if (isCurrent) onSelectTab('chat');
                        else selectProject(proj.path, e.currentTarget);
                      }}>
                      {isCurrent && (activeTab==='chat' || !!shell.quick.length) && !folded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
                    </button>}
                    <button
                      type="button"
                      onClick={e => {if (isCurrent) fold(false);selectProject(proj.path, e.currentTarget);}}
                      title={isWorking ? [proj.path, ws.phase, ws.runTitle].filter(Boolean).join('\n') : proj.path}
                      className="app-no-drag flex items-center gap-2 flex-1 min-w-0 py-0.5 text-left cursor-pointer"
                    >
                      {request ? <span style={{backgroundColor:statusColor(request)}} className="w-2 h-2 rounded-full shrink-0"/> : isWorking ? (
                        <span
                          className="w-2 h-2 rounded-full shrink-0 animate-pulse-dot"
                          style={{ backgroundColor: 'var(--status-active)' }}
                          title={ACTIVITY_LABEL[activity]}
                        />
                      ) : (
                        !shell && <Folder className={`w-3.5 h-3.5 shrink-0 ${isCurrent ? 'text-ink' : 'text-ink-muted'}`} />
                      )}
                      {pins?.has(proj) && <Pin aria-label={tr("已置顶")} size={12} className="shrink-0 text-ink-secondary" fill="currentColor"/>}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{proj.name}</span>
                        {location && <span data-project-hint="" dir="ltr" className="block text-[10px] truncate font-normal text-ink-muted">{location}</span>}
                      </span>
                      {hasFileChanges?.(proj.path) && <span role="img" aria-label={tr("文件有未保存的更改")}
                        title={tr("文件有未保存的更改")} className="size-1.5 shrink-0 bg-warn rounded-full"/>}
                      {request && ws.requests ? (
                        <span title={requestSummary(ws.requests)} className={'shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium '+toneClass[requestStatus(request).tone]}>
                          {shortSummary(ws.requests)}
                        </span>
                      ) : isWorking ? (
                        <span
                          className="text-[10px] font-medium shrink-0 px-1.5 py-0.5 rounded-full leading-none"
                          style={{ color: 'var(--status-active)', backgroundColor: 'var(--status-active-soft)' }}
                        >
                          {ACTIVITY_LABEL[activity]}
                          {progress}
                        </span>
                      ) : opening === proj.path ? (
                        <span className="text-[10px] text-ink-muted shrink-0">{tr("打开中")}</span>
                      ) : notice ? (
                        <span
                          className={`text-[10px] font-medium shrink-0 px-1.5 py-0.5 rounded-full leading-none ${tone}`}
                        >
                          {tr(notice)}
                        </span>
                      ) : proj.runCount > 0 ? (
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums shrink-0 group-hover/proj:hidden">
                          {proj.runCount}
                        </span>
                      ) : null}
                    </button>
                    {isCurrent && shell && <button type="button" title={tr("新建会话")} aria-label={tr("新建会话")}
                      className="shrink-0 rounded p-1 hover:bg-hover text-ink-secondary cursor-pointer" onClick={()=>showSessions('new')}>
                      <Plus size={15}/>
                    </button>}
                    <ProjectActionsMenu
                      project={proj}
                      pins={pins}
                      isElectron={isElectron}
                      onEdit={onEditProject}
                      onOpenConfig={onOpenProjectConfig}
                      onOpenFinder={onOpenProjectFinder}
                      onRemoveRequest={onRemoveProjectRequest}
                    />
                  </div>
                  {isCurrent && activeTab === 'chat' && onSessionDock && <div hidden={folded} ref={onSessionDock}/>}
                  {isCurrent && activeTab!=='chat' && shell && !folded && <div className="py-1 pl-2 text-xs">
                    {shell.quick.map(entry=><button key={entry.key} type="button" onClick={()=>{
                      shell.request('jump',entry.key);
                      onSelectTab('chat');
                    }} className="flex gap-2 items-center cursor-pointer hover:bg-hover rounded-lg text-left w-full px-2 py-1.5"
                      title={[entry.member,entry.title,entry.status].filter(Boolean).join(' · ')}>
                      {entry.favorite && <Pin size={12} aria-label={tr("已置顶")} fill="currentColor" className="shrink-0"/>}
                      {shell.config ? <SessionLabel {...entry}/> : <><span className="shrink-0 text-ink-muted text-[10px]">{entry.kind==='lead' && entry.member==='历史主线' ? tr("历史") : {lead:tr("主线"),work:tr("工作"),consult:tr("咨询")}[entry.kind]}</span>
                      <span className="truncate">{entry.title}</span></>}
                    </button>)}
                  </div>}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
      <div className="mx-3 pt-1.5 pb-2 shrink-0 border-t border-line">
        <PermissionPicker
          key={currentProject?.path}
          project={currentProject?.name}
          workspace={currentProject ? sessions[currentProject.path] : undefined}
          opening={!!opening}
          onChange={onPermissionChange}
        />
        {quotas.length > 0 && (
          <TeamSummary
            sessions={sessions}
            quotas={quotas}
            quotasLoading={quotasLoading}
            totalCostUsd={totalCostUsd}
            onSelectTab={onSelectTab}
            onRefreshQuotas={onRefreshQuotas}
          />
        )}
        <div className="flex items-center justify-between gap-1.5">
          <AppUpdate blocker={updateBlocker} />
          <div className="ml-auto flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={onCycleMascotMode}
              aria-label={tr("切换像素工位显示，当前") + MASCOT_MODE_LABELS[mascotMode]}
              title={tr("切换像素角色显示 · 工位常驻 / 仅运行时 / 关闭")}
              className="inline-flex items-center gap-1 px-1.5 h-7 rounded-lg text-[10.5px] text-ink-muted hover:text-ink hover:bg-hover transition-colors cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>{MASCOT_MODE_LABELS[mascotMode]}</span>
            </button>
            <button
              onClick={onToggleTheme}
              title={theme === 'light' ? tr("切换到深色模式") : tr("切换到浅色模式")}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-hover transition-colors cursor-pointer"
            >
              {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            </button>
            {shell && <div ref={settings} className="relative">
              <button ref={trigger} type="button" aria-label={tr("设置")} aria-expanded={menu}
                className="size-7 rounded-lg hover:bg-hover text-ink-secondary cursor-pointer inline-flex items-center justify-center"
                onClick={()=>showMenu(!menu)}><Settings size={15}/></button>
              <div data-project-tools="" className={'absolute bottom-9 -left-[170px] z-40 w-[240px] text-xs rounded-xl p-2 border border-line elevated-panel shadow-xl '+
                (menu?'':'invisible pointer-events-none [&_dialog]:visible [&_dialog]:pointer-events-auto')}>
                <p className="px-2 py-1.5 text-ink-muted">{tr("应用设置")}</p>
                {NAV_ITEMS.slice(2).filter(item=>item.id!=='deliverables').map(({id,icon:Icon,shortcut:keys})=>
                  <button key={id} className="flex items-center gap-2 w-full p-2 hover:bg-hover rounded-lg cursor-pointer"
                    onClick={()=>{showMenu(false);onSelectTab(id);}}>
                    <Icon size={14}/>{id==='projects'?tr("项目管理"):id==='accounts'?tr("账号与工具"):tr("路由与配置")}
                    <span className="ml-auto text-ink-muted text-[10px]">{keys}</span>
                  </button>)}
                <div className="p-2"><LanguagePicker /></div>
                {typeof window!=='undefined' && !!window.agentHub?.leadDraft && <DraftPreference/>}
                {currentProject && <p className="border-t border-line mt-1 pt-2 px-2 text-ink-muted truncate">{tr("当前项目 · ")}{currentProject.name}</p>}
                <button type="button" className="flex items-center gap-2 w-full p-2 hover:bg-hover rounded-lg cursor-pointer"
                  onClick={()=>{showMenu(false);onSelectTab('deliverables');}}>
                  <PackageOpen size={14}/>{tr("成果与历史")}<span className="ml-auto text-ink-muted text-[10px]">{shortcut}6</span>
                </button>
                <div className="flex items-center gap-0.5 flex-wrap" onClick={e=>{
                  if ((e.target as Element).closest('button') && !(e.target as Element).closest('dialog')) showMenu(false);
                }}>{projectTools}</div>
              </div>
            </div>}
          </div>
        </div>
      </div>
    </aside>
  );
}
