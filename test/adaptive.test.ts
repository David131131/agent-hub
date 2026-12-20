import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  ConfigSchema,
  Hub,
  applyProposal,
  executePlan,
  failedRetry,
  interrupted,
  normalizePlan,
  planWaves,
  reviewNextWave,
  type AgentId,
  type HubEvent,
  type TaskResult,
  type AgentRunOptions,
} from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { getHistoricalRunDetail } from '../desktop/electron/runs.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { MockAdapter, makeRepo, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

const task = (id: string, dependsOn: string[] = []) => ({
  id,
  title: id,
  type: 'backend',
  instructions: 'write ' + id,
  acceptance: 'produce ' + id,
  dependsOn,
});
const plan = normalizePlan({
  goal: 'test',
  summary: 'project',
  tasks: [task('api'), task('ui', ['api']), task('types', ['api'])],
}).plan!;
const change = { taskId: 'ui', note: 'Use user_id from types.txt', addDependencies: ['types'] };
const proposal = { reason: 'The API uses user_id', changes: [change] };
const available = new Set<AgentId>(['claude', 'codex', 'gemini']);
const api: TaskResult = {
  task: plan.tasks[0],
  agent: 'codex',
  assignReason: 'test',
  ok: true,
  status: 'done',
  durationMs: 1,
  filesChanged: ['api.txt'],
  text: 'user_id',
};
const results = new Map([['api', api]]);
const worker = (prompt: string, opts: AgentRunOptions) => {
  const id = /你的任务：(\w+)/.exec(prompt)![1];
  writeFileSync(join(opts.cwd, id + '.txt'), id);
  return { text: id === 'api' ? 'field user_id' : id + ' done' };
};
function setup(cwd: string, claude: MockAdapter, cap = 1) {
  return {
    cwd,
    config: ConfigSchema.parse({ adaptivePlanning: { enabled: true, maxReviews: cap }, review: false }),
    available,
    adapters: { codex: new MockAdapter('codex', worker), gemini: new MockAdapter('gemini', worker), claude },
  };
}

describe('constrained changes to upcoming waves', () => {
  it('keeps original requirements, changes only pending tasks and reschedules their actual dependencies', () => {
    const revised = applyProposal(plan, results, proposal);
    expect(planWaves(revised.plan).map((w) => w.map((t) => t.id))).toEqual([['api'], ['types'], ['ui']]);
    expect(revised.plan.tasks[0]).toEqual(api.task);
    expect(revised.plan.tasks[1]).toMatchObject({
      type: 'backend',
      acceptance: 'produce ui',
      dependsOn: ['api', 'types'],
    });
    expect(revised.plan.tasks[1].instructions).toContain('write ui');
    expect(revised.plan.tasks[1].instructions).toContain(change.note);
    expect(applyProposal(revised.plan, results, proposal).changes).toEqual([]);
    expect(plan.tasks[1].dependsOn).toEqual(['api']);
  });

  it('rejects invalid batches atomically and never unblocks a failed dependency', () => {
    for (const changes of [
      [change, { ...change, taskId: 'api' }],
      [{ ...change, taskId: 'unknown' }],
      [change, change],
      [change, { ...change, taskId: 'types', addDependencies: ['ui'] }],
      [{ ...change, addDependencies: ['ui'] }],
      [{ ...change, addDependencies: ['missing'] }],
      [{ ...change, note: 'x'.repeat(1001) }],
      [{ ...change, dependsOn: [] }],
      [{ ...change, agent: 'gemini' }],
      [{ ...change, acceptance: 'removed' }],
    ])
      expect(() => applyProposal(plan, results, { ...proposal, changes })).toThrow();
    expect(() => applyProposal(plan, new Map([['api', { ...api, ok: false }]]), proposal)).toThrow();
    expect(plan.tasks[1].instructions).toEqual('write ui');
  });

  it('keeps the existing plan when no edits are needed, the response is malformed, or the reviewer fails', async () => {
    for (const [value, status] of [
      [{ reason: 'ok', changes: [] }, 'unchanged'],
      [{}, 'rejected'],
      [null, 'unavailable'],
    ] as const) {
      const adapter = new MockAdapter('codex', () => {
        if (!value) throw new Error('offline');
        return { text: JSON.stringify(value) };
      });
      const next = await reviewNextWave({ plan, results, adapter, afterWave: 1, waveIds: ['api'], timeoutMs: 300_000 });
      expect(next.review.status).toBe(status);
      expect(next.plan).toEqual(plan);
      const { opts } = adapter.calls[0];
      expect(opts).toMatchObject({ mode: 'readonly', timeoutMs: 90000 });
      expect(opts.resumeId).toBeUndefined();
      expect(existsSync(opts.cwd)).toBe(false);
      expect(opts.schema).toMatchObject({ additionalProperties: false, required: ['reason', 'changes'] });
    }
  });
});

describe('adaptive execution', () => {
  it('updates worker prompts and ordering, honors a manual assignment, preserves the approved plan and caps reviews', async () => {
    const cwd = makeRepo();
    const lead = new MockAdapter('claude', () => ({ structured: proposal }));
    const opts = setup(cwd, lead);
    const events: HubEvent[] = [];
    const run = await executePlan(plan, { ...opts, overrides: { ui: 'gemini' }, onEvent: (e) => events.push(e) });
    expect(run.ok, run.delivery?.error).toBe(true);
    expect(lead.calls).toHaveLength(1);
    expect(JSON.parse(lead.calls[0].prompt).finished[0]).toMatchObject({
      summary: 'field user_id',
      files: ['api.txt'],
    });
    expect(events.filter((e) => e.type === 'task-start').map((e) => e.taskId)).toEqual(['api', 'types', 'ui']);
    expect(events.filter((e) => e.type === 'plan-review')).toHaveLength(1);
    expect(opts.adapters.gemini.calls[0].prompt).toContain(change.note);
    expect(opts.adapters.gemini.calls[0].prompt).toContain('types done');
    expect(run.planReviews).toMatchObject([{ status: 'applied', changes: [change] }]);
    expect(JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8')).plan).toEqual(plan);
    expect(getHistoricalRunDetail(run.runId)?.plan).toEqual(run.effectivePlan);
    expect(JSON.parse(readFileSync(join(run.logDir, 'checkpoint.json'), 'utf8')).effectivePlan).toEqual(
      run.effectivePlan,
    );
  }, 15000);

  it('does not call the reviewer by default, with explicit opt-out, in place, after the last batch or when all pending work is blocked', async () => {
    expect(ConfigSchema.parse({}).adaptivePlanning).toEqual({ enabled: false, maxReviews: 2 });
    expect(ConfigSchema.safeParse({ adaptivePlanning: { maxReviews: 6 } }).success).toBe(false);
    const lead = new MockAdapter('claude', () => ({ structured: proposal }));
    const single = { ...plan, tasks: plan.tasks.slice(0, 1) };
    await executePlan(single, setup(makeRepo(), lead));
    await executePlan(plan, { ...setup(makeRepo(), lead), adaptive: false, overrides: { ui: 'gemini' } });
    await executePlan(plan, setup(tempDir(), lead));
    const opts = setup(makeRepo(), lead);
    opts.adapters.codex = new MockAdapter('codex', () => ({ ok: false, error: 'compile failed' }));
    const blocked = await executePlan(plan, opts);
    expect(blocked.results.map((r) => r.status)).toEqual(['failed', 'skipped', 'skipped']);
    expect(lead.calls).toHaveLength(0);
  }, 20000);

  it('does not publish a candidate or launch a later worker after cancellation during review', async () => {
    const ac = new AbortController();
    const cwd = makeRepo();
    const opts = setup(
      cwd,
      new MockAdapter('claude', () => {
        ac.abort();
        return { structured: proposal };
      }),
    );
    const run = await executePlan(plan, { ...opts, signal: ac.signal });
    expect(run.delivery?.outcome).toBe('cancelled');
    expect(run.planReviews?.[0].status).toBe('interrupted');
    expect(run.effectivePlan).toBeUndefined();
    expect(opts.adapters.codex.calls).toHaveLength(1);
    expect(existsSync(join(cwd, 'api.txt'))).toBe(false);
  }, 12000);

  it('continues with the original graph if an active Lead cannot provide a valid change', async () => {
    const cwd = makeRepo();
    const lead = new MockAdapter('claude', () => ({
      structured: { ...proposal, changes: [{ ...change, taskId: 'api' }] },
    }));
    const opts = setup(cwd, lead);
    const run = await executePlan(plan, { ...opts, overrides: { ui: 'gemini' } });
    expect(run.ok).toBe(true);
    expect(run.planReviews).toMatchObject([{ status: 'rejected', changes: [] }]);
    expect(run.effectivePlan).toBeUndefined();
    expect(opts.adapters.gemini.calls[0].prompt).not.toContain(change.note);
  }, 15000);

  it('retains revised instructions and successful dependency context for a manual retry', async () => {
    const cwd = makeRepo();
    const opts = setup(cwd, new MockAdapter('claude', () => ({ structured: proposal })));
    opts.adapters.codex = new MockAdapter('codex', (prompt, options) =>
      prompt.includes('你的任务：ui') ? { ok: false, error: 'failed' } : worker(prompt, options),
    );
    const run = await executePlan(plan, opts);
    expect(run.delivery?.outcome).toBe('partial');
    const retry = failedRetry(run.runId, cwd)!;
    expect(retry.plan.tasks.map((t) => t.id)).toEqual(['ui']);
    expect(retry.plan.tasks[0].instructions).toContain(change.note);
    expect(retry.plan.tasks[0].instructions).toContain('types done');
    const altered = structuredClone(run);
    altered.effectivePlan!.tasks[1].acceptance = 'changed';
    altered.results[1].task.acceptance = 'changed';
    writeFileSync(join(run.logDir, 'result.json'), JSON.stringify(altered));
    expect(failedRetry(run.runId, cwd)).toBeUndefined();
  }, 15000);

  it('restores the effective graph on process interruption without repeating the review or completed work', async () => {
    const cwd = makeRepo();
    const code = `
      import { executePlan, ConfigSchema } from './src/core/index.ts';
      import { writeFileSync } from 'node:fs';
      const codex = {id:'codex',run:async(p,o)=>{
        if (!p.includes('你的任务：api')) process.exit(22);
        writeFileSync(o.cwd+'/api.txt','x');return {ok:true,durationMs:1,text:'user_id'};
      }};
      const claude={id:'claude',run:async()=>({ok:true,structured:${JSON.stringify(proposal)}})};
      await executePlan(${JSON.stringify(plan)},{cwd:${JSON.stringify(cwd)},config:ConfigSchema.parse({adaptivePlanning:{enabled:true,maxReviews:1}}),
        adapters:{codex,claude},available:new Set(['codex','claude'])});`;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect(child.status, child.stderr).toBe(22);
    const [id] = readdirSync(join(process.env.AGENT_HUB_HOME!, 'runs'));
    const old = interrupted(id, cwd)!;
    expect(old.plan.tasks[1].dependsOn).toEqual(['api', 'types']);
    const file = join(old.data.logDir, 'checkpoint.json');
    const saved = readFileSync(file, 'utf8');
    const altered = JSON.parse(saved);
    altered.effectivePlan.tasks[1].instructions = 'unrecorded change';
    writeFileSync(file, JSON.stringify(altered));
    expect(interrupted(id, cwd)).toBeUndefined();
    const badReview = JSON.parse(saved);
    badReview.planReviews[0].agent = 'unknown';
    writeFileSync(file, JSON.stringify(badReview));
    expect(interrupted(id, cwd)).toBeUndefined();
    writeFileSync(file, saved);
    const lead = new MockAdapter('claude', () => ({ structured: proposal }));
    const opts = setup(cwd, lead, 4);
    const run = await executePlan(old.plan, { ...opts, resumeRunId: id });
    expect(run.ok, run.delivery?.error).toBe(true);
    expect(opts.adapters.codex.calls).toHaveLength(2);
    expect(lead.calls).toHaveLength(0);
    expect(run.planReviews).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(run.logDir, 'plan.json'), 'utf8')).plan).toEqual(plan);
    expect(run.effectivePlan).toEqual(old.plan);
    expect(readFileSync(join(cwd, 'api.txt'), 'utf8')).toBe('x');
  }, 20000);

  it('persists a per-plan opt-in and updates the desktop board, plan card and historical record together', async () => {
    const cwd = makeRepo();
    const claude = new MockAdapter('claude', (_, opts) =>
      opts.schema?.properties && 'changes' in (opts.schema.properties as object)
        ? { structured: proposal }
        : { structured: { reply: 'draft', plan } },
    );
    const { adapters } = setup(cwd, claude);
    const sessions = new ProjectSessions(
      () => {},
      (dir) => Hub.open(dir, { adapters }),
    );
    const { workspace } = await sessions.open(cwd);
    expect(workspace.state.meetingEnabled).toBe(false);
    await sessions.chat(cwd, 'draft');
    const messageId = workspace.state.messages.at(-1)!.id;
    sessions.action(cwd, { type: 'adaptive', messageId, enabled: true });
    expect(loadWorkspace(cwd)?.messages.at(-1)?.adaptive).toBe(true);
    await sessions.execute(cwd, messageId, undefined, async (_hub, _signal, _resume, _retry, limit) => {
      expect(limit).toBe(2);
      return 'worktree';
    });
    expect(workspace.state.liveTasks.map((t) => [t.task.id, t.waveIndex])).toEqual([
      ['api', 0],
      ['types', 1],
      ['ui', 2],
    ]);
    const saved = loadWorkspace(cwd)!;
    expect(saved.planReviews?.[0].status).toBe('applied');
    expect(saved.messages.find((m) => m.id === messageId)?.plan?.tasks[1].instructions).toContain(change.note);
    expect(saved.planReviews).toEqual(getHistoricalRunDetail(saved.runId!)?.result?.planReviews);
    expect(() => sessions.action(cwd, { type: 'adaptive', messageId, enabled: false })).toThrow();
  }, 15000);
});
