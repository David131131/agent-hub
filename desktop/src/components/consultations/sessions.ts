import { phaseLabelFor } from '../../i18n/phase.js';
import { parsePoint, type ReturnPoint } from './returnPoint.js';
import { tr } from '../../i18n/index.js';
import { pinnedFirst } from '../../shared/pins.js';
import type { ConsultationState } from '../../shared/consultations.js';
import type { WorkspaceState } from '../../shared/types.js';
import type { WorkState } from '../../shared/workSessions.js';
import { active, phaseName } from '../workSessions/model.js';
import { requestStatus } from '../assistance/displayState.js';
import { binding, busy, phaseLabel } from './model.js';

export type Page = 'lead' | 'consult' | 'work';
export type Entry = {
  key: string; page: Page; id: string; title: string; member: string;
  stamp: string; updated: number; status: string; live: boolean;
  urgent?: boolean; showStatus?: boolean; waiting?: boolean; checkpoint?: boolean;
};
export type Preferences = {
  pinned: string[]; recent: string[]; seen: Record<string,string>; collapsed: boolean;
  conversation?: string; workProject?: string; point?: ReturnPoint;
};

export function preferences(raw: string | null): Preferences {
  const defaults = { pinned: [], recent: [], seen: {}, collapsed: false };
  if (!raw) return defaults;
  try {
    const value = JSON.parse(raw);
    const keys = (a: unknown) => Array.isArray(a) ? a.filter(k => typeof k === 'string') : [];
    return {
      pinned: keys(value.pinned), recent: keys(value.recent).slice(0,20),
      seen: value.seen && typeof value.seen === 'object' ? value.seen : {},
      collapsed: value.collapsed === true,
      conversation: typeof value.conversation === 'string' ? value.conversation : undefined,
      point: parsePoint(value.point),
      workProject: typeof value.workProject === 'string' ? value.workProject : undefined,
    };
  } catch { return defaults; }
}

function helpStatus(workspace: WorkspaceState, runId?: string) {
  if (!runId) return '';
  const card=workspace.requests?.find(r=>r.runId===runId);
  if (!card) return '';
  const {label}=requestStatus(card);
  if (label!==tr("等待你处理")) return label;
  return card.query.kind==='github' || card.query.kind==='login' ? tr("待登录") : tr("待处理");
}

// Keep topic and work IDs separate. Persist only IDs and receipt markers.
export function directory(workspace: WorkspaceState, state: ConsultationState, work?: WorkState): Entry[] {
  const lead = workspace.messages.at(-1);
  const entries: Entry[] = [{
    key: 'lead:' + workspace.conversationId, page: 'lead', id: workspace.conversationId,
    title: workspace.conversationTitle || tr("Lead 主对话"), member: 'Lead', updated: 0,
    urgent: workspace.notice === '待审阅' || !!workspace.requests?.length,
    waiting: !!workspace.requests?.length,
    live: workspace.activity !== 'idle', status: helpStatus(workspace,workspace.runId ?? undefined) ||
      (workspace.activity !== 'idle' ? phaseLabelFor(workspace.phase) || tr("进行中") : workspace.notice==='待审阅' ? tr("待审阅") : ''),
    stamp: lead && lead.role !== 'user' ? lead.id + ':' + workspace.activity : '',
  }];
  for (const topic of state.topics) {
    const message = topic.messages.at(-1);
    const failure = ['failed','interrupted','stopped'].includes(topic.phase);
    entries.push({ key: 'consult:' + topic.id, page: 'consult', id: topic.id, title: topic.title,
      member: topic.member.name, updated: topic.updated, live: busy(topic),
      showStatus: topic.phase === 'failed' || topic.phase === 'interrupted' || !!topic.draft,
      status: phaseLabel[topic.phase] || binding(topic,state).badge || (topic.draft ? tr("草稿") : ''),
      stamp: failure ? (message?.id ?? '') + ':' + topic.phase : message?.role === 'assistant' ? message.id : '' });
  }
  // A later stage includes the earlier changes. Keep every session reachable,
  // but only group successful stages when a newer reviewable result exists.
  const advanced = new Map<string, number>();
  for (const session of work?.sessions ?? []) {
    const last = session.rounds.at(-1);
    const stage = last?.goalStage;
    if (stage && last?.head && last.canReview && (last.phase === 'pending' || last.phase === 'published')) {
      advanced.set(stage.id, Math.max(advanced.get(stage.id) ?? -1, stage.index));
    }
  }
  for (const session of work?.sessions ?? []) {
    const last = session.rounds.at(-1);
    const checkpoint = !!last?.goalStage && last.phase === 'pending' && last.verification !== 'failed'
      && (advanced.get(last.goalStage.id) ?? -1) > last.goalStage.index;
    const group = work?.groups?.find(g => g.ids.includes(session.id));
    const transfer = group?.transfer;
    const offer = transfer && !transfer.accepted && transfer.from !== session.id;
    const combo = group?.combination;
    const phase = checkpoint ? tr("阶段成果") : last?.phase==='pending' && last.canReview ? tr("待审阅") : last ? phaseName[last.phase] : '';
    const member=work?.members.find(m=>m.id===session.member.id);
    const unavailable=!member ? (work?.warning ? tr("待核对") : tr("成员已移除"))
      : member.fingerprint!==session.member.fingerprint ? tr("旧配置")
      : session.blocked || member.blocked ? tr("暂不可执行") : '';
    const status=offer ? tr("待接手") : helpStatus(workspace,last?.id) ||
      (active(last) || last?.canReview || last?.phase==='failed' ? phase :
        unavailable || phase || (session.draft ? tr("草稿") : tr("未开始")));
    entries.push({ key: 'work:' + session.id, page: 'work', id: session.id, title: session.title,
      member: session.member.label, updated: session.updated, live: active(last),
      status,
      ...(checkpoint ? { checkpoint: true } : {}),
      urgent: !!offer || (!checkpoint && !!last?.canReview) || last?.phase === 'waiting',
      waiting: last?.phase === 'confirming' || last?.phase === 'waiting',
      showStatus: !!offer || last?.phase === 'failed' || last?.phase === 'interrupted' || (!last && !!session.draft),
      stamp: [last && (!active(last) || last.phase === 'waiting') ? last.id + ':' + last.phase : '',
        offer ? transfer.candidateId : '', combo && combo.phase !== 'checking' ? combo.id + ':' + combo.phase : '']
        .filter(Boolean).join('|') });
  }
  return entries;
}

export function unread(entry: Entry, prefs: Preferences, current: string) {
  return entry.key !== current && !!entry.stamp && entry.stamp !== prefs.seen[entry.key];
}

export function ordered(entries: Entry[], prefs: Preferences, current: string) {
  const priority = (entry: Entry) => unread(entry, prefs, current) ? 1 : entry.live ? 2 : 3;
  const recency = (key: string) => prefs.recent.includes(key) ? prefs.recent.indexOf(key) : 99;
  const rows = [...entries].sort((a,b) => priority(a) - priority(b) ||
    recency(a.key) - recency(b.key) || b.updated - a.updated);
  return pinnedFirst(rows, prefs.pinned, entry => entry.key);
}

export function visit(previous: Preferences, entries: Entry[], current: string, conversation: string,
  workProject: string | undefined, first: boolean) {
  const valid = new Set(entries.map(e => e.key));
  const seen: Record<string,string> = {};
  for (const entry of entries) {
    seen[entry.key] = entry.key === current || first ? entry.stamp : previous.seen[entry.key] ?? '';
  }
  const recent = previous.recent.filter(k => valid.has(k));
  if (valid.has(current) && recent[0] !== current) {
    recent.unshift(current);
    const duplicate = recent.indexOf(current,1);
    if (duplicate > 0) recent.splice(duplicate,1);
  }
  return { ...previous, seen, conversation, workProject, recent: recent.slice(0,20),
    pinned: previous.pinned.filter(k => valid.has(k)) };
}

export function restore(prefs: Preferences, entries: Entry[], conversation: string, workProject?: string) {
  if (prefs.conversation !== conversation) return;
  const found = entries.find(e => e.key === prefs.recent[0]);
  if (found?.page === 'work' && prefs.workProject !== workProject) return;
  return found;
}
