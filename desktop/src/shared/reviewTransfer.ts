import type { ReviewSource } from './consultations.js';
import type { WorkCommand, WorkState } from './workSessions.js';

export type ReviewAppend = Extract<WorkCommand, { type: 'appendReview' }>;
export const draftChanged = '原工作草稿已变化，请重新核对后再带回。';
export const sourceChanged = '原工作或项目已改变。请保留这段原文，重新选择工作。';
export const olderVersion = '这条意见针对上一版，请核对两版差异。';

// Return only an exact binding. Never try another session, even on an identical title.
export function reviewDestination(state: WorkState, source: ReviewSource) {
  if (state.projectKey !== source.projectKey) throw Error(sourceChanged);
  const session = state.sessions.find((s) => s.id === source.sessionId);
  if (!session || state.groups?.some((g) => g.ids.includes(session.id))) throw Error(sourceChanged);
  const current = state.members.find((m) => m.id === source.member);
  if (
    !current ||
    current.blocked ||
    current.fingerprint !== source.fingerprint ||
    session.member.id !== source.member ||
    session.member.fingerprint !== source.fingerprint
  )
    throw Error('原工作成员或配置已变化，请重新选择工作。');
  const round = session.rounds.find((r) => r.id === source.candidateId);
  if (!round || round.head !== source.head) throw Error(sourceChanged);
  if (session.candidateId !== round.id) throw Error(olderVersion);
  if (!round.ended || !round.canReview || round.phase !== 'pending' || session.blocked)
    throw Error('这份候选已处理或无法核对，原工作草稿保持不变。');
  return session;
}

export function appendSelection(draft: string, text: string) {
  if (!text.trim() || text.includes('\0')) throw Error('请先选取回复中的原文。');
  if (draft.trimEnd().endsWith(text.trim())) throw Error('原工作草稿末尾已有这段意见。');
  const next = draft ? draft + '\n\n' + text : text;
  if (next.length > 16000) throw Error('追加后超过 16000 字，请缩短选段或先整理原工作草稿。');
  return next;
}
