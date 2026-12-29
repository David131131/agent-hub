import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { validationModes } from '../../../src/core/validationPolicy.js';
import { referenceUploads } from '../referenceCommands.js';
import { atomicJson } from '../../../src/core/configFiles.js';
import { agentIdSchema } from '../../../src/core/agentSchema.js';
import { objectId, reviewRecord } from '../../../src/core/review.js';
import { PERMISSION_MODES } from '../../../src/core/permissionModes.js';
import { workspacePaths } from '../workspaces.js';
import type { WorkSession, WorkRound } from '../../src/shared/workSessions.js';

const uuid = z.string().uuid();
const key = z.string().regex(/^[0-9a-f]{64}$/);
const hash = z.string().regex(objectId);
const runId = z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/);
const title = z.string().trim().min(1).max(80);
const text = z.string().max(16000);
const count = z.number().int().safe().nonnegative();
const scope = { projectKey: key, id: uuid };
const versions = z.tuple([runId.nullable(), runId.nullable()]);
const task = z.string().trim().min(1).max(2000);
const tasks = z.tuple([task, task]);
const resolvedWork = z.object({
  sessionId: uuid, runId, head: hash, phase: z.enum(['published', 'discarded', 'reverted']),
}).strict();
const groupScope = { ...scope, versions, groupId: uuid };
const excerpt = z.string().trim().min(1).max(8000);
export const workCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list') }).strict(),
  z.object({
    type: z.literal('create'), projectKey: key, member: agentIdSchema, fingerprint: key,
    suggestion: z.object({ topicId: uuid, messageId: uuid,
      text: text.refine(t => !!t.trim() && !t.includes('\0')) }).strict().optional(),
  }).strict(),
  z.object({ type: z.literal('invite'), ...scope, peerId: uuid, tasks, afterFirst: z.boolean(), versions }).strict(),
  z.object({ type: z.literal('offer'), ...groupScope, text: excerpt }).strict(),
  z.object({ type: z.literal('reference'), ...groupScope, text: excerpt }).strict(),
  z.object({ type: z.literal('answer'), ...groupScope, accept: z.boolean(), candidateId: runId }).strict(),
  z.object({ type: z.literal('combine'), ...groupScope }).strict(),
  z.object({ type: z.literal('disband'), ...groupScope }).strict(),
  z.object({ type: z.literal('recheck'), ...scope, candidateId: runId, head: hash }).strict(),
  z.object({ type: z.literal('revalidate'), ...scope, candidateId: runId, head: hash }).strict(),
  z.object({ type: z.literal('pinReview'), ...scope, candidateId: runId, head: hash }).strict(),
  z.object({ type: z.literal('followUp'), projectKey:key, source:resolvedWork, fingerprint:key,
    expectedNote:text.refine(t => !!t.trim() && !t.includes('\0')).optional() }).strict(),
  z.object({ type: z.literal('fork'), ...scope, candidateId: runId, head: hash, fingerprint: key, notes: z.string().max(2400).optional() }).strict(),
  z.object({
    type: z.literal('appendReview'), ...scope, topicId: uuid, messageId: uuid, candidateId: runId,
    head: hash, fingerprint: key, text: text.refine(t => !!t.trim() && !t.includes('\0')), expectedDraft: text,
  }).strict(),
  z.object({ type: z.literal('draft'), ...scope, text }).strict(),
  z.object({ type: z.literal('rename'), ...scope, title }).strict(),
  z
    .object({
      type: z.literal('run'),
      liveInput: z.boolean().optional(),
      ...scope,
      text: text.refine((t) => !!t.trim()),
      fingerprint: key,
      lastId: runId.optional(),
      groupId: uuid.optional(),
      allowResources: z.literal(true).optional(),
      files: referenceUploads.optional(),
      evidence: z
        .object({ runId, head: hash, bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength <= 8 * 1024 * 1024) })
        .strict()
        .optional(),
      candidateId: runId.optional(),
    })
    .strict(),
  z.object({
    type: z.literal('steer'), ...scope, requestId: runId, fingerprint: key, guidanceId: uuid,
    text: z.string().max(4000).refine(t => !!t.trim() && !t.includes('\0')),
  }).strict(),
  z.object({ type: z.literal('stop'), ...scope, requestId: runId }).strict(),
]);
const check = z.object({
  name: z.string(),
  state: z.enum(['passed', 'failed', 'existing', 'skipped']),
  detail: z.string().optional(),
  durationMs: count.optional(),
});
// Optional and bounded. Unknown trace data never becomes a permission,
// an instruction or a reason to discard an otherwise usable old session.
const validation = z.object({
  mode: z.enum(validationModes),
  scope: z.enum(['focused','standard','investigation']),
  checks: count, local: count.optional(), extended: z.boolean().optional(),
  sleepObserved: z.boolean().optional(),
  livePage: z.object({
    runs: count, reads: count, unchanged: count, failures: count, incomplete: count,
  }).optional(),
  repeat: z.object({
    level: z.enum(['observe','repeat','wrap']),
    kind: z.enum(['test','typecheck','build','lint']),
    result: z.enum(['passed','failed']),
    count: count,
    period: z.number().int().min(2).max(4).optional(),
  }).refine(r=>!r.period || (r.result==='passed' && r.count>=3*r.period)).optional(),
  self: z.object({tokens:count, total: count, method:z.enum(['reported','estimated'])})
    .refine(v=>v.tokens<=v.total).optional(),
}).refine(v=>!v.repeat || v.repeat.count<=v.checks).optional().catch(undefined);
const round = z.object({
  validation,
  id: runId,
  taskId: z.literal('work'),
  referenceNames: z.array(z.string().min(1).max(255)).max(5).optional(),
  goalStage: z.object({ id: z.string().uuid(), index: z.number().int().min(0).max(7) }).optional(),
  prompt: text,
  started: count,
  approvedAt: count.optional(),
  ended: count.optional(),
  message: z.string(),
  phase: z.enum([
    'confirming',
    'running',
    'waiting',
    'checking',
    'stopping',
    'pending',
    'published',
    'discarded',
    'reverted',
    'failed',
    'stopped',
    'interrupted',
  ]),
  from: hash.optional(),
  head: hash.optional(),
  continuity: z.enum(['new', 'verified', 'unverified', 'history']).optional(),
  answer: z.string().optional(),
  answerTruncated: z.boolean().optional(),
  activity: z.array(z.string()),
  lastToolAt: count.optional(),
  files: z.array(z.string()),
  checks: z.array(check),
  checkPlan: key.optional(),
  revalidatedFrom: runId.optional(),
  recheck: z.object({ head: hash, at: count, checks: z.array(check) }).optional(),
  verification: z.enum(['passed', 'failed', 'unverified', 'cancelled']).optional(),
  calls: count.optional(),
  tokens: count.optional(),
  includedCacheRead: count.optional(),
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  cacheRead: count.optional(),
  liveInput: z.boolean().optional(),
  guidance: z.array(z.object({
    id: uuid, text: z.string().max(4000), at: count,
    status: z.enum(['sending','received','unknown','rejected']),
  })).max(16).optional(),
  canReview: z.boolean().optional(),
});
export const combination = z.object({
  id: runId,
  inputs: z.tuple([runId, runId]),
  heads: z.tuple([hash, hash]),
  phase: z.enum(['checking', 'pending', 'conflict', 'failed', 'stopped', 'published', 'discarded', 'reverted']),
  message: z.string(),
  stale: z.boolean().optional(),
  head: hash.optional(),
  files: z.array(z.string()),
  overlaps: z.array(z.string()),
  checks: z.array(check),
  verification: z.enum(['passed', 'failed', 'unverified', 'cancelled']).optional(),
  canReview: z.boolean().optional(),
});
const group = z.object({
  id: uuid,
  ids: z.tuple([uuid, uuid]),
  tasks,
  starting: versions,
  afterFirst: z.boolean(),
  independent: z.boolean().optional(),
  transfer: z.object({ from: uuid, text: excerpt, accepted: z.boolean(), candidateId: runId }).optional(),
  combination: combination.optional(),
});
const stored = z.object({
  reassignedFrom: z.object({ id: uuid, taskId: z.string().min(1).max(256) }).optional(),
  group: group.optional(),
  projectKey: key,
  session: z.object({
    id: uuid,
    member: z.object({
      id: agentIdSchema,
      label: z.string(),
      engine: z.enum(['native', 'hub']),
      fingerprint: key,
      resume: z.enum(['native', 'history']),
      note: z.string().optional(),
      images: z.boolean().optional(),
      liveInput: z.boolean().optional(),
    }),
    title,
    draft: text,
    followUpOf: resolvedWork.optional(),
    forkedFrom: z.object({ sessionId: uuid, candidateId: runId, head: hash }).optional(),
    updated: count,
    rounds: z.array(round).max(100),
    candidateId: runId.optional(),
  }),
  // These bindings must never appear in IPC payloads.
  base: hash.optional(),
  ref: z.string().optional(),
  candidateKey: key.optional(),
  checkout: z
    .object({
      runId, key, head: hash, mode: z.enum(PERMISSION_MODES), nativeId: z.string().min(1).max(180).optional(),
      codexUsage: z.object({
        tokens: count, input: count.optional(), output: count.optional(), cacheRead: count.optional(), reasoning: count.optional(),
      }).optional(),
    })
    .optional(),
});
export {stored as storedWork};
export type StoredWork = Omit<z.infer<typeof stored>, 'session'> & { session: WorkSession };
const maxBytes = 8 * 1024 * 1024;
export const active = (r: WorkRound) =>
  !r.ended && ['confirming', 'running', 'waiting', 'checking', 'stopping'].includes(r.phase);

export class WorkBook {
  readonly entries = new Map<string, StoredWork>();
  private readonly folder: string;
  revision = 0;
  warning?: string;
  constructor(
    readonly dir: string,
    readonly projectKey: string,
  ) {
    this.folder = workspacePaths(dir).workSessions;
    if (!existsSync(this.folder)) return;
    this.storageFolder();
    for (const name of readdirSync(this.folder)) {
      if (!name.endsWith('.json')) continue;
      try {
        const path = join(this.folder, name),
          stat = lstatSync(path);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw Error();
        const row: StoredWork = stored.parse(JSON.parse(readFileSync(path, 'utf8')));
        const { session: s } = row;
        if (
          row.projectKey !== projectKey ||
          name !== s.id + '.json' ||
          (s.candidateId && !s.rounds.some((r) => r.id === s.candidateId && r.head))
        )
          throw Error();
        // A receipt lost to a crash is not evidence of failure. Never send it again.
        for (const r of s.rounds) for (const g of r.guidance ?? []) {
          if (g.status === 'sending') g.status = 'unknown';
        }
        const last = s.rounds.at(-1);
        if (last && active(last)) {
          // If delivery persistence won the race with shutdown, recover the exact
          // reviewable result. Never launch a CLI to reconstruct a lost answer.
          last.phase = 'interrupted';
          last.message = '上次工作中断，未自动重发。请先核对现场和用量。';
          last.ended = Date.now();
          // An interrupted turn has no trusted output until the persisted
          // delivery below has been validated in full.
          last.head = undefined;
          last.canReview = false;
          if (row.checkout) row.checkout.nativeId = undefined;
          try {
            const { cwd, identity, range, d, run, target } = reviewRecord(last.id);
            const plan = JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8'));
            if (
              cwd === dir &&
              identity === projectKey &&
              plan.workSessionId === s.id &&
              d.outcome === 'pending' &&
              d.candidateDir === target
            ) {
              const candidateKey = key.parse(plan.workCandidateKey);
              const recovered = round.parse({
                ...last,
                phase: 'pending',
                message: '已找回上次保存的候选，请审阅。',
                head: range.head,
                files: run.results[0]?.filesChanged ?? [],
                verification: d.verification.status,
                checks: d.verification.checks,
              });
              Object.assign(last, recovered);
              s.candidateId = last.id;
              row.candidateKey = candidateKey;
              row.base = range.base;
              row.ref = run.ref;
              if (row.checkout) row.checkout.head = range.head;
            }
          } catch {
            /* no complete delivery */
          }
          // Without a completed candidate, an interrupted checkout may contain
          // partial writes. Leave it untouched and do not bind it to the next call.
          if (!last.head) row.checkout = undefined;
        }
        if (row.group) {
          const { ids, combination } = row.group;
          if (ids[0] !== s.id || ids[1] === s.id) throw Error();
          if (combination?.phase === 'checking') {
            combination.phase = 'failed';
            combination.message = '上次组合检查中断，未自动重试。请重新组合。';
            combination.stale = true;
          }
        }
        this.entries.set(s.id, row);
      } catch {
        this.warning = '部分工作会话无法读取，原记录已保留。';
      }
    }
  }
  storageFolder() {
    const parent = dirname(this.folder);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (!lstatSync(parent).isDirectory()) throw Error('会话存储目录已改变。');
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(this.folder).isDirectory()) throw Error('会话存储目录已改变。');
    return this.folder;
  }
  save(row: StoredWork) {
    this.storageFolder();
    const data = stored.parse(row);
    if (data.projectKey !== this.projectKey || Buffer.byteLength(JSON.stringify(data, null, 2)) >= maxBytes)
      throw Error('会话过长或项目已经改变。');
    atomicJson(join(this.folder, data.session.id + '.json'), data);
    this.entries.set(data.session.id, row);
    this.revision++;
  }
}
