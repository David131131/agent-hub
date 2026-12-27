// Shared by the renderer and the host. Only the host may resolve bytes or
// authorize a recipient. Never route an unsupported file to another member.
import { inputKind } from '../mediaTypes.js';
import { agentMeta, isAgentId, memberForProvider, providerId, type AgentId } from '../registry.js';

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

/** Chat explicitly identifies each auxiliary reader. Work and consultation
 * attachments never use this path and only go to their selected member. */
export function chatRecipients(lead: AgentId, enabled: readonly AgentId[], files: readonly {name:string}[]): AgentId[] {
  const recipients = new Set<AgentId>([lead]);
  for (const file of files) {
    if (acceptsReference(lead, file.name)) continue;
    const kind = inputKind(file.name);
    if (kind === 'image' || kind === 'text') continue;
    const reader = /\.pdf$/i.test(file.name) ? 'claude' : 'gemini';
    recipients.add(memberForProvider(enabled, reader) ?? reader);
  }
  return [...recipients];
}

/** Native workers can copy an opaque selected file using their normal file
 * tools. This never implies that the model can see/hear its contents. */
export function resourceOnly(member: AgentId, name: string): boolean {
  if (!isAgentId(member) || !['codex','claude','gemini','dsh'].includes(providerId(member))) return false;
  try { return inputKind(name) !== 'text' && !acceptsReference(member,name); }
  catch { return false; }
}
