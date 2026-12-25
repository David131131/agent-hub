import { tr } from '../../i18n/index.js';
import type { ConversationSummary } from '../../shared/types.js';
import type { ConsultationState } from '../../shared/consultations.js';
import type { WorkState } from '../../shared/workSessions.js';
import { matches } from '../consultations/model.js';
import type { Entry } from '../consultations/sessions.js';
import { matching } from '../workSessions/model.js';

export const labels = { get lead() { return tr("主线"); }, get work() { return tr("工作"); }, get consult() { return tr("咨询"); } };
export type Result = { entry: Entry; history?: ConversationSummary };

// Keep messages and snippets out of the navigation cache.
export function historyEntry(row: ConversationSummary): Entry {
  return {
    key: 'lead:' + row.id, page: 'lead', id: row.id, title: row.title, member: '历史主线',
    stamp: '', live: false, updated: Date.parse(row.updatedAt ?? '') || 0,
    status: row.pendingAssistance ? tr("待协助") : row.interruptedAssistance ? tr("待恢复") : row.pending ? tr("待确认") : '',
  };
}

export function localMatches(entries: Entry[], leadId: string, topics: ConsultationState, work: WorkState | undefined, query: string) {
  const q = query.trim().toLowerCase();
  const byTopic = new Map(topics.topics.map(t => [t.id, t]));
  const bySession = new Map(work?.sessions.map(s => [s.id, s]));
  return entries.filter(e => {
    if (e.page === 'lead' && e.id !== leadId) return false;
    if (!q || [e.title, e.member, e.status, labels[e.page], e.page==='consult' ? tr("单独讨论 只读") : ''].join(' ').toLowerCase().includes(q)) return true;
    if (e.page === 'consult') {
      const topic = byTopic.get(e.id);
      return !!topic && matches(topic, q);
    }
    if (e.page === 'work') {
      const session = bySession.get(e.id);
      return !!session && (matching(session, q) || session.rounds.some(r => r.answer?.toLowerCase().includes(q)));
    }
    return false;
  });
}

// The backend searches lead messages. Preserve its exact row (including matchId)
// even for the open lead if only the body, not the title, matched.
export function mergeResults(items: Entry[], history: ConversationSummary[], leadId: string, onlyLead: boolean): Result[] {
  const current = history.find(row => row.id === leadId);
  const rows: Result[] = items.filter(e => !onlyLead || e.page === 'lead')
    .map(entry => ({ entry, history: entry.page === 'lead' ? current : undefined }));
  if (current && !rows.some(r => r.history === current)) {
    rows.unshift({ entry: historyEntry(current), history: current });
  }
  const seen = new Set([leadId]);
  for (const row of history) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push({ entry: historyEntry(row), history: row });
  }
  return rows;
}
