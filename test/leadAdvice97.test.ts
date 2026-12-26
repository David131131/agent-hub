import { describe, it, expect } from 'vitest';
import { planAdvice, progressAdvice, reassignmentOffers } from '../desktop/electron/leadAdvice.js';
import { leadIntent, progressQuery } from '../src/core/leadIntent.js';
import type { CoordinationRecord, CoordinationSetup, TaskGrant } from '../desktop/src/shared/coordination.js';
import type { WorkRound, WorkState, WorkMember } from '../desktop/src/shared/workSessions.js';
import type { Plan } from '../src/core/types.js';

const owner: WorkMember = { id: 'codex', label: 'Codex', engine: 'native', fingerprint: 'a', resume: 'native' };
const peer: WorkMember = { ...owner, id: 'gemini', fingerprint: 'b' };
const task: TaskGrant = {
  taskId: 'a',
  title: 'Search',
  member: 'codex',
  fingerprint: 'a',
  label: 'Codex',
  prompt: 'Update search',
  reason: '',
  acceptance: 'Show matches',
};
const now = 1_000_000;
function running(): CoordinationRecord {
  const round: WorkRound = {
    id: 'r',
    taskId: 'a',
    prompt: task.prompt,
    started: 1,
    message: '',
    files: [],
    checks: [],
    activity: [],
    phase: 'running',
  };
  return {
    phase: 'running',
    started: 1,
    message: '',
    calls: 1,
    grant: {
      id: 'test',
      projectKey: 'key',
      messageId: 'mid',
      conversationId: 'cid',
      tasks: [{ ...task }],
      revision: 'abc',
      base: 'base',
      ref: 'ref',
      goal: 'search',
      afterFirst: false,
      combine: false,
      callLimit: 4,
      minutes: 5,
      expiresAt: 2_000_000,
    },
    tasks: [{ taskId: 'a', sessionId: 'one', phase: 'running', message: '', round }],
  };
}
function ready() {
  const record = running();
  const t = record.tasks[0];
  record.ended = now;
  record.phase = 'completed';
  t.phase = 'pending';
  t.evidence = 'current';
  Object.assign(t.round!, {
    head: 'first',
    ended: now,
    phase: 'pending',
    verification: 'passed',
    checks: [{ state: 'passed', name: 'test' }],
  });
  return record;
}
const kinds = (record: CoordinationRecord) => progressAdvice(record, now).signals.map((s) => s.kind);

describe('Lead scope and status', () => {
  it.each([
    '先别开工',
    '先不干活，和我讨论一下',
    '先和我聊聊',
    '只做分析',
    '请先给建议',
    'Just review this',
    'Don’t start coding',
    'Hold off on implementation',
  ])('recognizes discussion: %s', (m) => expect(leadIntent(m)).toBe('discuss'));
  it.each(['先出一个计划，先别开工', '给个方案先别开始', 'Plan only', 'Give me a plan first'])(
    'preserves plan only: %s',
    (m) => expect(leadIntent(m)).toBe('plan'),
  );
  it.each(['开工吧', '按计划开始工作', 'Add a status page', 'Review and implement the change'])(
    'preserves normal flow: %s',
    (m) => expect(leadIntent(m)).toBe('normal'),
  );
  it.each([
    '进度如何？',
    '任务卡在哪了',
    '现在做到哪一步了',
    '/progress',
    '/status',
    'Status update?',
    'How is it going?',
  ])('answers locally: %s', (m) => expect(progressQuery(m)).toBe(true));
  it.each([
    '查一下进度然后继续',
    '进度条改成蓝色',
    'status update and deploy',
    '/progress with options',
    'why is this test failing?',
  ])('never swallows a new task: %s', (m) => expect(progressQuery(m)).toBe(false));
  it('identifies duplicate work independently of shared writes, and never edits the plan', () => {
    const a: Plan['tasks'][number] = {
      id: 'a',
      type: 'backend',
      title: '表格',
      instructions: '修改 src/data.ts',
      dependsOn: [],
    };
    const plan: Plan = {
      goal: 'g',
      summary: 's',
      tasks: [a, { ...a, id: 'b', title: '导出', instructions: ' 修改   src/data.ts。' }],
    };
    const copy = structuredClone(plan);
    const setup: Pick<CoordinationSetup, 'suggested' | 'remaining'> = {
      suggested: { ...running().grant, tasks: [task, { ...task, taskId: 'b' }], afterFirst: true },
      remaining: 1,
    };
    const advice = planAdvice(plan, setup);
    expect(advice.strategy).toBe('sequence');
    expect(advice.signals.map((s) => s.kind)).toEqual(['duplicate', 'overlap', 'noCriteria', 'noCriteria', 'budget']);
    expect(advice.signals[1].files).toEqual(['src/data.ts']);
    expect(plan).toEqual(copy);
    plan.tasks[1].instructions = '只读 src/data.ts';
    expect(planAdvice(plan, setup).signals.map((s) => s.kind)).not.toContain('overlap');
  });
  it('distinguishes assistance, native queues, approval and inactivity', () => {
    const record = running(),
      t = record.tasks[0],
      r = t.round!;
    expect(kinds(record)).toEqual(['quiet']);
    r.lastToolAt = now - 299999;
    expect(kinds(record)).toEqual(['running']);
    r.awaitingApproval = true;
    expect(kinds(record)).toEqual(['confirmation']);
    r.awaitingApproval = false;
    t.phase = 'waiting';
    expect(kinds(record)).toEqual(['waiting']);
    t.phase = 'queued';
    expect(kinds(record)).toEqual(['running']);
    t.phase = 'checking';
    expect(kinds(record)).toEqual(['running']);
    record.unreportedCalls = 1;
    record.grant.tokenAlert = 100;
    record.reportedTokens = 100;
    expect(kinds(record)).toEqual(['budget', 'unknownUsage']);
  });
  it('never promotes summaries, partial checks, supplemental checks or old versions', () => {
    const rec = ready(),
      t = rec.tasks[0],
      r = t.round!;
    const state = () => progressAdvice(rec).criteria[0].state;
    expect(state()).toBe('checksPassed');
    r.answer = 'All goals passed';
    r.recheck = { head: 'first', at: now, checks: r.checks };
    r.checks = [];
    expect(state()).toBe('manual');
    r.checks = [{ name: 'test', state: 'skipped' }];
    expect(state()).toBe('manual');
    r.checks = [{ name: 'test', state: 'failed' }];
    expect(state()).toBe('failed');
    t.evidence = 'unknown';
    expect(state()).toBe('unchecked');
    t.evidence = 'stale';
    expect(state()).toBe('outdated');
    expect(kinds(rec)).toEqual(['stale']);
  });
  it('attributes a combined check only to the two exact inputs', () => {
    const rec = ready();
    rec.grant.combine = true;
    rec.grant.tasks.push({ ...task, taskId: 'b' });
    const other = structuredClone(rec.tasks[0]);
    other.taskId = 'b';
    other.round!.head = 'second';
    other.round!.id = 's';
    rec.tasks.push(other);
    rec.combination = {
      id: 'combo',
      phase: 'pending',
      message: '',
      head: 'third',
      inputs: ['r', 's'],
      heads: ['first', 'second'],
      checks: [{ name: 'build', state: 'failed' }],
      verification: 'failed',
      files: [],
      overlaps: [],
    };
    expect(progressAdvice(rec).criteria.map((row) => [row.head, row.state])).toEqual([
      ['third', 'failed'],
      ['third', 'failed'],
    ]);
    rec.combination.heads[1] = 'unrelated';
    expect(kinds(rec)).toContain('stale');
    expect(progressAdvice(rec).criteria.map((row) => row.head)).toEqual(['first', 'second']);
  });
  it('prevents a handoff on a stale member, ambiguous delivery or secret', () => {
    const rec = ready(),
      t = rec.tasks[0],
      r = t.round!;
    r.verification = 'failed';
    const state: WorkState = {
      projectKey: 'key',
      revision: 1,
      members: [owner, peer],
      sessions: [
        {
          id: 'one',
          member: owner,
          title: 'Search',
          draft: 'PRIVATE',
          updated: 1,
          candidateId: 'r',
          rounds: [r],
        },
      ],
    };
    const offers = () => reassignmentOffers(rec, state, 'ask');
    expect(offers()[0].text).not.toContain('PRIVATE');
    r.guidance = [{ id: 'g', at: now, text: 'note', status: 'unknown' }];
    expect(kinds(rec)[0]).toBe('deliveryUnknown');
    expect(offers()).toHaveLength(0);
    r.guidance = [];
    state.members = [{ ...owner, fingerprint: 'b' }, peer];
    expect(offers()).toHaveLength(0);
    state.members = [owner, peer];
    rec.grant.tasks[0].prompt = 'password=private';
    expect(offers()).toHaveLength(0);
  });
});
