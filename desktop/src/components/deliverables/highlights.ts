import type { ArtifactCollection, ArtifactQuery, ArtifactRef } from '../../shared/artifacts.js';
import { previewRank } from '../../shared/previews.js';
import { filterFiles, groupFiles } from './model.js';

export function highlightFiles(collection: ArtifactCollection, query: ArtifactQuery, pending?: boolean) {
  const { runId, dir, conversationId } = query;
  if (!runId || (conversationId && collection.conversationId && conversationId !== collection.conversationId))
    return [];
  const outcome = collection.delivery?.outcome;
  if (
    outcome &&
    (!['pending', 'completed', 'partial'].includes(outcome) ||
      (pending !== undefined && pending !== (outcome === 'pending')))
  )
    return [];
  const source = (pending ?? outcome === 'pending') ? 'candidate' : 'snapshot';
  // Never substitute live files, deleted content, another conversation or the before image.
  const items = collection.items.filter(
    (a) =>
      a.dir === dir &&
      a.runId === runId &&
      a.source === source &&
      (!conversationId || !a.conversationId || a.conversationId === conversationId) &&
      a.change !== 'deleted' &&
      a.availability === 'available' &&
      a.revision &&
      previewRank(a.name) <= 5,
  );
  return filterFiles(groupFiles(items, source === 'candidate'), '', '', 'default').map((g) => g.file);
}

export function sameArtifact(a: ArtifactRef, b: ArtifactRef) {
  return (
    a.dir === b.dir &&
    a.runId === b.runId &&
    a.source === b.source &&
    a.assetId === b.assetId &&
    a.revision === b.revision &&
    a.name === b.name &&
    a.conversationId === b.conversationId
  );
}

// Results can be browsed across Lead chats. Validate the historical conversation
// against the archived run, and generated assets against the active one.
export function scopedArtifacts(index: ArtifactCollection, query: ArtifactQuery) {
  return index.items.filter(item => {
    if (item.dir !== query.dir || item.runId !== query.runId) return false;
    if (!query.runId) {
      if (item.source === 'generated') return !!item.assetId && !!query.conversationId &&
        item.conversationId === query.conversationId;
      return item.source === 'current' && !!item.revision;
    }
    if (item.conversationId && index.conversationId && item.conversationId !== index.conversationId) return false;
    if (item.availability === 'available' && !item.revision) return false;
    if (item.source === 'before') return true;
    return item.source === (index.delivery?.outcome === 'pending' ? 'candidate' : 'snapshot');
  });
}

export function sameDelivery(index: ArtifactCollection, expected?:ArtifactCollection['delivery']) {
  return !expected || (!!index.delivery && expected.outcome === index.delivery.outcome &&
    expected.published === index.delivery.published &&
    expected.comparison?.base === index.delivery.comparison?.base &&
    expected.comparison?.head === index.delivery.comparison?.head);
}
