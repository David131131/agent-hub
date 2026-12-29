import { tr } from '../../i18n/index.js';
import type { Delivery } from '../../shared/types.js';
import type { HubClient } from '../../shared/client.js';
import type { ArtifactRef } from '../../shared/artifacts.js';
import { sameArtifact, sameDelivery } from '../deliverables/highlights.js';
import { confirmedDelivery, type Inspection } from './model.js';
import { eligibleForReview, sensitiveReviewText } from '../workSessions/recovery.js';

export const checkOutputLimit = 1600;
export function checkExcerpt(detail?:string) {
  if (!detail?.trim() || sensitiveReviewText(detail)) return;
  return detail.length <= checkOutputLimit ? detail : detail.slice(0, checkOutputLimit).replace(/[\ud800-\udbff]$/, '') + '\n' + tr("（仅附开头部分）");
}

// The same commit can have several independent verification records. A
// successful check from a later run cannot validate material from this run.
export async function verifyDraftVersion(
  client: Pick<HubClient,'getRunDetail'|'workSessions'|'listArtifacts'>, target:Inspection,
  delivery?: Delivery, projectKey?:string, artifact?:ArtifactRef,
) {
  const stale = () => Error(tr("版本或检查记录已变更。请重新选择材料，原草稿未变。"));
  if (artifact) {
    if (!client.listArtifacts || !artifact.revision || artifact.dir!==target.dir || artifact.runId!==target.runId)
      throw stale();
    const current = await client.listArtifacts({
      dir:target.dir,runId:target.runId,...(target.kind==='lead' && {conversationId:target.id}),
    });
    if (!sameDelivery(current,delivery) || !current.items.some(item=>item.availability==='available' && sameArtifact(item,artifact))) throw stale();
  }
  if (!target.runId) return;
  const d = confirmedDelivery(target, await client.getRunDetail(target.runId));
  const checks=d?.verification.checks ?? [];
  const original=delivery?.verification.checks ?? [];
  if (!delivery || !d || d.outcome !== delivery.outcome || d.published !== delivery.published ||
      d.comparison?.head !== delivery.comparison?.head || d.comparison?.base !== delivery.comparison?.base ||
      d.verification.status !== delivery.verification.status ||
      checks.length !== original.length ||
      checks.some((item,index) => {
        const old = original[index];
        return item.state !== old.state || item.name !== old.name || item.detail !== old.detail;
      })) throw stale();
  if (target.kind !== 'work') return;
  if (target.group || !target.head || d.outcome !== 'pending' || d.published || target.runId !== target.candidateId)
    throw stale();
  if (!client.workSessions || !projectKey) throw stale();
  const state = await client.workSessions(target.dir, {
    type:'pinReview', projectKey, id:target.id, candidateId:target.runId, head:target.head,
  });
  const session = state.sessions.find(s=>s.id===target.id);
  const round = session?.rounds.at(-1);
  if (state.projectKey !== projectKey || !session || !round || round.id !== target.runId ||
      round.head !== target.head || !eligibleForReview(session,round) ||
      !state.members.some(m=>m.id===session.member.id && m.fingerprint===session.member.fingerprint && !m.blocked))
    throw stale();
}
