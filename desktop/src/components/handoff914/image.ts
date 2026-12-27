import { inputKind, validateSelection } from '../../../../src/core/mediaTypes.js';
import type { ChatMessage } from '../../shared/types.js';
import { tr } from '../../i18n/index.js';

// No selection, confirmation or in-flight result is shared between proposals,
// even if a project has been replaced at the same path.
export function recoveryScope(message: ChatMessage) {
  const { pendingImage: plan, imageJob: job } = message;
  return JSON.stringify([message.id, message.timestamp, message.demandId,
    plan?.projectKey, plan?.conversationId, plan?.userId, plan?.binding,
    job?.agent, job?.status, job?.flow?.state, job?.flow?.recipients, job?.flow?.tasks,
    message.planDecision, message.coordinationId]);
}

export function canRecover(message: ChatMessage) {
  return message.imageJob?.flow?.state === 'waiting' && !message.plan && !message.coordinationId &&
    (!message.planDecision || message.planDecision === 'pending');
}

export function nextAction(message: ChatMessage) {
  switch (message.planDecision) {
    case 'cancelled': return tr("原计划已取消。");
    case 'revised': return tr("原计划已修改，请查看新计划。");
    case 'executed': return tr("请查看这份计划的执行结果。");
    case 'running': return tr("可在下方查看执行进度。");
  }
  if (message.coordinationId) return tr("可在下方查看分工记录。");
  if (message.imageJob?.flow?.state === 'waiting') return tr("开发尚未开始。");
  return message.plan ? tr("请核对下方分工，确认后再开始。") : tr("请核对原计划的状态。");
}

// Preview and confirm the same local bytes. The host independently checks
// the proposal, image and recipients before attaching anything to a plan.
export async function recoveryImage(file: File) {
  if (!Number.isSafeInteger(file.size) || inputKind(file.name) !== 'image') throw Error();
  validateSelection([file], 'chat');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size) throw Error();
  const type = imageType(file.name, bytes);
  if (!type) throw Error();
  return new File([bytes], file.name, { type, lastModified:file.lastModified });
}

function imageType(name: string, data: Uint8Array) {
  const ext = name.split('.').at(-1)!.toLowerCase();
  const matches = (signature: number[], start = 0) => signature.every((b,i) => data[start+i] === b);
  if (ext === 'png' && matches([137,80,78,71,13,10,26,10])) return 'image/png';
  if ((ext === 'jpg' || ext === 'jpeg') && matches([255,216,255])) return 'image/jpeg';
  if (ext === 'webp' && matches([82,73,70,70]) && matches([87,69,66,80],8)) return 'image/webp';
}
