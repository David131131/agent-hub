import type { AgentId, ChatMessage } from '../../shared/types.js';
import { mediaAgent, validateSelection, type Asset } from '../../../../src/core/mediaTypes.js';
import { isImageFailure } from '../../../../src/core/nativeMedia/messages.js';

// Direct creation has no Follow-up plan. Only restore an editable draft,
// never a submission or a previously approved recipient/credential.
export function imageDraftSource(messages: readonly ChatMessage[], enabled: readonly AgentId[]) {
  const issue = messages.at(-1), user = messages.at(-2);
  if (!issue?.isError || issue.role !== 'system' || !isImageFailure(issue.content) ||
      user?.role !== 'user' || !user.content.trim() || user.demandId !== issue.demandId ||
      (user.mediaMode !== 'codex-image' && user.mediaMode !== 'gemini-image')) return;
  const mode = user.mediaMode;
  const member = mediaAgent(mode, user.agent, enabled);
  if (!member || (user.agent && user.agent !== member)) return;
  // For older records an alias is ambiguous. Don't silently pick one.
  if (!user.agent && (enabled.filter(id => mediaAgent(mode,id,[id])===id).length!==1 ||
      (member !== 'codex' && member !== 'gemini'))) return;
  const files = user.files ?? [];
  if (files.some(f=>f.kind!=='image')) return;
  try { validateSelection(files,mode); } catch { return; }
  return {id:issue.id, text:user.content, mode, member, files};
}

export async function restoreImageDraft(
  source:NonNullable<ReturnType<typeof imageDraftSource>>,
  read:(file:Asset)=>Promise<File>, current:()=>boolean,
) {
  if (!current()) return;
  const files = await Promise.all(source.files.map(file=>read(file)));
  if (!current()) return;
  if (files.some((file,i)=>file.name!==source.files[i].name || file.size!==source.files[i].size))
    throw Error('Reference changed');
  validateSelection(files,source.mode);
  return {files, mode:source.mode, agent:source.member};
}
