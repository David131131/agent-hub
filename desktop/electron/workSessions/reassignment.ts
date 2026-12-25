import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { containsSecret } from '../../../src/core/assistance.js';
import { inspectRepairSource } from '../../../src/core/desktopRepair.js';
import type { CoordinationRecord, Reassignment } from '../../src/shared/coordination.js';
import { sessionTitle } from '../../src/shared/sessionTitle.js';
import type { WorkState } from '../../src/shared/workSessions.js';
import { readLedger, snapshot, writeLedger, type Ledger } from './coordinationStore.js';
import type { WorkBook } from './store.js';

const changed = () => Error('委托、工作版本或成员已改变，请刷新后重新核对。');

function validateSource(ledger: Ledger, record: CoordinationRecord, state: WorkState, i: number) {
  const { grant } = record;
  const source = grant.tasks[i];
  const task = record.tasks[i];
  const round = task.round;
  const session = state.sessions.find((s) => s.id === task.sessionId);
  const expected = round?.head ? round.id : source.candidateId;
  if (
    !session ||
    session.member.id !== source.member ||
    session.member.fingerprint !== source.fingerprint ||
    !state.members.some((m) => m.id === source.member && m.fingerprint === source.fingerprint && !m.blocked) ||
    session.rounds.at(-1)?.id !== (round?.id ?? source.lastId) ||
    session.candidateId !== expected ||
    ledger.tasks[i].roundId !== round?.id ||
    (round && (!round.ended || round.phase === 'interrupted' || round.phase === 'stopped')) ||
    (round?.head ? task.evidence !== 'current' : task.evidence || ledger.tasks[i].resultHead) ||
    (!round && ledger.tasks[i].phase !== 'blocked')
  )
    throw changed();
  if (round?.guidance?.some((g) => g.status === 'sending' || g.status === 'unknown'))
    throw Error('仍有补充内容的送达情况无法确认，请先核对原工作会话。');
}

// Only called by the main-process owner of the confirmed proposal. No worker,
// checkout, native ID, group or previous draft is transferred to the new row.
export async function reassignDraft(book: WorkBook, input: Reassignment, current: () => WorkState) {
  const { dir, projectKey } = book;
  const before = current();
  if (input.projectKey !== projectKey || !input.text?.trim() || input.text.length > 16000 || input.text.includes('\0'))
    throw changed();
  const ledger = readLedger(book, input.id);
  const { grant } = ledger;
  const i = ledger.tasks.findIndex((t) => t.taskId === input.taskId);
  if (i < 0 || !ledger.ended || (ledger.phase !== 'failed' && ledger.phase !== 'completed')) throw changed();
  if (ledger.tasks[i].reassigned) throw Error('已为该任务创建接手草稿，请打开已有工作会话。');
  const source = grant.tasks[i];
  if (source.member === input.member) throw Error('请选择其他可工作的成员。');
  const record = await snapshot(ledger, before, book);
  const task = record.tasks[i];
  if (task.phase !== 'failed' && task.phase !== 'blocked' && task.round?.verification !== 'failed')
    throw Error('只能为失败或受阻的任务创建接手草稿。');
  const required = grant.afterFirst && i === 1 ? [0, 1] : [i];
  for (const index of required) {
    validateSource(ledger, record, before, index);
    const prior = grant.tasks[index];
    // Failed/no-op turns can leave a previous pending candidate intact. Do not
    // mistake it for a result of this turn, or rely on an obsolete baseline.
    if (!record.tasks[index].round?.head) {
      const base = await inspectRepairSource(dir, prior.candidateId, ledger.tasks[index].sessionId);
      if (
        base.key !== projectKey ||
        base.base !== grant.base ||
        base.ref !== grant.ref ||
        (prior.candidateId &&
          (base.head !== prior.candidateHead ||
            base.candidateKey !== book.entries.get(ledger.tasks[index].sessionId!)?.candidateKey))
      )
        throw changed();
    }
  }

  // No await between the final identity checks and the two local writes.
  const state = current();
  if (state.revision !== before.revision || !isDeepStrictEqual(readLedger(book, input.id), ledger)) throw changed();
  for (const index of required) validateSource(ledger, record, state, index);
  const member = state.members.find((m) => m.id === input.member && m.fingerprint === input.fingerprint && !m.blocked);
  if (!member) throw changed();
  const title = sessionTitle('接手 · ' + source.title, 80);
  const text = title + '\n' + input.text;
  if (
    containsSecret(text) ||
    [...book.entries.values()].some(
      (row) => row.checkout?.nativeId && text.toLowerCase().includes(row.checkout.nativeId.toLowerCase()),
    )
  )
    throw Error('接手内容可能包含敏感信息或原生会话标识，请核对。');
  const link = { sessionId: randomUUID(), member: member.id };
  const row = {
    projectKey,
    reassignedFrom: { id: grant.id, taskId: source.taskId },
    session: { id: link.sessionId, title, member, draft: input.text, updated: Date.now(), rounds: [] },
  };
  book.save(row);
  ledger.tasks[i].reassigned = task.reassigned = link;
  try {
    writeLedger(book, ledger);
  } catch {
    // The session is authoritative if the process or disk failed between
    // writes. readLedger reconstructs the link without creating another draft.
    book.warning = '接手草稿已保存，委托关联由工作会话恢复。';
  }
  return record;
}
