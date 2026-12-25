import {
  isProvider, providerId, supportsRole, type AgentId, type AgentSnapshot, type ConfigSnapshot, type HubConfig,
} from './types.js';

export interface ImportChoice {
  from: AgentId;
  lead: AgentId;
}

export function importLeads(config: HubConfig | undefined, accounts: AgentSnapshot[]) {
  const paused = (id: AgentId) => accounts.some(a => a.disabled && providerId(a.id) === providerId(id));
  if (!config || !paused(config.lead) || config.workMode === 'local-only') return [];
  // Never enable a new member or borrow another named member's successful check.
  return config.enabledAgents.filter(id => isProvider(id) && supportsRole(id, 'lead') && !paused(id)
    && accounts.some(a => a.id === id && a.installed && a.auth === 'ok'));
}

export function canApplyImportChoice(config: ConfigSnapshot, accounts: AgentSnapshot[], choice: ImportChoice) {
  return !config.team && !config.projectRaw && config.effective.lead === choice.from &&
    config.globalEffective.lead === choice.from && importLeads(config.effective, accounts).includes(choice.lead);
}
