// Shared by the renderer and the host. Only the host may resolve bytes or
// authorize a recipient. Never route an unsupported file to another member.
import { inputKind } from '../mediaTypes.js';
import { agentMeta, isAgentId, providerId, type AgentId } from '../registry.js';

export function acceptsReference(member: AgentId, name: string): boolean {
  if (!isAgentId(member) || typeof name !== 'string') return false;
  try {
    switch (inputKind(name)) {
      case 'text':
        return true;
      case 'image':
        return agentMeta(member).supportsImages;
      case 'document':
        if (/\.pdf$/i.test(name)) return providerId(member) === 'claude';
        return providerId(member) === 'gemini';
      case 'audio':
      case 'video':
        return providerId(member) === 'gemini';
    }
  } catch {
    return false;
  }
}
