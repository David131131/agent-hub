import type { AgentId, AgentSnapshot } from './types.js';

export function needsSetup(saved: string | null, hasProjects: boolean) {
  return saved === 'pending' || (!hasProjects && saved !== 'done');
}
export function setupAgent(enabled: readonly AgentId[], statuses: AgentSnapshot[], preferred: AgentId) {
  const rank = (id: AgentId) => {
    const s = statuses.find((a) => a.id === id);
    return !s?.installed ? 0 : s.auth === 'ok' ? 3 : s.auth === 'unknown' ? 2 : 1;
  };
  const best = enabled.includes(preferred) ? preferred : enabled[0];
  return best && enabled.reduce((a, b) => (rank(b) > rank(a) ? b : a), best);
}
export function setupStep(agent: AgentSnapshot | undefined, confirmed: boolean, passed: boolean) {
  if (!agent?.installed) return 0;
  if (agent.auth === 'missing' || (agent.auth !== 'ok' && !confirmed)) return 1;
  return passed ? 3 : 2;
}
