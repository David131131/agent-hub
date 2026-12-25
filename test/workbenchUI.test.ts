import { describe, expect, it } from 'vitest';
import type { ConversationSummary, WorkspaceState } from '../desktop/src/shared/types.js';
import type { ConsultationState } from '../desktop/src/shared/consultations.js';
import type { WorkState } from '../desktop/src/shared/workSessions.js';
import { directory } from '../desktop/src/components/consultations/sessions.js';
import { historyEntry, localMatches, mergeResults } from '../desktop/src/components/workbench/historyModel.js';

const lead = { conversationId: 'one', conversationTitle: '产品规划', activity: 'idle', messages: [] } as unknown as WorkspaceState;
const topics: ConsultationState = {
  projectKey: 'project', revision: 1, members: [], topics: [{
    id: 'one', member: { id: 'gemini', name: '咨询成员', engine: 'native', images: true, fingerprint: 'g', continuation: 'native' },
    title: '咨询', messages: [{ id: 'r', role: 'assistant', text: '可以调整行距', at: 2 }],
    calls: 1, phase: 'idle', draft: '', updated: 4,
  }],
};
const work: WorkState = {
  projectKey: 'project', revision: 1, members: [], sessions: [{
    id: 'one', title: '开发', updated: 1, draft: '',
    member: { id: 'codex@left', label: '前端成员', engine: 'native', resume: 'native', fingerprint: 'c' },
    rounds: [{ id: 'run', taskId: 'task', prompt: '改进显示效果', phase: 'pending', message: '', started: 1,
      activity: [], files: [], checks: [], answer: '已修复 Sidebar 溢出' }],
  }],
};
const current: ConversationSummary = { id: 'one', title: '产品规划', count: 2, pending: 0, snippet: '命中消息', matchId: 'm-1' };
const past = { ...current, id: 'other', matchId: 'm-2', pendingAssistance: 1 };
const entries = [...directory(lead, topics, work), historyEntry(past)];
const search = (q:string) => localMatches(entries, lead.conversationId, topics, work, q);

describe('project session search', () => {
  it('keeps the exact lead match with duplicate titles, IDs across session kinds and repeated server rows', () => {
    const rows = mergeResults(search(''), [current, past, past], 'one', false);
    expect(rows.map(r=>r.entry.key)).toEqual(['lead:one', 'consult:one', 'work:one', 'lead:other']);
    expect(rows.map(r=>r.history?.matchId)).toEqual(['m-1', undefined, undefined, 'm-2']);
  });
  it('can locate an open lead by body alone and restrict to lead history', () => {
    expect(mergeResults(search('命中消息'), [current], 'one', true)[0].history).toBe(current);
    expect(mergeResults(search(''), [past], 'one', true).map(r=>r.entry.key)).toEqual(['lead:one','lead:other']);
  });
  it('does not expose old lead snippets in the project tree cache', () => {
    const cached = historyEntry(past);
    expect(cached.status).toBe('待协助');
    expect(JSON.stringify(cached)).not.toContain('命中消息');
    expect(cached).not.toHaveProperty('matchId');
  });
  it('searches available local texts, members, task ids and prompts without mixing roles', () => {
    for (const text of ['调整行距', '咨询成员', '问问']) expect(search(text).map(e=>e.key)).toEqual(['consult:one']);
    for (const text of ['sideBAR', '前端成员', 'task', '改进显示', '工作']) expect(search(text).map(e=>e.key)).toEqual(['work:one']);
    expect(search('无关')).toEqual([]);
  });
  it('retains the last match across a long history without expanding the sidebar search scope', () => {
    const history = Array.from({length:3000}, (_,i)=>({...past,id:'row-'+i,matchId:'message-'+i}));
    const rows=mergeResults([],history,'one',true);
    expect(rows).toHaveLength(3000);
    expect(rows.at(-1)?.history?.matchId).toBe('message-2999');
  });
});
