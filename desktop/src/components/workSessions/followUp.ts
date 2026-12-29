import type { ResolvedWork, WorkCommand, WorkSession, WorkState } from '../../shared/workSessions.js';
import { active, currentCandidate } from './model.js';

export type FollowUpRequest = Extract<WorkCommand, { type:'followUp' }>;

export function sameFollowUp(a:ResolvedWork | undefined, b:ResolvedWork) {
  return a?.sessionId === b.sessionId && a.runId === b.runId && a.head === b.head && a.phase === b.phase;
}

export function nextWork(state:WorkState, session:WorkSession, note?:string): FollowUpRequest | undefined {
  const member = state.members.find(m => m.id === session.member.id &&
    m.fingerprint === session.member.fingerprint && m.engine === session.member.engine);
  const candidate = currentCandidate(session);
  if (!candidate?.head || !candidate.ended || active(session.rounds.at(-1)) || member?.blocked || !member ||
      (note !== undefined && (!note.trim() || note.length > 16000 || note.includes('\0')))) return;
  const {phase, head} = candidate;
  if (phase !== 'published' && phase !== 'reverted' && phase !== 'discarded') return;
  return {
    type: 'followUp', projectKey: state.projectKey, fingerprint: member.fingerprint,
    source: { sessionId: session.id, runId: candidate.id, phase, head },
    ...(note === undefined ? {} : { expectedNote: note }),
  };
}
