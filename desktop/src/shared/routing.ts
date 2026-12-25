import { tr } from '../i18n/index.js';
import { schedule } from '../../../src/core/scheduling.js';
import type { Plan, PlannedTask, TaskType } from './types.js';

import { agentMeta, isAgentId, isProvider, type AgentId } from './types.js';
export { agentMeta };

// Only localize built-in labels. A user-defined alias may be identical to a UI string.
export function agentDisplay(id: AgentId) {
  const meta = agentMeta(id);
  return isProvider(id)
    ? { ...meta, name: tr(meta.name), shortName: tr(meta.shortName), provider: tr(meta.provider) }
    : meta;
}

export function agentShortName(agent: string) {
  return isAgentId(agent) ? agentMeta(agent).shortName : agent;
}

export const TASK_TYPE_LABELS: Record<TaskType, { label: string; desc: string }> = {
  backend: { get label() { return tr("后端"); }, get desc() { return tr("API、服务端逻辑、数据库"); } },
  frontend: { get label() { return tr("前端"); }, get desc() { return tr("页面、组件、状态与交互"); } },
  design: { get label() { return tr("设计"); }, get desc() { return tr("视觉规范、UI 与动效"); } },
  writing: { get label() { return tr("写作"); }, get desc() { return tr("文案、README、技术文档"); } },
  research: { get label() { return tr("调研"); }, get desc() { return tr("方案对比、资料整理"); } },
  data: { get label() { return tr("数据"); }, get desc() { return tr("数据清洗、分析与脚本"); } },
  devops: { get label() { return tr("运维"); }, get desc() { return tr("CI/CD、部署、环境配置"); } },
  testing: { get label() { return tr("测试"); }, get desc() { return tr("单元、集成与端到端测试"); } },
  general: { get label() { return tr("综合"); }, get desc() { return tr("跨领域或难以归类的任务"); } },
};

export { availableAgents as availableAgentSet, overrideFor, previewAssignments, type RoutingSignals } from '../../../src/core/router.js';

export function groupPlanWaves(plan: Plan): PlannedTask[][] {
  return schedule(plan, true).waves;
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
  if (min < 1) return tr("刚刚");
  if (min < 60) return tr("{0} 分钟前", min);
  const hr = Math.floor(min / 60);
  if (hr < 24) return tr("{0} 小时前", hr);
  const day = Math.floor(hr / 24);
  if (day < 7) return tr("{0} 天前", day);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
