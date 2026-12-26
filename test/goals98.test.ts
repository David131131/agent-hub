import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hub, type Plan } from '../src/core/index.js';
import { LeadCoordinator } from '../desktop/electron/coordination.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { GoalActivity } from '../desktop/electron/goals/notice.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import type { GoalPolicy } from '../desktop/src/shared/goals.js';
import { makeRepo, tempDir, MockAdapter } from './helpers.js';
import type {
  CoordinationSetup,
  CoordinationRecord,
  CoordinationAction,
} from '../desktop/src/shared/coordination.js';

let dir: string,
  home: string,
  projects: ProjectSessions,
  work: WorkCenter,
  lead: LeadCoordinator,
  worker: MockAdapter;
let plan: Plan, cid: string, mid: string;
let confirm: (s: string) => Promise<boolean>;
let writes: string[][];
let invalid = false;
let hold: Promise<void> | undefined;
let askForHelp = false;
let noChange = false;
let addPlaceholder = false;
let reviewer: MockAdapter;
async function open() {
  reviewer = new MockAdapter('claude', (_p, o) => {
    if (!noChange) throw Error('Unexpected reassignment dispatch');
    writeFileSync(join(o.cwd, 'backup.js'), 'export default 1');
    return { sessionId: randomUUID(), text: 'done', tokens: 4 };
  });
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex: worker, claude: reviewer } }),
    async () => true,
  );
  await projects.open(dir);
  work = new WorkCenter(projects, async (_dir, detail) => {
    if (askForHelp && detail.includes('请核对协助答复')) return true;
    throw Error('duplicate delegation confirmation');
  });
  projects.coordinating = (d) => work.isCoordinating(d);
  lead = new LeadCoordinator(projects, work, (s) => confirm(s));
}
async function prepare(message = '给记账应用增加账单搜索') {
  await projects.chat(dir, message);
  const s = projects.states[0];
  cid = s.conversationId;
  mid = s.messages.at(-1)!.id;
  const result = (await act({ type: 'prepare' })) as CoordinationSetup;
  expect(result.suggested.tasks[0].member).toBe('codex');
  return result;
}
function act(input: CoordinationAction) {
  return lead.handle(dir, cid, mid, input);
}
async function finish(id: string) {
  await vi.waitFor(() => expect(work.isCoordinating(dir)).toBe(false), { timeout: 30000 });
  return (await act({ type: 'status', id })) as CoordinationRecord;
}
beforeEach(async () => {
  home = tempDir();
  dir = makeRepo();
  invalid = false;
  askForHelp = false;
  noChange = false;
  addPlaceholder=false;
  writes = [];
  hold = undefined;
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false }),
  );
  plan = {
    goal: '账单搜索',
    summary: '增加搜索',
    tasks: [
      {
        id: 'a',
        title: '筛选账单',
        type: 'backend',
        instructions: '新增 search.js',
        acceptance: '能找到午餐',
        dependsOn: [],
      },
    ],
  };
  worker = new MockAdapter(
    'codex',
    async (_p, o) => {
      if (o.mode !== 'worker') return { text: JSON.stringify({ reply: '已整理分工', plan }) };
      writes.push([1, 2, 3].map((i) => 'stage-' + i + '.json').filter((f) => existsSync(join(o.cwd, f))));
      if (hold) await hold;
      if (askForHelp && !o.resumeId)
        return {
          sessionId: randomUUID(),
          text: 'AGENT_HUB_REQUEST {"kind":"choice","question":"显示范围？","options":["全部","活跃"]}',
          tokens: 3,
        };
      if (noChange) return { sessionId: randomUUID(), text: 'no change', tokens: 3 };
      if(addPlaceholder && writes.length===1)
        writeFileSync(join(o.cwd,'phase.test.js'),"assert.equal(result, 'NOT_IMPLEMENTED');");
      const file = join(o.cwd, 'stage-' + (o.resumeId ? 1 : writes.length) + '.json');
      writeFileSync(file, invalid && !o.resumeId ? '{' : JSON.stringify({ stage: writes.length }));
      return { sessionId: o.resumeId ?? randomUUID(), text: 'ok', tokens: 8 };
    },
    { version: 'codex-cli 0.179.0' },
  );
  confirm = async () => true;
  await open();
});
afterEach(async () => {
  work.stopAllCoordinations();
  projects.stopAll();
  await vi.waitFor(() => expect(work.isCoordinating(dir)).toBe(false), { timeout: 30000 });
  vi.unstubAllEnvs();
  for (const p of [home, dir]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
});

async function start(n: number, mode: GoalPolicy['mode'] = 'auto', tokenAlert = 0) {
  const sample = plan.tasks[0];
  plan.tasks = Array.from({ length: n }, (_, i) => ({
    ...sample,
    id: 't' + i,
    title: '账单第' + i + '阶段',
    dependsOn: i ? ['t' + (i - 1)] : [],
  }));
  const { revision, suggested } = await prepare();
  const choice = {
    ...suggested,
    tokenAlert,
    afterFirst: n > 1,
    combine: false,
    autonomy: { mode, repairs: 1, adjustments: 1, handoffs: 0, backups: [] },
  };
  const cmd = { type: 'start', revision, choice } as const;
  validateIpc('hub:coordinate', [dir, cid, mid, cmd]);
  return ((await act(cmd)) as CoordinationRecord).grant.id;
}
async function pending(id: string, phase = 'waiting') {
  return await vi.waitFor(
    async () => {
      const record = (await act({ type: 'status', id })) as CoordinationRecord;
      expect(record.progress?.state, record.message).toBe(phase);
      return record.progress!;
    },
    { timeout: 15000, interval: 100 },
  );
}
it('passes the approved candidate through three independent native sessions and leaves the original untouched', async () => {
  const id = await start(3);
  const result = await finish(id);
  expect(
    result.phase,
    JSON.stringify([result.message, result.progress, result.tasks.map((t) => [t.message, t.evidence])]),
  ).toBe('completed');
  expect(writes).toEqual([[], ['stage-1.json'], ['stage-1.json', 'stage-2.json']]);
  expect(result.progress?.done).toEqual(['t0', 't1', 't2']);
  expect(result.calls).toBe(3);
  expect(new Set(worker.calls.slice(1).map((c) => c.opts.cwd)).size).toBe(3);
  expect(worker.calls.slice(1).some((c) => c.opts.resumeId)).toBe(false);
  expect(existsSync(join(dir, 'stage-1.json'))).toBe(false);
  await open();
  expect((await finish(id)).progress?.state).toBe('review');
  expect(work.savedGoals(dir, cid, new Map([[id, mid]]))[0]).toMatchObject({
    id,
    kind: 'review',
    runId: result.tasks[2].round?.id,
  });
  expect(writes).toHaveLength(3);
});
it('waits once at the boundary and rejects stale decisions without repeating calls', async () => {
  const id = await start(2, 'confirm');
  const { revision } = await pending(id);
  expect(work.activeGoal(dir)?.entry).toMatchObject({ id, kind: 'decision', messageId: mid });
  expect(writes).toHaveLength(1);
  const answer = { type: 'goal', id, revision, action: 'resume' } as const;
  await act(answer);
  await expect(act(answer)).rejects.toThrow();
  expect((await finish(id)).phase).toBe('completed');
  expect(writes).toHaveLength(2);
});
it('leaves a running native call alone on pause, then respects a takeover', async () => {
  let release!: () => void;
  hold = new Promise((resolve) => {
    release = resolve;
  });
  try {
    const id = await start(2);
    await vi.waitFor(() => expect(writes).toHaveLength(1), { timeout: 10000 });
    const running = await pending(id, 'running');
    await act({ type: 'goal', id, action: 'pause', revision: running.revision });
    release();
    const paused = await pending(id, 'paused');
    await act({ type: 'goal', id, action: 'takeover', revision: paused.revision });
    expect((await finish(id)).phase).toBe('stopped');
    expect(writes).toHaveLength(1);
  } finally {
    release();
  }
});
it('never consumes a second call after the token reminder is declined', async () => {
  let count = 0;
  confirm = async () => ++count === 1;
  const result = await finish(await start(2, 'auto', 5));
  expect(count).toBe(2);
  expect(result.phase).not.toBe('completed');
  expect(result.calls).toBe(1);
  expect(writes).toHaveLength(1);
});
it('repairs a verifiable failure on the same native thread before review', async () => {
  invalid = true;
  const result = await finish(await start(1));
  expect(result.phase, JSON.stringify([result.message, result.tasks[0].message, result.progress])).toBe(
    'completed',
  );
  expect(result.progress?.repairs).toBe(1);
  expect(worker.calls[2].opts.resumeId).toBeTruthy();
  expect(worker.calls[2].opts.cwd).toBe(worker.calls[1].opts.cwd);
  expect(result.calls).toBe(2);
});

it('recovers only a confirmed checkpoint after a restart, never an ambiguous dispatch', async () => {
  const id = await start(2, 'confirm');
  const { revision } = await pending(id);
  const file = join(workspacePaths(dir).workSessions, 'coordination', id + '.json');
  const saved = readFileSync(file, 'utf8');
  work.stopAllCoordinations();
  await finish(id);
  const snapshot = JSON.parse(saved);
  snapshot.progress.state = 'running';
  snapshot.progress.canResume = false;
  writeFileSync(file, JSON.stringify(snapshot));
  await open();
  const recover = { type: 'goal', id, action: 'recover', revision } as const;
  expect((await finish(id)).progress?.canRecover).toBe(false);
  await expect(act(recover)).rejects.toThrow();
  writeFileSync(file, saved);
  await open();
  expect((await finish(id)).progress?.canRecover).toBe(true);
  confirm = async () => false;
  await expect(act(recover)).rejects.toThrow();
  expect(writes).toHaveLength(1);
  confirm = async () => true;
  await act(recover);
  const fresh = await finish(id);
  expect(fresh.phase, fresh.message).toBe('completed');
  expect(fresh.calls).toBe(2);
  expect(writes).toEqual([[], ['stage-1.json']]);
  await expect(act(recover)).rejects.toThrow();
});
it('uses only a previously authorized backup in a new session when a no-op is acknowledged', async () => {
  noChange = true;
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'codex', enabledAgents: ['codex', 'claude'], review: false }),
  );
  await open();
  const { revision, suggested } = await prepare();
  const choice = {
    ...suggested,
    callLimit: 2,
    autonomy: { mode: 'smart' as const, repairs: 0, adjustments: 1, handoffs: 1, backups: ['claude' as const] },
  };
  const { grant } = (await act({ type: 'start', revision, choice })) as CoordinationRecord;
  const gate = await pending(grant.id);
  expect(gate.decision).toBe('handoff');
  expect(reviewer.calls).toHaveLength(0);
  await act({ type: 'goal', id: grant.id, action: 'resume', revision: gate.revision });
  const done = await finish(grant.id);
  expect(done.phase, done.message).toBe('completed');
  expect(done.progress?.handoffs).toBe(1);
  expect(done.progress?.events.find((e) => e.kind === 'handoff')).toMatchObject({
    member: 'claude',
    sessionId: done.tasks[0].sessionId,
  });
  expect(reviewer.calls).toHaveLength(1);
  expect(reviewer.calls[0].opts.resumeId).toBeUndefined();
  expect(reviewer.calls[0].opts.cwd).not.toBe(worker.calls[1].opts.cwd);
  expect(done.calls).toBe(2);
});
it('rejects fabricated events, uncontrolled recipients and excess stages at the preload boundary', () => {
  const id = randomUUID();
  expect(() => validateIpc('hub:goalInbox', [{ type: 'dismiss', id, dir }])).toThrow();
  const action = { type: 'goal', action: 'resume', id, revision: 1 };
  expect(() => validateIpc('hub:coordinate', [dir, 'a', 'b', { ...action, member: 'claude' }])).toThrow();
  const cmd = {
    type: 'start',
    revision: '1'.repeat(64),
    choice: {
      tasks: Array.from({ length: 9 }, (_, i) => ({ taskId: String(i), member: 'codex', title: 'stage' })),
      autonomy: { mode: 'auto', repairs: 1, handoffs: 0, backups: [], adjustments: 1 },
      afterFirst: true,
      combine: false,
      minutes: 10,
      callLimit: 10,
    },
  };
  expect(() => validateIpc('hub:coordinate', [dir, 'a', 'b', cmd])).toThrow();
});

it('notifies for a real assistance request and continues the same worker exactly once', async () => {
  askForHelp = true;
  const id = await start(1);
  await vi.waitFor(() => expect(projects.states[0].requests?.length).toBe(1), { timeout: 16000 });
  const request = projects.states[0].requests![0];
  const notice = work.activeGoal(dir)?.entry;
  expect(notice).toMatchObject({ id, kind: 'assistance', conversationId: cid, runId: request.repairId });
  expect(JSON.stringify(notice)).not.toContain('显示范围');
  expect(writes).toHaveLength(1);
  await projects.respond(dir, cid, { id: request.id, action: 'answer', selection: [1] }, async () => 'worktree');
  const done = await finish(id);
  expect(done.phase, done.tasks[0].message).toBe('completed');
  expect(done.calls).toBe(2);
  expect(worker.calls[2].opts.resumeId).toBeTruthy();
  expect(work.activeGoal(dir)).toBeUndefined();
});

it('never treats queueing, a sleeping computer or waiting for approval as silent work', () => {
  const activity = new GoalActivity();
  const round: WorkRound = {
    id: 'test',
    taskId: 'one',
    started: 0,
    phase: 'running',
    prompt: '',
    message: '',
    activity: [],
    files: [],
    checks: [],
  };
  for (let i = 0; i < 10; i++) expect(activity.sample(round, i * 30000)).toBe(false);
  expect(activity.sample(round, 300000)).toBe(true);
  round.lastToolAt = 301000;
  expect(activity.sample(round, 301000)).toBe(false);
  expect(activity.sample(round, 1000000)).toBe(false);
  for (let i = 1; i <= 20; i++)
    expect(activity.sample({ ...round, awaitingApproval: true }, 1000000 + i * 30000)).toBe(false);
  expect(activity.sample(round, 1610000)).toBe(false);
  for (let i = 1; i <= 20; i++)
    expect(activity.sample({ ...round, phase: 'waiting' }, 1610000 + i * 30000)).toBe(false);
  expect(activity.sample(round, 2220000)).toBe(false);
});
it('rechecks the project after waiting instead of consuming another call on changed source', async () => {
  const id = await start(2, 'confirm');
  const { revision } = await pending(id);
  writeFileSync(join(dir, 'user.txt'), 'unrelated');
  await act({ type: 'goal', id, action: 'resume', revision });
  const done = await finish(id);
  expect(done.phase).toBe('failed');
  expect(done.calls).toBe(1);
  expect(writes).toHaveLength(1);
  expect(readFileSync(join(dir, 'user.txt'), 'utf8')).toBe('unrelated');
});

it('keeps one authorized native session through linked stages and counts planning exactly once', async () => {
  plan.tasks.push({...plan.tasks[0],id:'b',title:'补充搜索用法',dependsOn:['a']});
  const {revision,suggested,strategy}=await prepare('分阶段实现账单搜索并补齐测试');
  expect(strategy?.recommended).toBe('continue');
  expect(strategy?.skills).toContain('strategy');
  const choice={...suggested,strategy:'continue',afterFirst:true,combine:false,
    autonomy:{mode:'auto',repairs:1,adjustments:0,handoffs:0,backups:[]}} as const;
  const input:CoordinationAction={type:'start',revision,choice:{...choice,autonomy:{...choice.autonomy,backups:[]}}};
  validateIpc('hub:coordinate',[dir,cid,mid,input]);
  const record=await act(input) as CoordinationRecord;
  const id=record.grant.id;
  const {revision:rev}=await pending(id); // no configured project check
  await act({type:'goal',id,revision:rev,action:'resume'});
  const final=await finish(id);
  expect(final.progress?.state,JSON.stringify(final.progress)).toBe('review');
  expect(final.tasks[0].sessionId).toBe(final.tasks[1].sessionId);
  expect(final.tasks[0].round?.id).not.toBe(final.tasks[1].round?.id);
  expect(writes).toEqual([[],['stage-1.json']]);
  expect(final.usage).toMatchObject({calls:3,planningCalls:1,tokens:16});
});

it('folds a long dependent plan into one authorized request without losing acceptance criteria',async()=>{
  plan.tasks.push({...plan.tasks[0],id:'b',title:'第二项',dependsOn:['a'],acceptance:'第二项验收'},
    {...plan.tasks[0],id:'c',title:'第三项',dependsOn:['b'],acceptance:'第三项验收'});
  const {revision,suggested}=await prepare();
  const cmd={type:'start',revision,choice:{...suggested,callLimit:1,afterFirst:false,combine:false,strategy:'solo'}} as const;
  validateIpc('hub:coordinate',[dir,cid,mid,cmd]);
  const {grant}=await act(cmd) as CoordinationRecord;
  const result=await finish(grant.id);
  expect(result.grant.tasks).toHaveLength(1);
  expect(result.grant.tasks[0].prompt).toContain('第三项验收');
  expect(writes).toHaveLength(1);
});

it('pauses even in auto before handing a temporary test expectation to the next developer',async()=>{
  addPlaceholder=true;
  const id=await start(2);
  const status=await pending(id);
  expect(status.reason).toContain('phase.test.js:1');
  expect(writes).toHaveLength(1);
  await act({type:'stop',id});
  await finish(id);
  expect(writes).toHaveLength(1);
});

it('puts all unexecuted stages in the same draft with no extra session or dispatch',async()=>{
  plan.tasks.push({...plan.tasks[0],id:'second',title:'第二步',instructions:'补齐文档',dependsOn:['a']});
  const {revision,suggested}=await prepare();
  const result=await act({type:'draft',revision,choice:{...suggested,strategy:'continue',afterFirst:true,combine:false,
    autonomy:{mode:'smart',repairs:1,adjustments:0,handoffs:0,backups:[]}}}) as CoordinationRecord;
  expect(result.phase).toBe('draft');
  expect(new Set(result.tasks.map(t=>t.sessionId)).size).toBe(1);
  const list=work.command(dir,{type:'list'}).sessions;
  expect(list).toHaveLength(1);
  expect(list[0].draft).toContain('新增 search.js');
  expect(list[0].draft).toContain('补齐文档');
  expect(writes).toHaveLength(0);
});
