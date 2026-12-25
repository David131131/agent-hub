import { canWork, canHostHub, agentMeta, memberOrder, providerId, supportsRole } from './registry.js';
import { providerPaused } from './providerAccess.js';
import type { HubConfig } from './config.js';
import type { AgentId, AgentStatus, PlannedTask, TaskType } from './types.js';

export interface Assignment {
  agent: AgentId;
  reason: string;
  noneAvailable?: boolean;
}

export type AgentNumbers = Partial<Record<AgentId, number>>;
export interface TaskHistory { ok: number; total: number; medianMs?: number }
export interface RoutingSignals {
  /** Advisory preview only. The desktop checks again before execution. */
  isolation?: import('./executor.js').IsolationMode;
  /** Percent left in the most constrained known window. Missing is unknown. */
  remaining?: AgentNumbers;
  active?: AgentNumbers;
  /** Estimated slots for the next run. In-place execution is always sequential. */
  slotLimit?: number;
  snapshotAvailable?: boolean;
  sameModel?: boolean;
  history?: Partial<Record<TaskType, Partial<Record<AgentId, TaskHistory>>>>;
}

export function availableAgents(statuses: Pick<AgentStatus, 'installed' | 'auth' | 'id'>[]): Set<AgentId> {
  return new Set(statuses.filter((s) => s.installed && s.auth !== 'missing' && !providerPaused(s.id)).map((s) => s.id));
}

export function overrideFor(overrides: Record<string, AgentId> | undefined, id: string) {
  return overrides && Object.hasOwn(overrides, id) ? overrides[id] : undefined;
}

/** Pure decision shared by desktop, CLI, and worker dispatch. Ties keep the configured order. */
export function chooseAgent(
  task: PlannedTask,
  config: HubConfig,
  available: Set<AgentId>,
  signals: RoutingSignals = {},
  manual?: AgentId,
): Assignment {
  const lead = (config.trustLeadAgentChoice || (config.parallelWorkers && signals.sameModel)) && task.agent;
  const light =
    config.workMode === 'economy' &&
    !task.dependsOn.length &&
    (task.type === 'writing' || task.type === 'general' || task.type === 'data') &&
    task.instructions.length <= 500 &&
    config.lightAgent;
  const preferred = manual || light || lead || config.routing[task.type] || task.agent || config.lead;
  const { enabled, balanceLoad, useHistory, reservePercent } = config.smartRouting;
  const remaining = enabled ? signals.remaining : undefined;
  const stats = enabled && useHistory ? signals.history?.[task.type] : undefined;
  const load = (id: AgentId) => signals.active?.[id] ?? 0;
  const quota = (id: AgentId) => remaining?.[providerId(id)] ?? remaining?.[id];
  const low = (id: AgentId) => (quota(id) ?? Infinity) <= reservePercent;
  const unreliable = (id: AgentId) => {
    const s = stats?.[id];
    return s && s.total >= 3 && s.ok * 2 < s.total;
  };
  const percent = (id: AgentId) => {
    const value = quota(id);
    if (value === undefined) return `${agentMeta(id).shortName} 额度未知`;
    const amount = value > 0 && value < 1 ? '不足 1%' : `${Math.round(value)}%`;
    return `${agentMeta(id).shortName} 额度剩余 ${amount}`;
  };
  const history = (id: AgentId) => `同类任务近期成功 ${stats![id]!.ok}/${stats![id]!.total}`;
  // A named member can stand in for its disabled base provider.
  const order = manual ? [manual] : memberOrder([preferred, ...config.fallbackOrder], config.enabledAgents);
  // Do not replace a native assignment with a Hub worker because of a quota,
  // load or availability signal. Mixed teams opt in via manual/default routing.
  const nativeTeam = config.enabledAgents.some(id => supportsRole(id, 'worker'));
  const hubChoice = manual ?? config.routing[task.type];
  const designated = hubChoice && config.hubWorkers?.includes(hubChoice) ? hubChoice : undefined;
  const installed = order.filter(id => {
    if (!available.has(id) || !config.enabledAgents.includes(id) || !canWork(config, id)) return false;
    if (manual) return true;
    if (designated) return id === designated;
    return !nativeTeam || !canHostHub(id);
  });
  let candidates = installed.filter((id) => quota(id) !== 0);
  if (!candidates.length) {
    const reason = manual
      ? `指定的 ${agentMeta(manual).shortName}${installed.length ? ' 额度已用完' : ' 不可用'}，请重新选择`
      : installed.length
        ? '可选 Agent 额度均已用完，请等待重置'
        : '没有可用的 Agent，请检查安装和登录状态';
    return { agent: preferred, reason, noneAvailable: true };
  }

  const reasons: string[] = [];
  if (!available.has(preferred)) reasons.push(`${agentMeta(preferred).shortName} 不可用`);
  else if (quota(preferred) === 0) reasons.push(`${agentMeta(preferred).shortName} 额度已用完`);

  if (enabled && !manual) {
    // A missing reading must not, by itself, displace a positive preferred agent.
    const healthy = candidates.filter((id) => quota(id) !== undefined && !low(id));
    if (healthy.length) {
      if (low(candidates[0])) reasons.push(`${percent(candidates[0])}，已到保留线`);
      candidates = low(preferred) || low(candidates[0]) ? healthy : candidates.filter((id) => !low(id));
    }
    const reliable = candidates.filter((id) => !unreliable(id));
    if (reliable.length) {
      if (unreliable(candidates[0])) reasons.push(`${agentMeta(candidates[0]).shortName} ${history(candidates[0])}`);
      candidates = reliable;
    }
    // Explicit model assignments and matching lead suggestions can share a provider.
    // Keep ordinary cross-project load balancing when the plan has no such preference.
    if (balanceLoad && !(config.parallelWorkers && signals.sameModel && task.agent === candidates[0])) {
      const min = Math.min(...candidates.map(load));
      if (load(candidates[0]) > min)
        reasons.push(`${agentMeta(candidates[0]).shortName} 正在执行 ${load(candidates[0])} 项任务`);
      candidates = candidates.filter((id) => load(id) === min);
    }

    // Require comparable reliability, quota and a substantial advantage. Never undo a
    // deliberate model choice just because another member was faster in the past.
    const first = candidates[0];
    const base = stats?.[first];
    if (!lead && !light && base?.medianMs && base.ok >= 3) {
      let best = first;
      let fastest = base.medianMs;
      for (const id of candidates.slice(1)) {
        const sample = stats?.[id];
        if (!sample?.medianMs || sample.ok < 3 || sample.ok * base.total < base.ok * sample.total) continue;
        if (low(id) || (quota(first) !== undefined && quota(id) === undefined)) continue;
        if (sample.medianMs < fastest && sample.medianMs <= base.medianMs * 0.7) {
          best = id;
          fastest = sample.medianMs;
        }
      }
      if (best !== first) {
        const time = (ms: number) => ms >= 1000 ? (ms / 1000).toFixed(1) + ' 秒' : ms + ' 毫秒';
        reasons.push('同类成功任务耗时中位数 ' + agentMeta(best).shortName + ' ' + time(fastest) + '，' +
          agentMeta(first).shortName + ' ' + time(base.medianMs));
        candidates = [best];
      }
    }
  }

  const agent = candidates[0];
  if (canHostHub(agent)) reasons.push('Hub Agent · 隔离执行');
  if (config.parallelWorkers && load(agent) > 0) reasons.push('同模型独立子任务');
  if (agent !== preferred) reasons.push(`改派给 ${agentMeta(agent).shortName}`);
  else
    reasons.push(
      manual
        ? '本次手动指定'
        : light
          ? '节省模式优先成员'
          : lead || !config.routing[task.type]
            ? '按 Lead 建议'
            : '按任务类型分配',
    );
  if (enabled) reasons.push(percent(agent));
  if ((stats?.[agent]?.total ?? 0) >= 3) reasons.push(history(agent));
  return { agent, reason: reasons.join(' · ') };
}

export function assignAgent(
  task: PlannedTask,
  config: HubConfig,
  available: Set<AgentId>,
  signals?: RoutingSignals,
  manual?: AgentId,
): Assignment {
  const choice = chooseAgent(task, config, available, signals, manual);
  if (choice.noneAvailable) throw new Error(choice.reason);
  return choice;
}

export function sameModel(wave: PlannedTask[], task: PlannedTask) {
  return !!task.agent && wave.some((peer) => peer.id !== task.id && peer.agent === task.agent);
}

/**
 * A named proposal in the desktop coordinator must be shown verbatim,
 * even when automatic routing would normally choose someone else.
 * Not a grant: the coordinator verifies the exact selected account again.
 */
export function proposalAssignments(
  tasks: readonly PlannedTask[], overrides?: Record<string, AgentId>,
): Record<string, AgentId> {
  const selected: Record<string, AgentId> = Object.create(null);
  for (const task of tasks) {
    const agent = overrideFor(overrides, task.id) ?? task.agent;
    if (agent) selected[task.id] = agent;
  }
  return selected;
}

/** Estimate simultaneous slots, resetting the simulated load between dependency waves. */
export function previewAssignments(
  waves: PlannedTask[][],
  config: HubConfig,
  available: Set<AgentId>,
  signals: RoutingSignals = {},
  overrides?: Record<string, AgentId>,
  limit = signals.slotLimit ?? config.concurrency,
) {
  const assignments = new Map<string, Assignment>();
  for (const wave of waves) {
    let active: AgentNumbers = {};
    for (const [index, task] of wave.entries()) {
      if (index % limit === 0) active = { ...signals.active };
      const choice = chooseAgent(
        task,
        config,
        available,
        { ...signals, active, sameModel: sameModel(wave, task) },
        overrideFor(overrides, task.id),
      );
      assignments.set(task.id, choice);
      if (!choice.noneAvailable) active[choice.agent] = (active[choice.agent] ?? 0) + 1;
    }
  }
  return assignments;
}
