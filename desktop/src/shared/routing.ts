import type { AgentId, AgentStatus, HubConfig, Plan, PlannedTask, TaskType } from './types.js';

export interface AgentMeta {
  id: AgentId;
  name: string;
  shortName: string;
  role: string;
  provider: string;
  cli: string;
}

export const AGENT_META: Record<AgentId, AgentMeta> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    shortName: 'Claude',
    role: 'Lead · 前端 / 设计 / 综合',
    provider: 'Anthropic',
    cli: 'claude',
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    shortName: 'Codex',
    role: '后端 / API / 测试 / 数据',
    provider: 'OpenAI',
    cli: 'codex',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini (Antigravity)',
    shortName: 'Gemini',
    role: '全栈实现 / 数据调研 / 总结',
    provider: 'Google',
    cli: 'agy',
  },
};

export const TASK_TYPE_LABELS: Record<TaskType, { label: string; desc: string }> = {
  backend: { label: '后端', desc: 'API、服务端逻辑、数据库' },
  frontend: { label: '前端', desc: '页面、组件、状态与交互' },
  design: { label: '设计', desc: '视觉规范、UI 与动效' },
  writing: { label: '写作', desc: '文案、README、技术文档' },
  research: { label: '调研', desc: '方案对比、资料整理' },
  data: { label: '数据', desc: '数据清洗、分析与脚本' },
  devops: { label: '运维', desc: 'CI/CD、部署、环境配置' },
  testing: { label: '测试', desc: '单元、集成与端到端测试' },
  general: { label: '综合', desc: '跨领域或难以归类的任务' },
};

export function availableAgentSet(statuses: Pick<AgentStatus, 'id' | 'installed' | 'auth'>[]): Set<AgentId> {
  return new Set(statuses.filter((s) => s.installed && s.auth !== 'missing').map((s) => s.id));
}

export function assignAgentPreview(
  task: PlannedTask,
  config: HubConfig,
  available: Set<AgentId>,
): { agent: AgentId; reason: string; isFallback: boolean; noneAvailable?: boolean } {
  const fromTable = config.routing[task.type];
  const preferred: AgentId =
    (config.trustLeadAgentChoice && task.agent) || fromTable || task.agent || 'claude';
  const reason = config.trustLeadAgentChoice && task.agent ? 'lead' : fromTable ? 'routing' : 'lead';

  if (available.has(preferred)) {
    return { agent: preferred, reason, isFallback: false };
  }
  const fallback = config.fallbackOrder.find((a) => available.has(a));
  if (!fallback) {
    return { agent: preferred, reason: '无可用 agent', isFallback: true, noneAvailable: true };
  }
  return { agent: fallback, reason: `${preferred} 不可用，改派给 ${fallback}`, isFallback: true };
}

export function groupPlanWaves(plan: Plan): PlannedTask[][] {
  const remaining = new Map(plan.tasks.map((t) => [t.id, t]));
  const done = new Set<string>();
  const waves: PlannedTask[][] = [];
  while (remaining.size) {
    const wave = [...remaining.values()].filter((t) => t.dependsOn.every((d) => done.has(d)));
    if (!wave.length) {
      waves.push([...remaining.values()]);
      break;
    }
    for (const t of wave) remaining.delete(t.id);
    for (const t of wave) done.add(t.id);
    waves.push(wave);
  }
  return waves;
}

export function formatDuration(ms?: number): string {
  if (ms === undefined) return '—';
  if (ms < 1000) return `${ms}ms`;
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

export function formatUsd(cost?: number): string {
  if (cost === undefined) return '$0.0000';
  return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(3)}`;
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} 天前`;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
