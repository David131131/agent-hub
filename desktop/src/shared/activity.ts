import { AGENT_IDS, isProvider, providerId } from './types.js';
import type { AgentId, AgentQuota, AgentStatus, ProviderId, WorkspaceState } from './types.js';

export function workingCount(sessions: Record<string, WorkspaceState>, agent: AgentId) {
  const matches = (id?: AgentId) => id === agent || (!!id && isProvider(agent) && providerId(id) === agent);
  return Object.values(sessions).reduce((n, s) => {
    if (s.activity === 'idle') return n;
    if (s.activity === 'meeting') {
      const live = s.messages.at(-1)?.meetingLive;
      if (live && !live.synthesizing) return n + live.speaking.filter(matches).length;
      if (live) return n + Number(matches(live.participants[0]));
    }
    if (s.activity === 'running') {
      const jobs = s.liveTasks.filter(
        (t) =>
          !s.requests?.some((r) => r.participants.some((p) => p.taskId === t.task.id)) &&
          matches(t.agent) &&
          (t.status === 'running' || t.status === 'merging'),
      );
      return n + Math.max(jobs.length, Number(matches(s.activeAgent)));
    }
    return n + Number(!s.requests?.length && matches(s.activeAgent));
  }, 0);
}

/** A team's named members share one subscription per connected provider. */
export function connectedQuotaProviders(
  statuses: readonly Pick<AgentStatus, 'id' | 'installed' | 'auth'>[],
  bound?: readonly ProviderId[],
  enabled?: readonly AgentId[],
): ProviderId[] {
  const team = enabled && new Set(enabled.map(providerId));
  return AGENT_IDS.filter((id) => {
    if ((team && !team.has(id)) || (bound && !bound.includes(id))) return false;
    const account = statuses.find((s) => s.id === id) ?? statuses.find((s) => providerId(s.id) === id);
    return account?.installed && account.auth === 'ok';
  });
}

export function connectedQuotas(
  statuses: readonly Pick<AgentStatus, 'id' | 'installed' | 'auth'>[],
  quotas: readonly AgentQuota[],
  bound?: readonly ProviderId[],
  enabled?: readonly AgentId[],
): AgentQuota[] {
  return connectedQuotaProviders(statuses, bound, enabled).flatMap((id) => {
    // Keep temporary errors and consent notices for connected accounts, never unsupported placeholders.
    const quota = quotas.find((q) => q.id === id && q.supported);
    return quota ? [quota] : [];
  });
}

export function quotaPercent(fraction: number) {
  return Number.isFinite(fraction) ? Math.round(Math.max(0, Math.min(1, fraction)) * 100) : undefined;
}

// The first exhausted window limits availability. Never present missing readings as 0%.
export function lowestQuota(quota?: AgentQuota) {
  if (!quota?.available) return undefined;
  const readings = quota.buckets.map((b) => quotaPercent(b.remainingFraction)).filter((n) => n !== undefined);
  return readings.length ? Math.min(...readings) : undefined;
}
