import { tr } from '../../i18n/index.js';
import type { Delivery, HistoricalRunDetail } from '../../shared/types.js';
import type { ArtifactCollection } from '../../shared/artifacts.js';
import { previewRank } from '../../shared/previews.js';
import type { ChangeList, FilePatch } from '../../../electron/diff.js';

export function matchesPatch(range: Pick<ChangeList, 'base' | 'head'> | undefined, patch: FilePatch) {
  if (!range || (patch.base === undefined && patch.head === undefined)) return true;
  return patch.head === range.head && patch.base === range.base;
}

export type Section = 'changes' | 'checks' | 'preview';
export interface Inspection {
  dir: string;
  kind: 'lead' | 'work' | 'consult';
  id: string;
  live?: boolean;
  tab?: Section;
  runId?: string;
  head?: string;
  candidateId?: string;
  group?: boolean;
  combinationKey?: string;
}

export function sameSession(a: Inspection, b: Inspection) {
  return a.dir === b.dir && a.kind === b.kind && a.id === b.id;
}

// Session id and run id are not interchangeable. Work sessions can outlive a Lead chat.
export function confirmedDelivery(target: Inspection, detail: HistoricalRunDetail | null) {
  if (
    !target.runId ||
    !detail ||
    detail.meta.runId !== target.runId ||
    detail.meta.cwd !== target.dir ||
    (target.kind === 'lead' && detail.meta.conversationId && detail.meta.conversationId !== target.id)
  )
    return;
  const delivery = detail.result?.delivery;
  if (target.head && delivery?.comparison?.head !== target.head) return;
  return delivery;
}

export function versionName(d: Delivery) {
  if (d.outcome === 'pending') return tr("待采纳版本");
  if (d.outcome === 'reverted') return tr("已撤销的版本");
  if (d.outcome === 'discarded') return tr("已丢弃的版本");
  if (d.outcome === 'interrupted') return tr("已中断的工作");
  if (d.outcome === 'cancelled') return tr("已取消的工作");
  if (d.outcome === 'failed') return tr("未完成版本");
  if (d.outcome === 'partial' || d.comparison?.incomplete) return tr("部分完成");
  return d.published ? tr("交付时的版本") : tr("未应用的版本");
}

// Never use a newer working file as a stand-in for a missing historical preview.
export function filesForVersion(t: Inspection, d: Delivery | undefined, data: ArtifactCollection) {
  const cid = t.kind === 'lead' ? t.id : undefined;
  if (
    (cid && data.conversationId && cid !== data.conversationId) ||
    (t.runId &&
      (!d ||
        !data.delivery ||
        d.outcome !== data.delivery.outcome ||
        d.comparison?.head !== data.delivery.comparison?.head ||
        d.comparison?.base !== data.delivery.comparison?.base ||
        (!!t.head && t.head !== d.comparison?.head) ||
        d.published !== data.delivery.published))
  )
    return;
  const source = t.runId ? (d?.outcome === 'pending' ? 'candidate' : 'snapshot') : 'current';
  return data.items
    .filter(
      (a) =>
        a.dir === t.dir &&
        a.runId === t.runId &&
        a.source === source &&
        (!cid || !a.conversationId || a.conversationId === cid) &&
        a.change !== 'deleted' &&
        a.availability === 'available' &&
        !!a.revision,
    )
    .sort((a, b) => previewRank(a.name) - previewRank(b.name));
}
