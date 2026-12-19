import type { HubConfig } from './config.js';
import type { AgentId, AgentStatus, PlannedTask } from './types.js';

export interface Assignment {
  agent: AgentId;
  /** Why this agent: "routing", "lead", or a fallback note. */
  reason: string;
}

/** Agents that can take work: installed and not known to be signed out. */
export function availableAgents(statuses: AgentStatus[]): Set<AgentId> {
  return new Set(statuses.filter((s) => s.installed && s.auth !== 'missing').map((s) => s.id));
}

export function assignAgent(task: PlannedTask, config: HubConfig, available: Set<AgentId>): Assignment {
  const fromTable = config.routing[task.type];
  const preferred: AgentId =
    (config.trustLeadAgentChoice && task.agent) || fromTable || task.agent || 'claude';
  const reason = config.trustLeadAgentChoice && task.agent ? 'lead' : fromTable ? 'routing' : 'lead';

  if (available.has(preferred)) return { agent: preferred, reason };
  const fallback = config.fallbackOrder.find((a) => available.has(a));
  if (!fallback) throw new Error('没有可用的 agent：请先运行 `agent-hub doctor` 检查安装和登录。');
  return { agent: fallback, reason: `${preferred} 不可用，改派给 ${fallback}` };
}
