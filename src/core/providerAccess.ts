import { agentMeta, providerId, type AgentId, type ProviderId } from './registry.js';
import type { AgentStatus } from './types.js';

// Installed by the desktop host only. A project file cannot override a machine preference.
// Read at dispatch time too: sessions and adapters outlive changes to the account page.
let policy: ((provider: ProviderId) => boolean) | undefined;
export function setProviderPolicy(check?: (provider: ProviderId) => boolean) {
  policy = check;
}
export function providerPaused(id: AgentId) {
  return policy?.(providerId(id)) ?? false;
}
export function requireConnection(id: AgentId) {
  if (providerPaused(id)) throw Error(agentMeta(providerId(id)).shortName + ' 已关闭，请在「模型与连接」中重新启用。');
}
export function pausedStatus(id: AgentId): AgentStatus {
  return { id, name: agentMeta(id).name, installed: false, auth: 'missing', detail: '已在「模型与连接」中关闭。' };
}
