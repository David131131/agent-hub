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
