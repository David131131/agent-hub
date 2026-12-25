import type {
  CoordinatedTask, CoordinationAction, CoordinationRecord, LeadAdvice, LeadSignalKind,
} from '../../shared/coordination.js';

export type Offer = NonNullable<LeadAdvice['offers']>[number];
export type Assignment = Extract<CoordinationAction, {type:'reassign'}>;
export type Criterion = LeadAdvice['criteria'][number];

export const needsAttention = (kind: LeadSignalKind) =>
  !['running','unknownUsage','separate'].includes(kind);

export const oldEvidence = (task?: CoordinatedTask) =>
  task?.evidence === 'stale' || task?.evidence === 'unknown';

// A check belongs to one version. Never transfer a result between a member
// candidate and the combined output, even if they share a task title.
export function criterionState(record: CoordinationRecord, row: Criterion): Criterion['state'] {
  const task=record.tasks.find(t=>t.taskId===row.taskId);
  if (row.state==='outdated') return 'outdated';
  if (!task) return 'unchecked';
  if (!row.head && (row.state==='waiting' || row.state==='planned')) return row.state;
  if (row.head && row.head===record.combination?.head) {
    if (record.combination.stale) return 'outdated';
  } else {
    if (task.evidence==='stale' || (row.head && task.round?.head && task.round.head!==row.head)) return 'outdated';
    if (task.evidence==='unknown' || (row.head && !task.round?.head)) return 'unchecked';
  }
  if (row.state==='checksPassed') {
    const version=row.head && row.head===record.combination?.head ? record.combination : task.round;
    if (!row.head || !Number.isInteger(row.total) || row.total<=0 || row.passed!==row.total ||
      version?.verification==='failed' || version?.checks.some(c=>c.state==='failed')) return 'unchecked';
  }
  return row.state;
}

export function offerFor(record: CoordinationRecord, taskId: string) {
  const task=record.tasks.find(t=>t.taskId===taskId);
  const offer=record.advice?.offers?.find(o=>o.taskId===taskId);
  if (!task || oldEvidence(task) || task.reassigned || !offer?.revision || !offer.text.trim()) return;
  if (!record.grant.tasks.some(t=>t.taskId===taskId)) return;
  return offer;
}

export function sameOffer(previous: CoordinationRecord, next: CoordinationRecord, id: string) {
  const from=offerFor(previous,id), to=offerFor(next,id);
  if (!from || !to || from.revision!==to.revision || from.text!==to.text) return false;
  const binding=(record: CoordinationRecord)=>{
    const {grant}=record;
    const owner=grant.tasks.find(t=>t.taskId===id);
    const task=record.tasks.find(t=>t.taskId===id);
    return JSON.stringify([grant.id,grant.revision,grant.projectKey,grant.conversationId,grant.messageId,
      grant.base,grant.ref,record.phase,owner?.candidateId,owner?.candidateHead,
      owner?.member,owner?.fingerprint,owner?.title,task?.sessionId,task?.phase,task?.evidence,
      task?.round?.id,task?.round?.head,task?.round?.phase,record.combination?.id,record.combination?.head,record.combination?.stale]);
  };
  return binding(previous)===binding(next);
}

export function validAssignment(previous: CoordinationRecord, current: CoordinationRecord, command: Assignment) {
  const eligible=(record: CoordinationRecord)=>{
    const offer=offerFor(record,command.taskId);
    return offer?.revision===command.revision && offer.members.some(m=>m.id===command.member &&
      !m.blocked && m.fingerprint===command.fingerprint);
  };
  return current.grant.id===command.id && !!command.fingerprint && sameOffer(previous,current,command.taskId) &&
    eligible(previous) && eligible(current);
}

export function draftDestination(record: CoordinationRecord, taskId: string) {
  const receipt=record.tasks.find(t=>t.taskId===taskId)?.reassigned;
  if (receipt?.sessionId && !record.tasks.some(t=>t.sessionId===receipt.sessionId)) return receipt;
}

export function assignmentReceipt(record: CoordinationRecord, command: Assignment) {
  const receipt=draftDestination(record,command.taskId);
  if (record.grant.id===command.id && receipt?.member===command.member) return receipt;
}
