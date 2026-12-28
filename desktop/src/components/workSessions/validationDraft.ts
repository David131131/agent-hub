import type { WorkRound, WorkSession, WorkState } from '../../shared/workSessions.js';
import { tr } from '../../i18n/index.js';
import { appendRecovery } from './recovery.js';

// Re-read both the receiver and the editor buffer at click time. This helper has
// no client or dispatch capability. The existing composer owns any later send.
export function validationDraft(
  projectKey: string, session: WorkSession, round: WorkRound,
  latest: WorkState | undefined, read: (s: WorkSession) => string, text: string,
) {
  const target = latest?.sessions.find(s => s.id === session.id);
  const current = target?.rounds.at(-1);
  const seen = round.validation?.repeat;
  const evidence = current?.validation?.repeat;
  if (!target || latest?.projectKey !== projectKey || target.blocked || target.member.blocked ||
    target.member.id !== session.member.id || target.member.fingerprint !== session.member.fingerprint ||
    !latest.members.some(m => m.id === target.member.id && m.fingerprint === target.member.fingerprint && !m.blocked) ||
    !current || current.id !== round.id || current.ended || current.phase !== 'running' ||
    current.awaitingApproval || current.live?.stage !== 'executing' || current.guidance?.some(item=>item.status==='sending') ||
    current.validation?.mode === 'native' || current.validation?.mode !== round.validation?.mode ||
    !seen || !evidence || evidence.level === 'observe' || evidence.level !== seen.level ||
    current.validation?.checks !== round.validation?.checks || target.candidateId !== session.candidateId ||
    evidence.period !== seen.period || evidence.kind !== seen.kind || evidence.count !== seen.count || evidence.result !== seen.result ||
    (evidence.level === 'wrap' && evidence.result !== 'passed') ||
    !text.trim()) throw Error(tr('请重新连接并核对工作版本。'));
  const draft = read(target);
  if (draft.trimEnd().endsWith(text.trim())) throw Error(tr('已在草稿中'));
  const joined = appendRecovery(draft, text);
  if (!joined) throw Error(tr('追加后超过 16000 字，请先精简目标草稿。'));
  return joined;
}
