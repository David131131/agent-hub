import {
  Folder,
  FolderKanban,
  KanbanSquare,
  MessageSquare,
  Moon,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { AppUpdate } from './AppUpdate';
import { formatUsd } from '../shared/routing';
import type { AgentQuota, AgentSnapshot, NavTab, ProjectActivity, ProjectEntry, WorkspaceState } from '../shared/types';
import { ProjectActionsMenu } from './ProjectActionsMenu';
import { AgentDot, HubLogo } from './ui/Icons';

const ACTIVITY_LABEL: Record<Exclude<ProjectActivity, 'idle'>, string> = {
  thinking: '思考中',
  meeting: '讨论中',
  running: '工作中',
  reviewing: '总结中',
};

import {workingCount,quotaPercent} from '../shared/activity';
import { Signal } from './LiveActivity';
interface SidebarProps {
  updateBlocker: string;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  projects: ProjectEntry[];
  currentProject: ProjectEntry | null;
  projectActivities: Record<string, ProjectActivity>;
  sessions: Record<string, WorkspaceState>;
  opening: string;
  onSelectProject: (dir: string) => void;
  onNewProject: () => void;
  onEditProject: (project: ProjectEntry) => void;
  onOpenProjectConfig: (project: ProjectEntry) => void;
  onOpenProjectFinder: (project: ProjectEntry) => void;
  onRemoveProjectRequest: (project: ProjectEntry, mode: 'remove' | 'trash') => void;
  statuses: AgentSnapshot[];
  quotas: AgentQuota[];
  quotasLoading: boolean;
  onRefreshQuotas: () => void;
  runningCount: number;
  totalCostUsd: number;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  isElectron: boolean;
}

const NAV_ITEMS: { id: NavTab; label: string; shortcut: string; icon: typeof MessageSquare }[] = [
  { id: 'chat', label: '对话', shortcut: '⌘1', icon: MessageSquare },
  { id: 'board', label: '看板', shortcut: '⌘2', icon: KanbanSquare },
  { id: 'projects', label: '项目', shortcut: '⌘3', icon: FolderKanban },
  { id: 'accounts', label: '账号', shortcut: '⌘4', icon: ShieldCheck },
  { id: 'config', label: '配置', shortcut: '⌘5', icon: SlidersHorizontal },
];

function formatResetShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${hh}:${mm} 重置`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm} 重置`;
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
  extraTitle,
}: {
  agent: AgentQuota['id'];
  name: string;
  quota: AgentQuota | undefined;
  loading: boolean;
  extraTitle?: string;
}) {
  const agentColor = `var(--agent-${agent})`;
  return (
    <div className="space-y-1" title={extraTitle}>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-ink-secondary font-medium">
          <AgentDot agent={agent} size="xs" />
          {name}
        </span>
        {!quota?.available || quota.note ? (
          <span className="text-[10px] text-ink-muted truncate" title={quota?.note}>
            {quota?.note ?? (loading ? '读取中…' : '—')}
          </span>
        ) : null}
      </div>
      {quota?.available ? (
        <div className="space-y-1.5 pl-3">
          {quota.buckets.map((b) => {
            const pct = quotaPercent(b.remainingFraction);
            if(pct===undefined)return null;
            const resetLabel = formatResetShort(b.resetTime);
            const color = quotaBarColor(agentColor, b.remainingFraction);
            return (
              <div
                key={b.id}
                className="space-y-0.5"
                title={`${name} ${b.label} 剩余 ${pct}%${resetLabel ? ` · ${resetLabel}` : ''}`}
              >
                <div className="flex items-center justify-between leading-none">
                  <span className="text-[10px] text-ink-muted">{b.label}</span>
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

export function Sidebar({
  updateBlocker,
  activeTab,
  onSelectTab,
  projects,
  currentProject,
  projectActivities,
  sessions,
  opening,
  onSelectProject,
  onNewProject,
  onEditProject,
  onOpenProjectConfig,
  onOpenProjectFinder,
  onRemoveProjectRequest,
  statuses,
  quotas,
  quotasLoading,
  onRefreshQuotas,
  runningCount,
  totalCostUsd,
  theme,
  onToggleTheme,
  isElectron,
}: SidebarProps) {
  const background = Object.values(sessions).filter(s => s.activity !== 'idle' && s.path !== currentProject?.path).length;
  const quotaById = new Map(quotas.map((q) => [q.id, q]));
  const geminiQuota = quotaById.get('gemini');
  const claudeQuota = quotaById.get('claude');

  return (
    <aside className="w-[224px] shrink-0 h-full bg-sidebar border-r border-line flex flex-col select-none">
      {/* Top macOS traffic light drag space */}
      <div className={`app-drag flex items-center gap-2 px-4 ${isElectron ? 'pt-11 pb-4' : 'pt-5 pb-4'}`}>
        <HubLogo className="w-5 h-5 text-ink" />
        <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">Agent Hub</span>
        <AppUpdate blocker={updateBlocker} />
      </div>

      {/* Primary navigation */}
      <nav className="px-2.5 flex-1 overflow-y-auto space-y-0.5" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors cursor-pointer ${
                active
                  ? 'bg-active text-ink font-medium'
                  : 'text-ink-secondary hover:bg-hover hover:text-ink'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" strokeWidth={active ? 2 : 1.75} />
              <span>{item.label}</span>
              {item.id === 'board' && runningCount > 0 ? (
                <span
                  className="ml-auto inline-flex items-center gap-1 text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-full tabular-nums"
                  style={{ color: 'var(--agent-gemini)', backgroundColor: 'var(--agent-gemini-soft)' }}
                >
                  <span className="w-1 h-1 rounded-full animate-pulse-dot" style={{ backgroundColor: 'var(--agent-gemini)' }} />
                  {runningCount}
                </span>
              ) : (
                <span className="ml-auto text-[10px] font-mono text-ink-muted opacity-55">{item.shortcut}</span>
              )}
            </button>
          );
        })}

        {/* Vertical project switcher */}
        <div className="pt-5 px-2.5">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-ink-muted">
              我的项目
              {!!background && <span className="ml-2 text-gemini">后台 {background}</span>}
            </span>
            <button
              type="button"
              onClick={onNewProject}
              title="新建或导入项目"
              className="app-no-drag p-1 -mr-1 rounded text-ink-muted hover:text-ink hover:bg-hover transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {projects.length === 0 ? (
            <button
              type="button"
              onClick={onNewProject}
              className="app-no-drag w-full px-2 py-2 rounded-lg border border-dashed border-line text-[11.5px] text-ink-muted hover:text-ink hover:border-line-strong text-left cursor-pointer transition-colors"
            >
              + 创建第一个项目
            </button>
          ) : (
            <div className="space-y-0.5 max-h-[168px] overflow-y-auto pr-0.5">
              {projects.map((proj) => {
                const isCurrent = currentProject?.path === proj.path;
                const activity = projectActivities[proj.path] ?? 'idle';
                const isWorking = activity !== 'idle';
                const ws = sessions[proj.path];
                const notice = ws?.saveError ? '需检查' : ws?.notice;
                const count = ws?.liveTasks.filter(t => t.status === 'done').length ?? 0;
                const progress = activity === 'running' && ws?.liveTasks.length && ws.phase !== '检查工作区'
                  ? ` ${count}/${ws.liveTasks.length}` : '';
                const tone = notice === '失败' ? 'text-err bg-err-soft' : notice === '已完成' ? 'text-ok bg-ok-soft'
                  : notice === '待确认' || notice === '新回复' ? 'text-codex bg-codex-soft' : 'text-warn bg-warn-soft';
                return (
                  <div
                    key={proj.path}
                    className={`group/proj app-no-drag w-full flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-lg text-[12px] transition-colors ${
                      isCurrent
                        ? 'bg-surface text-ink font-medium shadow-xs'
                        : 'text-ink-secondary hover:bg-hover hover:text-ink'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectProject(proj.path)}
                      title={isWorking ? [proj.path, ws.phase, ws.runTitle].filter(Boolean).join('\n') : proj.path}
                      className="app-no-drag flex items-center gap-2 flex-1 min-w-0 py-0.5 text-left cursor-pointer"
                    >
                      {isWorking ? (
                        <span
                          className="w-2 h-2 rounded-full shrink-0 animate-pulse-dot"
                          style={{ backgroundColor: 'var(--agent-gemini)' }}
                          title={ACTIVITY_LABEL[activity]}
                        />
                      ) : (
                        <Folder className={`w-3.5 h-3.5 shrink-0 ${isCurrent ? 'text-ink' : 'text-ink-muted'}`} />
                      )}
                      <span className="truncate flex-1">{proj.name}</span>
                      {isWorking ? (
                        <span
                          className="text-[10px] font-medium shrink-0 px-1.5 py-0.5 rounded-full leading-none"
                          style={{ color: 'var(--agent-gemini)', backgroundColor: 'var(--agent-gemini-soft)' }}
                        >
                          {ACTIVITY_LABEL[activity]}{progress}
                        </span>
                      ) : opening === proj.path ? (
                        <span className="text-[10px] text-ink-muted shrink-0">打开中</span>
                      ) : notice ? (
                        <span className={`text-[10px] font-medium shrink-0 px-1.5 py-0.5 rounded-full leading-none ${tone}`}>{notice}</span>
                      ) : proj.runCount > 0 ? (
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums shrink-0 group-hover/proj:hidden">
                          {proj.runCount}
                        </span>
                      ) : null}
                    </button>
                    <ProjectActionsMenu
                      project={proj}
                      isElectron={isElectron}
                      onEdit={onEditProject}
                      onOpenConfig={onOpenProjectConfig}
                      onOpenFinder={onOpenProjectFinder}
                      onRemoveRequest={onRemoveProjectRequest}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Compact agent readiness readout */}
        <div className="pt-5 px-2.5">
          <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-ink-muted mb-2.5">
            团队状态 · 所有项目
          </div>
          <div className="space-y-1.5">
            {Object.values(sessions).some(s=>s.activity==='running' && !s.activeAgent && !s.liveTasks.some(t=>t.status==='running'||t.status==='merging')) && <div className="text-xs text-ink-secondary py-1">本机正在处理任务</div>}
            {statuses.map((s) => {
              const count=workingCount(sessions,s.id);
              const ready = s.installed && s.auth === 'ok';
              const maybe = s.installed && s.auth === 'unknown';
              return (
                <button
                  key={s.id}
                  onClick={() => onSelectTab('accounts')}
                  className="w-full flex items-center gap-2 text-left py-1 px-1.5 -mx-1.5 rounded-md hover:bg-hover transition-colors cursor-pointer"
                >
                  {count ? <Signal agent={s.id}/> : <AgentDot agent={s.id} size="sm" />}
                  <span className="text-[12px] text-ink-secondary truncate flex-1">
                    {s.id === 'claude' ? 'Claude Code' : s.id === 'codex' ? 'Codex' : 'Gemini'}
                  </span>
                  <span
                    className="text-[10px] font-medium"
                    style={{
                      color: count?'var(--agent-'+s.id+')':ready ? 'var(--status-ok)' : maybe ? 'var(--status-warn)' : 'var(--status-err)',
                    }}
                  >
                    {count ? '工作中 × ' + count : !s.installed ? '未装' : s.auth === 'ok' ? '就绪' : s.auth === 'missing' ? '未登' : '待验'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </nav>

      {/* Bottom quota panel + theme toggle */}
      <div className="px-3.5 pt-3 pb-3 border-t border-line space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-ink-muted">
            剩余额度
          </span>
          <button
            onClick={onRefreshQuotas}
            disabled={quotasLoading}
            title="刷新模型额度"
            className="p-1 -mr-1 rounded text-ink-muted hover:text-ink hover:bg-hover transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${quotasLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="space-y-2 text-[11px] max-h-[210px] overflow-y-auto pr-0.5">
          {/* Claude live usage (same numbers as Claude Code /usage) */}
          <QuotaBlock
            agent="claude"
            name="Claude"
            quota={claudeQuota}
            loading={quotasLoading}
            extraTitle={totalCostUsd > 0 ? `本次运行 API 等价折算 ${formatUsd(totalCostUsd)}（走订阅，不额外扣费）` : undefined}
          />

          <QuotaBlock agent="codex" name="Codex" quota={quotaById.get('codex')} loading={quotasLoading} />

          {/* Gemini live quota bars (official agy usage --json) */}
          <QuotaBlock agent="gemini" name="Gemini" quota={geminiQuota} loading={quotasLoading} />
        </div>

        <div className="pt-2 border-t border-line flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-ink-muted truncate">
            {theme === 'light' ? '浅色外观' : '深色外观'}
          </span>
          <button
            onClick={onToggleTheme}
            title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-hover transition-colors cursor-pointer"
          >
            {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
