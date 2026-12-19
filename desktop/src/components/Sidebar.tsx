import {
  FolderKanban,
  KanbanSquare,
  MessageSquare,
  Moon,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { formatUsd } from '../shared/routing';
import type { AgentQuota, AgentSnapshot, NavTab } from '../shared/types';
import { AgentDot, HubLogo } from './ui/Icons';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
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

export function Sidebar({
  activeTab,
  onSelectTab,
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
  const quotaById = new Map(quotas.map((q) => [q.id, q]));
  const geminiQuota = quotaById.get('gemini');

  return (
    <aside className="w-[224px] shrink-0 h-full bg-sidebar border-r border-line flex flex-col select-none">
      {/* Top macOS traffic light drag space */}
      <div className={`app-drag flex items-center gap-2 px-4 ${isElectron ? 'pt-11 pb-4' : 'pt-5 pb-4'}`}>
        <HubLogo className="w-5 h-5 text-ink" />
        <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">Agent Hub</span>
        <span className="ml-auto text-[10px] font-mono text-ink-muted bg-hover px-1.5 py-0.5 rounded">v0.1</span>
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

        {/* Compact agent readiness readout */}
        <div className="pt-6 px-2.5">
          <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-ink-muted mb-2.5">
            团队状态
          </div>
          <div className="space-y-1.5">
            {statuses.map((s) => {
              const ready = s.installed && s.auth === 'ok';
              const maybe = s.installed && s.auth === 'unknown';
              return (
                <button
                  key={s.id}
                  onClick={() => onSelectTab('accounts')}
                  className="w-full flex items-center gap-2 text-left py-1 px-1.5 -mx-1.5 rounded-md hover:bg-hover transition-colors cursor-pointer"
                >
                  <AgentDot agent={s.id} size="sm" />
                  <span className="text-[12px] text-ink-secondary truncate flex-1">
                    {s.id === 'claude' ? 'Claude Code' : s.id === 'codex' ? 'Codex' : 'Gemini'}
                  </span>
                  <span
                    className="text-[10px] font-medium"
                    style={{
                      color: ready ? 'var(--status-ok)' : maybe ? 'var(--status-warn)' : 'var(--status-err)',
                    }}
                  >
                    {!s.installed ? '未装' : s.auth === 'ok' ? '就绪' : s.auth === 'missing' ? '未登' : '待验'}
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

        <div className="space-y-2 text-[11px]">
          {/* Gemini live quota bars (official agy usage --json) */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-ink-secondary font-medium">
                <AgentDot agent="gemini" size="xs" />
                Gemini
              </span>
              {!geminiQuota?.available ? (
                <span className="text-[10px] text-ink-muted truncate">
                  {geminiQuota?.note ?? (quotasLoading ? '读取中…' : '—')}
                </span>
              ) : null}
            </div>
            {geminiQuota?.available ? (
              <div className="space-y-1.5 pl-3">
                {geminiQuota.buckets.map((b) => {
                  const pct = Math.round(b.remainingFraction * 100);
                  const resetLabel = formatResetShort(b.resetTime);
                  const color = quotaBarColor('var(--agent-gemini)', b.remainingFraction);
                  return (
                    <div
                      key={b.id}
                      className="space-y-0.5"
                      title={`Gemini ${b.label} 剩余 ${pct}%${resetLabel ? ` · ${resetLabel}` : ''}`}
                    >
                      <div className="flex items-center justify-between leading-none">
                        <span className="text-[10px] text-ink-muted">{b.label}</span>
                        <span className="font-mono text-[10.5px] font-medium text-ink tabular-nums">
                          {pct}%
                        </span>
                      </div>
                      <div className="h-1 w-full rounded-full bg-hover overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${Math.max(pct, 2)}%`, backgroundColor: color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* Claude: official CLI does not expose subscription % remaining */}
          <div
            className="flex items-center justify-between gap-2"
            title={
              totalCostUsd > 0
                ? `Claude 走订阅额度，不会额外扣费。\n官方 CLI 暂未开放剩余额度查询；当前括号内为 CLI 返回的 API 等价折算参考值（${formatUsd(totalCostUsd)}）。`
                : 'Claude 走订阅额度，不会额外扣费。\n官方 CLI 暂未开放剩余额度查询。'
            }
          >
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <AgentDot agent="claude" size="xs" />
              Claude
            </span>
            <span className="text-[10px] text-ink-muted tabular-nums truncate">
              {totalCostUsd > 0 ? `折算 ${formatUsd(totalCostUsd)}` : 'CLI 未开放'}
            </span>
          </div>

          {/* Codex: official CLI does not expose subscription % remaining */}
          <div
            className="flex items-center justify-between gap-2"
            title="Codex 官方 CLI 暂未开放剩余额度查询。"
          >
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <AgentDot agent="codex" size="xs" />
              Codex
            </span>
            <span className="text-[10px] text-ink-muted truncate">
              CLI 未开放
            </span>
          </div>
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
