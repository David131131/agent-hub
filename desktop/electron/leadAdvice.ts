import { createHash } from 'node:crypto';
import { containsSecret } from '../../src/core/assistance.js';
import { duplicateTasks } from '../../src/core/leadDuplicate.js';
import { writeTargets } from '../../src/core/scheduling.js';
import { tr } from '../src/i18n/index.js';
import type { Plan } from '../src/shared/types.js';
import type {
  CoordinationSetup,
  CoordinationRecord,
  CoordinatedTask,
  LeadAdvice,
  LeadSignal,
  LeadSignalKind,
} from '../src/shared/coordination.js';
import type { WorkState, WorkRound, WorkCombination } from '../src/shared/workSessions.js';

type Criterion = LeadAdvice['criteria'][number];
type Offer = NonNullable<LeadAdvice['offers']>[number];
const strategy = (choice: CoordinationSetup['suggested']): LeadAdvice['strategy'] =>
  choice.tasks.length === 1 ? 'single' : choice.afterFirst ? 'sequence' : 'parallel';

// Advice is computed from the approved plan and local evidence. It never owns
// a worker, sends a prompt, changes assignments, or approves a candidate.
export function planAdvice(plan: Plan, setup: Pick<CoordinationSetup, 'suggested' | 'remaining'>): LeadAdvice {
  const signals: LeadSignal[] = [];
  const [a, b] = plan.tasks;
  if (a && b) {
    if (duplicateTasks(a, b)) signals.push({ kind: 'duplicate' });
    const left = new Set([...writeTargets(a)].map((p) => p.toLowerCase()));
    const files = [...writeTargets(b)].filter((p) => left.has(p.toLowerCase())).slice(0, 4);
    if (files.length) signals.push({ kind: 'overlap', files });
  }
  const criteria = plan.tasks.map(({ id: taskId, acceptance }): Criterion => {
    if (!acceptance?.trim()) signals.push({ kind: 'noCriteria', taskId });
    return { taskId, acceptance, state: 'planned', passed: 0, total: 0 };
  });
  if ((setup.remaining ?? Infinity) < plan.tasks.length) signals.push({ kind: 'budget' });
  return { strategy: strategy(setup.suggested), signals, criteria };
}

export const uncertainDelivery = (t: CoordinatedTask) =>
  !!t.round?.guidance?.some((g) => g.status === 'unknown' || g.status === 'sending');

const priority: LeadSignalKind[] = [
  'confirmation',
  'deliveryUnknown',
  'waiting',
  'interrupted',
  'stale',
  'conflict',
  'failed',
  'blocked',
  'quiet',
  'budget',
  'stopped',
  'draft',
  'noChange',
  'unverified',
  'separate',
  'review',
  'running',
  'unknownUsage',
];

function assess(v: WorkRound | WorkCombination, row: Criterion) {
  row.head = v.head;
  row.total = v.checks.length;
  row.passed = v.checks.filter((c) => c.state === 'passed').length;
  if (v.phase === 'failed' || v.verification === 'failed' || v.checks.some((c) => c.state === 'failed')) {
    row.state = 'failed';
  } else if (v.head && v.verification === 'passed' && row.total && row.passed === row.total) {
    row.state = 'checksPassed';
  } else {
    row.state = v.head && v.verification !== 'cancelled' ? 'manual' : 'unchecked';
  }
}

export function progressAdvice(record: CoordinationRecord, now = Date.now()): LeadAdvice {
  const { grant, combination: combo, tasks } = record;
  const signals: LeadSignal[] = [];
  function add(kind: LeadSignalKind, taskId?: string) {
    if (!signals.some((s) => s.kind === kind && s.taskId === taskId)) signals.push({ kind, taskId });
  }
  const combined =
    !!combo?.head &&
    !combo.stale &&
    tasks.length === 2 &&
    (combo.phase === 'pending' || combo.phase === 'published' || combo.phase === 'failed') &&
    tasks.every(
      (t, i) => t.evidence === 'current' && t.round?.id === combo.inputs[i] && t.round?.head === combo.heads[i],
    );
  if (!record.ended && combo?.awaitingApproval) add('confirmation');
  if (combo?.stale || (combo?.head && !combined && combo.phase !== 'checking')) add('stale');
  else if (combo?.phase === 'conflict') add('conflict');
  else if (combo?.phase === 'failed' || combo?.verification === 'failed') add('failed');
  else if (combo?.phase === 'stopped') add('stopped');

  const criteria = grant.tasks.map(({ taskId, acceptance }): Criterion => {
    const row: Criterion = { taskId, acceptance, state: 'unchecked', passed: 0, total: 0 };
    const t = tasks.find((x) => x.taskId === taskId);
    if (!t) {
      add('unverified', taskId);
      return row;
    }
    if (record.phase === 'draft') {
      row.state = 'planned';
      add('draft', taskId);
      return row;
    }
    const r = t.round;
    if (uncertainDelivery(t)) add('deliveryUnknown', taskId);
    if (t.phase === 'waiting' && r?.live?.stage!=='queued' && !r?.awaitingApproval) add('waiting', taskId);
    if (!record.ended && r?.awaitingApproval) add('confirmation', taskId);
    else if (t.phase === 'running' && r && !r.ended && (!r.live || r.live.stage==='executing') &&
      now - Math.max(r.started,r.approvedAt??0,r.lastToolAt??0,r.live?.since??0,r.live?.lastOutputAt??0,r.live?.lastFileAt??0) >= 300000)
      add('quiet', taskId);
    if (t.phase === 'blocked' || t.phase === 'stopped' || t.phase === 'interrupted') add(t.phase, taskId);
    if (t.phase === 'failed' && !r?.head && !r?.message.includes('本轮没有新文件改动')) add('failed', taskId);
    if (t.evidence === 'stale' || t.phase === 'discarded' || t.phase === 'reverted') {
      row.state = 'outdated';
      row.head = r?.head;
      add('stale', taskId);
    } else if (t.evidence === 'unknown' || (r?.head && t.evidence !== 'current' && !!r.ended)) {
      add('unverified', taskId);
    } else if (combined) {
      assess(combo!, row);
    } else if (r?.head && t.evidence === 'current' && r.ended) {
      assess(r, row);
      if (row.state === 'failed') add('failed', taskId);
      else if (row.state !== 'checksPassed') add('unverified', taskId);
      else if (r.phase === 'pending' && !combo && tasks.length === 1) add('review', taskId);
    } else if (!record.ended && !r?.ended) {
      row.state = 'waiting';
    } else if (r && !r.head && !r.files.length && r.message.includes('本轮没有新文件改动')) {
      add('noChange', taskId);
    }
    return row;
  });
  if (combined && combo?.phase === 'pending' && combo.verification !== 'failed')
    add(criteria[0].state === 'checksPassed' ? 'review' : 'unverified');
  const final=tasks.at(-1);
  if(record.progress?.state==='review' && final?.phase==='pending' && final.evidence==='current')
    add('review',final.taskId);
  if (!record.progress && record.phase === 'completed' && tasks.length > 1 && !combo && tasks.some((t) => t.phase === 'pending'))
    add('separate');
  if (record.phase === 'interrupted' || record.phase === 'stopped') {
    if (!signals.some((s) => s.kind === record.phase)) add(record.phase);
  }
  if (record.phase === 'failed' && !signals.length) add('failed');
  if (
    (!record.ended && grant.tokenAlert && (record.reportedTokens ?? 0) >= grant.tokenAlert) ||
    (record.calls >= grant.callLimit && (record.phase === 'failed' || tasks.some((t) => t.phase === 'queued')))
  )
    add('budget');
  if (record.unreportedCalls) add('unknownUsage');
  if (!record.ended && !signals.some((s) => s.kind !== 'unknownUsage')) add('running');
  signals.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind));
  return { strategy: strategy(grant), signals, criteria };
}

// Rebuild an offer from the saved grant. Never append a previous assistant
// answer, user's unsent draft, logs, credentials or a native resume handle.
export function reassignmentOffers(record: CoordinationRecord, state: WorkState, policy: string): Offer[] {
  const { grant } = record;
  if (
    !record.ended ||
    !['failed', 'completed'].includes(record.phase) ||
    state.projectKey !== grant.projectKey ||
    state.busy ||
    state.warning ||
    record.combination?.stale
  )
    return [];
  function bound(i: number) {
    const t = record.tasks[i];
    const source = grant.tasks[i];
    const r = t?.round;
    const session = state.sessions.find((s) => s.id === t?.sessionId);
    return (
      source &&
      session &&
      source.taskId === t.taskId &&
      !uncertainDelivery(t) &&
      (r ? r.ended && r.phase !== 'interrupted' && r.phase !== 'stopped' : t.phase === 'blocked') &&
      (r?.head ? t.evidence === 'current' : !t.evidence) &&
      session.member.id === source.member &&
      session.member.fingerprint === source.fingerprint &&
      session.rounds.at(-1)?.id === (r?.id ?? source.lastId) &&
      session.candidateId === (r?.head ? r.id : source.candidateId) &&
      state.members.some((m) => !m.blocked && m.id === source.member && m.fingerprint === source.fingerprint)
    );
  }
  const offers: Offer[] = [];
  for (const [i, task] of record.tasks.entries()) {
    if (
      task.reassigned ||
      (task.phase !== 'failed' && task.phase !== 'blocked' && task.round?.verification !== 'failed')
    )
      continue;
    const dependent = i === 1 && grant.afterFirst;
    if (!bound(i) || (dependent && !bound(0))) continue;
    const owner = grant.tasks[i];
    const members = state.members.filter((m) => m.id !== owner.member && !m.blocked);
    if (!members.length) continue;
    const text = [
      tr('接手时请先核对项目当前状态。原会话的文件、草稿和上下文不会带入。'),
      dependent ? tr('本项依赖上一项的改动。请先核对前置成果是否已在项目中。') : '',
      owner.prompt,
    ]
      .filter(Boolean)
      .join('\n\n');
    if (text.length > 16000 || containsSecret(owner.title + '\n' + text)) continue;
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          grant,
          task.taskId,
          record.phase,
          record.ended,
          policy,
          state.revision,
          members,
          text,
          record.tasks.map((t) => [
            t.taskId,
            t.sessionId,
            t.phase,
            t.evidence,
            t.round?.id,
            t.round?.head,
            t.round?.verification,
            t.reassigned,
          ]),
        ]),
      )
      .digest('hex');
    offers.push({ taskId: task.taskId, revision, members, text });
  }
  return offers;
}
