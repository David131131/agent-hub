import {
  FolderKanban,
  KanbanSquare,
  MessageSquare,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { formatUsd } from '../shared/routing';
import type { AgentSnapshot, NavTab } from '../shared/types';
import { AgentDot, HubLogo } from './ui/Icons';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  statuses: AgentSnapshot[];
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

export function Sidebar({
  activeTab,
  onSelectTab,
  statuses,
  runningCount,
  totalCostUsd,
  theme,
  onToggleTheme,
  isElectron,
}: SidebarProps) {
  return (
    <aside className="w-[216px] shrink-0 h-full bg-sidebar border-r border-line flex flex-col select-none">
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
          <div className="space-y-2">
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

      {/* Bottom meta bar: Lead cost & Theme toggle */}
      <div className="px-3 py-3 border-t border-line flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] text-ink-muted leading-none mb-1">Lead 累计费用</div>
          <div className="font-mono text-[12px] font-medium text-ink tabular-nums">
            {formatUsd(totalCostUsd)}
          </div>
        </div>
        <button
          onClick={onToggleTheme}
          title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
          className="w-7.5 h-7.5 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-hover transition-colors cursor-pointer"
        >
          {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        </button>
      </div>
    </aside>
  );
}
