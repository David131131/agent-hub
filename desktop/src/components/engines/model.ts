import { agentMeta, isAgentId, providerId, supportsRole, type AgentId, type TeamSettings } from '../../shared/types.js';

export type EngineInfo = {
  kind: 'native' | 'reserved' | 'candidate' | 'hub' | 'readonly';
  model?: string;
  reason?: string;
};
export type EngineMap = Partial<Record<AgentId, EngineInfo>>;
export type ChangeEngine = (agent: AgentId, enabled: boolean) => Promise<void>;

// Unlike connection status, a grant never falls back to the provider or a sibling.
export function memberEngine(id: AgentId, engines?: EngineMap): EngineInfo {
  const provider = providerId(id);
  const entry = engines?.[id];
  if (isAgentId(id) && (provider === 'ollama' || provider === 'lmstudio' || provider === 'compatible')) {
    if (entry?.kind === 'candidate' || entry?.kind === 'hub' || entry?.kind === 'readonly') return entry;
    return { kind: 'readonly', reason: entry?.reason, model: entry?.model };
  }
  const kind = agentMeta(id).cli ? 'native' : 'reserved';
  // Kimi uses its native CLI but is reserved for read-only work.
  if (provider === 'kimi' && entry?.kind === 'reserved') return { ...entry, kind: 'native' };
  return entry?.kind === kind ? entry : { kind };
}

export function canExecute(id: AgentId, engines?: EngineMap) {
  const engine = memberEngine(id, engines);
  return engine.kind === 'hub' || (engine.kind === 'native' && supportsRole(id, 'worker'));
}

export function engineAction(id: AgentId, saved: TeamSettings, engines?: EngineMap) {
  if (!saved.enabledAgents.includes(id)) return;
  const kind = memberEngine(id, engines).kind;
  if (kind === 'candidate') return 'enable';
  if (kind === 'hub') return 'revoke';
}

// Empty maps may be created when a checkbox is toggled off and back on.
// Keep the member order significant, but compare routing and model maps by key.
export function teamSignature(team: TeamSettings) {
  const agents = team.agents ?? {};
  const routing = team.routing ?? {};
  return JSON.stringify([
    team.enabledAgents, team.lead, team.reviewer, team.review, team.concurrency, team.parallelWorkers, team.compactContext,
    Object.keys(agents).sort().map(key => {
      const settings = agents[key as AgentId];
      return [key, settings?.model, settings?.effort];
    }),
    Object.entries(routing).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}
