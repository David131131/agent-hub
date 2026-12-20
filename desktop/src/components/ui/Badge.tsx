import { TASK_TYPE_LABELS } from '../../shared/routing';
import type { AgentId, AuthState, LiveTaskStatus, TaskType } from '../../shared/types';
import { AgentDot } from './Icons';

const AGENT_STYLE: Record<AgentId, { color: string; bg: string; label: string }> = {
  claude: { color: 'var(--agent-claude)', bg: 'var(--agent-claude-soft)', label: 'Claude' },
  codex: { color: 'var(--agent-codex)', bg: 'var(--agent-codex-soft)', label: 'Codex' },
  gemini: { color: 'var(--agent-gemini)', bg: 'var(--agent-gemini-soft)', label: 'Gemini' },
};

export function AgentBadge({
  agent,
  subtle = false,
  pulse = false,
  labelOverride,
}: {
  agent: AgentId;
  subtle?: boolean;
  pulse?: boolean;
  labelOverride?: string;
}) {
  const s = AGENT_STYLE[agent];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none tracking-[0.01em] whitespace-nowrap"
      style={{
        color: s.color,
        backgroundColor: subtle ? 'transparent' : s.bg,
        border: subtle ? `1px solid var(--border-subtle)` : '1px solid transparent',
      }}
    >
      <AgentDot agent={agent} size="xs" pulse={pulse} />
      {labelOverride ?? s.label}
    </span>
  );
}

export function TaskTypeBadge({ type }: { type: TaskType }) {
  const info = TASK_TYPE_LABELS[type];
  return (
    <span
      className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium text-ink-muted bg-hover whitespace-nowrap"
      title={`${type} · ${info.desc}`}
    >
      {info.label}
    </span>
  );
}

export function TaskStatusPill({ status }: { status: LiveTaskStatus }) {
  const map: Record<LiveTaskStatus, { label: string; color: string; bg: string; dotPulse?: boolean }> = {
    queued: { label: '待执行', color: 'var(--text-muted)', bg: 'var(--bg-hover)' },
    running: { label: '执行中', color: 'var(--status-active)', bg: 'var(--status-active-soft)', dotPulse: true },
    merging: { label: '待合并', color: 'var(--status-warn)', bg: 'var(--status-warn-soft)' },
    done: { label: '已完成', color: 'var(--status-ok)', bg: 'var(--status-ok-soft)' },
    failed: { label: '失败', color: 'var(--status-err)', bg: 'var(--status-err-soft)' },
    skipped: { label: '已跳过', color: 'var(--text-muted)', bg: 'var(--bg-hover)' },
    held: { label: '待处理', color: 'var(--status-warn)', bg: 'var(--status-warn-soft)' },
    cancelled: { label: '已取消', color: 'var(--text-muted)', bg: 'var(--bg-hover)' },
    'merge-failed': { label: '合并失败', color: 'var(--status-warn)', bg: 'var(--status-warn-soft)' },
  };
  const cfg = map[status];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap"
      style={{ color: cfg.color, backgroundColor: cfg.bg }}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${cfg.dotPulse ? 'animate-pulse-dot' : ''}`}
        style={{ backgroundColor: cfg.color }}
      />
      {cfg.label}
    </span>
  );
}

export function AuthStatusPill({ installed, auth }: { installed: boolean; auth: AuthState }) {
  if (!installed) {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
        style={{ color: 'var(--status-err)', backgroundColor: 'var(--status-err-soft)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--status-err)' }} />
        未安装
      </span>
    );
  }
  if (auth === 'ok') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
        style={{ color: 'var(--status-ok)', backgroundColor: 'var(--status-ok-soft)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--status-ok)' }} />
        可用
      </span>
    );
  }
  if (auth === 'missing') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
        style={{ color: 'var(--status-err)', backgroundColor: 'var(--status-err-soft)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--status-err)' }} />
        未登录
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
      style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--status-warn)' }} />
      待验证
    </span>
  );
}
