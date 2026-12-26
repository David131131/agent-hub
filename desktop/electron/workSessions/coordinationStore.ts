import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalPolicy, backupMember, progressSchema } from '../goals/schema.js';
import { z } from 'zod';
import { agentIdSchema } from '../../../src/core/agentSchema.js';
import { atomicJson } from '../../../src/core/configFiles.js';
import { objectId } from '../../../src/core/review.js';
import type { CoordinationRecord } from '../../src/shared/coordination.js';
import type { WorkState } from '../../src/shared/workSessions.js';
import { verifySnapshot } from './coordinationEvidence.js';
import { combination, type WorkBook } from './store.js';

const count = z.number().int().safe().nonnegative();
const id = z.string().uuid();
const key = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().min(1).max(256);
const hash = z.string().regex(objectId);
const run = z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/);
const task = z.object({
  taskId: name,
  title: z.string().trim().min(1).max(120),
  member: agentIdSchema,
  sessionId: id.optional(),
  liveInput: z.boolean().optional(),
  fingerprint: key,
  label: name,
  acceptance: z.string().max(16000).optional(),
  prompt: z.string().trim().min(1).max(16000),
  lastId: run.optional(),
  candidateId: run.optional(),
  candidateHead: hash.optional(),
  reason: z.string().max(4000),
});
export const coordinationGrant = z
  .object({
    id,
    revision: name,
    projectKey: key,
    conversationId: name,
    messageId: name,
    base: hash.or(z.literal('')),
    ref: z.string().startsWith('refs/heads/').max(1024).or(z.literal('')),
    goal: z.string().max(32000),
    tasks: z.array(task).min(1).max(8),
    joinCheck:z.object({
      taskId:name,title:name,instructions:z.string().min(1).max(16000),acceptance:z.string().max(16000).optional(),
    }).strict().optional(),
    strategy: z.enum(['solo','continue','review','parallel']).optional(),
    autonomy: goalPolicy.optional(),
    backupMembers: z.array(backupMember).max(3).optional(),
    authorization: key.optional(),
    afterFirst: z.boolean(),
    combine: z.boolean(),
    callLimit: count.min(1).max(12),
    tokenAlert: count.max(1_000_000_000).optional(),
    minutes: count.min(5).max(180),
    expiresAt: count,
  })
  .refine(
    (g) =>
      (g.autonomy
        ? !g.combine &&
          g.afterFirst === g.tasks.length > 1 &&
          g.autonomy.backups.join(',') === (g.backupMembers ?? []).map((m) => m.id).join(',')
        : g.tasks.length <= 2 && !g.backupMembers) &&
      (!g.joinCheck || (g.strategy==='parallel' && g.combine && !g.afterFirst && !g.autonomy &&
        g.tasks.length===2 && g.tasks[0].member!==g.tasks[1].member &&
        g.tasks.every(t=>t.taskId!==g.joinCheck?.taskId))) &&
      g.tasks.length <= g.callLimit &&
      (g.autonomy || g.tasks.length === 2 || (!g.afterFirst && !g.combine)) &&
      new Set(g.tasks.map((t) => t.taskId)).size === g.tasks.length &&
      (g.strategy==='continue' ?
        !!g.autonomy && !g.autonomy.handoffs && !g.autonomy.backups.length &&
        g.tasks.every(t=>t.member===g.tasks[0].member && t.fingerprint===g.tasks[0].fingerprint) :
        !g.tasks[0].sessionId || g.tasks[0].sessionId !== g.tasks[1]?.sessionId) &&
      g.tasks.every((t) => !!t.candidateId === !!t.candidateHead && (t.sessionId || (!t.lastId && !t.candidateId))),
    '任务或版本绑定无效，请刷新计划。',
  );

// Store only exact round references. The work book owns the authoritative
// answers, receipts and recovered deliveries, including interrupted turns.
const schema = z.object({
  grant: coordinationGrant,
  originalTasks: z.array(task).min(1).max(8).optional(),
  progress: progressSchema.optional(),
  phase: z.enum(['running', 'combining', 'completed', 'stopped', 'failed', 'interrupted', 'draft']),
  message: z.string().max(1000),
  started: count,
  ended: count.optional(),
  calls: count.max(12),
  reportedTokens: count.optional(),
  unreportedCalls: count.max(12).optional(),
  tasks: z
    .array(
      z.object({
        taskId: name,
        sessionId: id.optional(),
        roundId: run.optional(),
        resultHead: hash.optional(),
        reassigned: z.object({ sessionId: id, member: agentIdSchema }).optional(),
        phase: z.enum(['queued', 'stopped', 'blocked']),
        message: z.string().max(1000),
      }),
    )
    .min(1)
    .max(8),
  combination: combination.optional(),
});
export type Ledger = z.infer<typeof schema>;
const maxBytes = 8 * 1024 * 1024;
const invalid = () => Error('委托记录不可用，请检查项目和工作会话。');
function location(book: WorkBook, token: string, create = false) {
  if (!id.safeParse(token).success) throw invalid();
  const folder = join(book.storageFolder(), 'coordination');
  if (create) mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw invalid();
  return join(folder, token + '.json');
}
export function writeLedger(book: WorkBook, record: Ledger, create = false) {
  const file = location(book, record.grant.id, create);
  const data = schema.parse(record);
  if (data.grant.projectKey !== book.projectKey || Buffer.byteLength(JSON.stringify(data, null, 2)) >= maxBytes)
    throw invalid();
  if (create) {
    try {
      writeFileSync(file, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw Error('该委托已登记，不能重复派发。请查看已有进度。');
      throw error;
    }
  } else {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw invalid();
    atomicJson(file, data);
  }
}
export function readLedger(book: WorkBook, token: string): Ledger {
  const file = location(book, token);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw invalid();
  const parsed = schema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) throw invalid();
  const r = parsed.data;
  if (
    r.grant.id !== token ||
    r.grant.projectKey !== book.projectKey ||
    r.tasks.length !== r.grant.tasks.length ||
    r.tasks.some(
      (t, i) =>
        t.taskId !== r.grant.tasks[i].taskId ||
        (r.grant.tasks[i].sessionId && r.grant.tasks[i].sessionId !== t.sessionId),
    ) ||
    (r.progress &&
      (!r.grant.autonomy ||
        r.progress.current >= r.tasks.length ||
        r.originalTasks?.length !== r.tasks.length ||
        r.originalTasks.some((t, i) => t.taskId !== r.tasks[i].taskId) ||
        r.progress.repairs + r.progress.handoffs !== r.progress.adjustments ||
        r.progress.repairs > r.grant.autonomy.repairs ||
        r.progress.handoffs > r.grant.autonomy.handoffs ||
        r.progress.adjustments > r.grant.autonomy.adjustments ||
        r.progress.done.some((id, i) => r.tasks[i]?.taskId !== id))) ||
    r.calls > r.grant.callLimit
  )
    throw invalid();
  // The draft and its backlink share one atomic file. A crash before the
  // second write must neither hide the draft nor allow duplicate creation.
  for (const { reassignedFrom: origin, session } of book.entries.values()) {
    if (origin?.id !== token) continue;
    const task = r.tasks.find((t) => t.taskId === origin.taskId);
    if (
      !task ||
      task.sessionId === session.id ||
      (task.reassigned &&
        (task.reassigned.sessionId !== session.id || task.reassigned.member !== session.member.id))
    )
      throw invalid();
    task.reassigned = { sessionId: session.id, member: session.member.id };
  }
  // A different process may still own this file. Never turn a read into
  // a write, a retry, or a claim on someone else's running operation.
  if (r.phase === 'running' || r.phase === 'combining') {
    const p = r.progress;
    if (p) {
      // Only an idle, persisted boundary may be offered for re-approval. An
      // in-flight worker might have received a request even without a receipt.
      p.canRecover = r.grant.strategy!=='continue' &&
        !!p.canResume &&
        ['paused', 'waiting'].includes(p.state) &&
        ['stage', 'unchecked'].includes(p.decision ?? '') &&
        p.current > 0 &&
        p.done.length === p.current &&
        !!r.grant.authorization &&
        !r.ended &&
        Date.now() < r.grant.expiresAt &&
        r.tasks.slice(0, p.current).every((t) => t.roundId && t.resultHead) &&
        r.tasks
          .slice(p.current)
          .every(
            (t, j) =>
              !t.roundId &&
              t.phase === 'queued' &&
              JSON.stringify(r.originalTasks?.[p.current + j]) === JSON.stringify(r.grant.tasks[p.current + j]),
          ) &&
        r.calls < r.grant.callLimit;
      p.canResume = false;
      p.state = 'interrupted';
      p.reason = p.canRecover
        ? '上次停在阶段之间，可核对剩余工作后继续。'
         : r.grant.strategy==='continue' ? '重启后无法确认上一阶段的原生会话，已停止。请核对候选后手动继续。'
        : '上次执行中断，请检查已有成果。不会自动重发。';
    }
    r.phase = 'interrupted';
    r.message = '协调中断，未自动重发。请先核对原会话、候选与用量。';
  }
  return r;
}
export function snapshot(ledger: Ledger, view: WorkState, book: WorkBook): Promise<CoordinationRecord> {
  const { originalTasks: _original, ...visible } = ledger;
  const result: CoordinationRecord = {
    ...visible,
    tasks: ledger.tasks.map(({ roundId, resultHead, ...t }, i) => {
      const s = view.sessions.find((s) => s.id === t.sessionId);
      const task = ledger.grant.tasks[i];
      const index = s?.rounds.findIndex((r) => r.id === roundId) ?? -1;
      const round = s?.rounds[index];
      const previous = s?.rounds[index - 1];
      if (
        (t.sessionId && (!s || s.member.id !== task.member || s.member.fingerprint !== task.fingerprint)) ||
        (roundId && (!round || round.prompt !== task.prompt || previous?.id !== task.lastId))
      )
        return {
          ...t,
          phase: 'blocked',
          evidence: resultHead || round?.head ? 'unknown' : undefined,
          message: '未能核对原工作会话或轮次。',
        };
      if (round) return { ...t, round, phase: round.phase, message: round.message };
      if (ledger.phase === 'interrupted' && t.phase === 'queued')
        return { ...t, phase: 'blocked', message: '上次协调中断，未重新派发。' };
      return t;
    }),
  };
  return verifySnapshot(ledger, view, book, structuredClone(result));
}
