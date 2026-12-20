import type { AgentId, AgentQuota, WorkspaceState } from './types.js';

export function workingCount(sessions: Record<string, WorkspaceState>, agent: AgentId) {
  return Object.values(sessions).reduce((n, s) => {
    if (s.activity === 'idle') return n;
    if (s.activity === 'meeting') {
      const live = s.messages.at(-1)?.meetingLive;
      if (live && !live.synthesizing) return n + Number(live.speaking.includes(agent));
      if (live) return n + Number(live.participants[0] === agent);
    }
    if (s.activity === 'running') {
      const jobs = s.liveTasks.filter((t) => t.agent === agent && (t.status === 'running' || t.status === 'merging'));
      return n + Math.max(jobs.length, Number(s.activeAgent === agent));
    }
    return n + Number(s.activeAgent === agent);
  }, 0);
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
