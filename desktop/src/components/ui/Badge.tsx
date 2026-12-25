import { tr } from '../../i18n/index.js';
import { agentMeta, TASK_TYPE_LABELS } from '../../shared/routing';
import type { AgentId, AuthState, LiveTaskStatus, TaskType } from '../../shared/types';
import { AgentDot } from './Icons';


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
  const { color, shortName } = agentMeta(agent);
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none tracking-[0.01em] whitespace-nowrap"
      style={{
        color: `var(--agent-${color}, var(--text-secondary))`,
        backgroundColor: subtle ? 'transparent' : `var(--agent-${color}-soft, var(--bg-hover))`,
        border: subtle ? `1px solid var(--border-subtle)` : '1px solid transparent',
      }}
    >
      <AgentDot agent={agent} size="xs" pulse={pulse} />
      {labelOverride ?? shortName}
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
    queued: { label: tr("待执行"), color: 'var(--text-muted)', bg: 'var(--bg-hover)' },
    running: { label: tr("执行中"), color: 'var(--status-active)', bg: 'var(--status-active-soft)', dotPulse: true },
    merging: { label: tr("待合并"), color: 'var(--status-warn)', bg: 'var(--status-warn-soft)' },
    done: { label: tr("已完成"), color: 'var(--status-ok)', bg: 'var(--status-ok-soft)' },
    failed: { label: tr("失败"), color: 'var(--status-err)', bg: 'var(--status-err-soft)' },
    skipped: { label: tr("已跳过"), color: 'var(--text-muted)', bg: 'var(--bg-hover)' },
    held: { label: tr("待处理"), color: 'var(--status-warn)', bg: 'var(--status-warn-soft)' },
    cancelled: { label: tr("已取消"), color: 'var(--text-muted)', bg: 'var(--bg-hover)' },
    'merge-failed': { label: tr("合并失败"), color: 'var(--status-warn)', bg: 'var(--status-warn-soft)' },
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
        {tr("未安装")}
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
        {tr("可用")}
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
        {tr("未登录")}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
      style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--status-warn)' }} />
      {tr("待验证")}
    </span>
  );
}
