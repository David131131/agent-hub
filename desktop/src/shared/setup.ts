import { isProvider, type AgentId, type AgentSnapshot, type ProviderId } from './types.js';

export const QUOTA_PROVIDERS_KEY = 'agent-hub-quota-providers';

// Older installations only recorded setup completion. Use confirmed logins for those users.
// An explicit empty list means the user connected only a local model or custom API.
export function readQuotaProviders(saved: string | null): ProviderId[] | undefined {
  if (saved === null) return undefined;
  try {
    const ids: unknown = JSON.parse(saved);
    return Array.isArray(ids) ? ids.filter(isProvider) : [];
  } catch {
    return [];
  }
}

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
// Only a test of this exact target can recommend it for a new project.
export function verifiedTarget(status: AgentSnapshot, id: AgentId, model?: string): boolean {
  return status.id === id && status.installed && status.auth === 'ok' &&
    status.pingPassed === true && status.pingTarget === id &&
    (model === undefined || status.pingModel === model);
}

export function setupStep(agent: AgentSnapshot | undefined, confirmed: boolean, passed: boolean) {
  if (!agent?.installed) return 0;
  if (agent.auth === 'missing' || (agent.auth !== 'ok' && !confirmed)) return 1;
  return passed ? 3 : 2;
}
