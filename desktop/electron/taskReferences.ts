import { validateSelection, type Upload } from '../../src/core/mediaTypes.js';
import { acceptsReference } from '../../src/core/references/capabilities.js';
import { agentMeta, providerId, type AgentId } from '../../src/core/registry.js';
import { tr } from '../src/i18n/index.js';
import type { ChatMessage, WorkspaceState } from '../src/shared/types.js';
import type { ReferencePin } from '../src/shared/references.js';
import type { CoordinationGrant } from '../src/shared/coordination.js';
import { referencePin } from './referenceCommands.js';
import { resolveSealedChatFiles } from './referenceLibrary/index.js';

const stale = () => Error(tr('本轮素材已变化，请重新选择并确认。'));

/** The renderer never supplies references for a Lead plan. Link each pin to
 * the *same* user request or its generated image, not just any chat asset. */
export function boundReferences(state: Pick<WorkspaceState, 'conversationId'|'messages'>, message?: ChatMessage): ReferencePin[] {
  if (!message?.references?.length) return [];
  const index = state.messages.indexOf(message);
  const origin = state.messages.slice(0, index).reverse().find(m => m.role === 'user');
  if (index < 1 || message.role !== 'lead' || !message.plan || !message.demandId ||
      !origin || origin.demandId !== message.demandId) throw stale();
  const allowed = [...(origin.files ?? [])];
  if ((message.imageJob?.status === 'generated' || message.imageJob?.flow?.state === 'recovered') &&
      message.artifact?.kind === 'image') allowed.push(message.artifact);
  const pins = message.references.map(p => referencePin.parse(p));
  if (new Set(pins.map(p => p.id)).size !== pins.length || pins.some(p =>
      p.scope !== 'chat' || p.conversationId !== state.conversationId ||
      !allowed.some(a => a.id === p.id && a.kind === p.kind && a.name === p.name && a.size === p.size))) throw stale();
  validateSelection(pins, 'chat');
  return pins;
}

// Avoid changing the authorization digest for existing grants.
export const referenceBinding = (state: Pick<WorkspaceState, 'conversationId'|'messages'>, m: ChatMessage) =>
  m.references?.length ? [boundReferences(state, m)] : [];

export function referenceLine(member: AgentId, refs: ReferencePin[]) {
  const accepted = refs.filter(r => acceptsReference(member, r.name));
  const omitted = refs.filter(r => !acceptsReference(member, r.name));
  return agentMeta(member).name + ' · ' + (accepted.length
    ? accepted.map(r => r.name).join(' / ') : tr('仅任务文字')) +
    (omitted.length ? '\n' + tr('未转交的格式') + ' · ' + omitted.map(r => r.name).join(' / ') : '');
}

function recipients(grant: CoordinationGrant) {
  return new Set([...grant.tasks.map(t => t.member), ...(grant.backupMembers ?? []).map(m => m.id)]);
}

export function approvalReferences(grant: CoordinationGrant, refs: ReferencePin[], copyFor?: AgentId) {
  if (!refs.length) return '';
  return [tr('以下参考原件可发送给本次任务及授权交接的成员。'),
    ...[...recipients(grant)].map(member => member===copyFor ?
      [agentMeta(member).name+' · '+refs[0].name, tr('仅作资源文件，可复制到开发副本，不按多模态输入解析。'),
        ...(refs.length>1 ? [referenceLine(member,refs.slice(1))] : [])].join('\n') :
      referenceLine(member, refs)), ''].join('\n\n');
}

export async function readForTask(dir: string, projectKey: string, refs: ReferencePin[], member: AgentId, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const selected = refs.filter(r => acceptsReference(member, r.name));
  if (!selected.length) return [];
  const files = await resolveSealedChatFiles(dir, projectKey, selected[0].conversationId!, selected);
  signal?.throwIfAborted();
  return files;
}

export function referenceDispatch(dir: string, grant: CoordinationGrant, refs: ReferencePin[], copyFor?: AgentId) {
  if (!refs.length) return;
  const authorized = recipients(grant);
  return (member: AgentId, signal: AbortSignal): Promise<Upload[]> => {
    if (!authorized.has(member)) throw stale();
    // Only the generated (or explicitly restored) image can be a file
    // resource. Never convert the user's other originals to opaque inputs.
    if (member===copyFor) {
      if (providerId(member)!=='dsh' || refs[0].kind!=='image' || grant.tasks.length!==1 ||
          grant.tasks[0].member!==member || grant.backupMembers?.length) throw stale();
      signal.throwIfAborted();
      return resolveSealedChatFiles(dir,grant.projectKey,grant.conversationId,
        [refs[0],...refs.slice(1).filter(r=>acceptsReference(member,r.name))]);
    }
    return readForTask(dir, grant.projectKey, refs, member, signal);
  };
}
