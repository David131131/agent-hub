import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AGENT_IDS,
  ConfigSchema,
  RoutingPool,
  assignAgent,
  chooseAgent,
  executePlan,
  hubHome,
  previewAssignments,
  projectHistory,
  remainingQuota,
  saveQuotaSnapshot,
  type PlannedTask,
  type AgentId,
} from '../src/core/index.js';
import { printPlan } from '../src/cli/ui.js';
import { MockAdapter, tempDir } from './helpers.js';

const cfg = ConfigSchema.parse({});
const all = new Set(AGENT_IDS);
const task = (id: string): PlannedTask => ({
  id,
  type: 'backend',
  title: id,
  instructions: 'write file',
  dependsOn: [],
});
const reading = (id: AgentId, fraction: number) => ({
  id,
  available: true,
  buckets: [{ window: '5h', remainingFraction: fraction }],
});

it('names the provider whose quota is shown on the plan', () => {
  const signals = { remaining: { codex: 43, claude: 76 } };
  expect(chooseAgent(task('a'), cfg, all, signals, 'codex').reason).toContain('Codex 额度剩余 43%');
  expect(chooseAgent(task('a'), cfg, all, signals, 'claude').reason).toContain('Claude 额度剩余 76%');
});

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('smart routing decisions', () => {
  it('uses the configured threshold, distinguishes unknown, low and exhausted, and preserves the preferred agent on ties', () => {
    const pick = (remaining: Partial<Record<AgentId, number>>) => chooseAgent(task('a'), cfg, all, { remaining });
    expect(pick({ claude: 100 }).agent).toBe('codex');
    expect(pick({ codex: 10 }).agent).toBe('codex');
    expect(pick({ codex: 10, gemini: 75 })).toMatchObject({ agent: 'gemini', reason: expect.stringContaining('10%') });
    expect(pick({ codex: 11, claude: 80 }).agent).toBe('codex');
    expect(pick({ codex: 0.01, claude: 0, gemini: 0 }).agent).toBe('codex');
    expect(pick({ codex: 0 }).agent).toBe('claude');
    expect(pick({ codex: 0, claude: 0, gemini: 0 }).noneAvailable).toBe(true);
    expect(() => assignAgent(task('a'), cfg, all, { remaining: { codex: 0, claude: 0, gemini: 0 } })).toThrow('额度');
    const custom = ConfigSchema.parse({ smartRouting: { reservePercent: 25 }, fallbackOrder: ['gemini'] });
    expect(assignAgent(task('a'), custom, all, { remaining: { codex: 20, gemini: 50 } }).agent).toBe('gemini');
    expect(() => assignAgent(task('a'), custom, new Set(['claude']))).toThrow();
  });

  it('balances only overlapping slots and does not mutate live counters', () => {
    const active = { claude: 1 };
    const waves = [[task('1'), task('2'), task('3')], [task('4')]];
    const assignments = previewAssignments(waves, { ...cfg, concurrency: 2 }, all, { active });
    expect([...assignments.values()].map((a) => a.agent)).toEqual(['codex', 'gemini', 'codex', 'codex']);
    expect(active).toEqual({ claude: 1 });
    expect(previewAssignments(waves, cfg, all, {}, undefined, 1).get('2')?.agent).toBe('codex');
    expect(previewAssignments([[task('constructor')]], cfg, all, {}, {}).get('constructor')?.agent).toBe('codex');
  });

  it('requires enough task-specific history, and supports explicit overrides and classic mode', () => {
    const history = { backend: { codex: { ok: 0, total: 2 } } };
    expect(assignAgent(task('a'), cfg, all, { history }).agent).toBe('codex');
    history.backend.codex = { ok: 2, total: 4 };
    expect(assignAgent(task('a'), cfg, all, { history }).agent).toBe('codex');
    history.backend.codex = { ok: 1, total: 4 };
    expect(assignAgent(task('a'), cfg, all, { history }).reason).toContain('1/4');
    expect(assignAgent({ ...task('a'), type: 'testing' }, cfg, all, { history }).agent).toBe('codex');
    const signals = { history, active: { codex: 4 }, remaining: { codex: 2, gemini: 80 } };
    expect(assignAgent(task('a'), cfg, all, signals, 'codex')).toMatchObject({
      agent: 'codex',
      reason: expect.stringContaining('手动'),
    });
    expect(() => assignAgent(task('a'), cfg, new Set(['claude']), signals, 'codex')).toThrow('指定');
    expect(() => assignAgent(task('a'), cfg, all, { remaining: { codex: 0 } }, 'codex')).toThrow('指定');
    const classic = ConfigSchema.parse({ smartRouting: { enabled: false } });
    expect(assignAgent(task('a'), classic, all, { ...signals, remaining: { codex: 0 } }).agent).toBe('codex');
    const off = ConfigSchema.parse({ smartRouting: { balanceLoad: false, useHistory: false } });
    expect(assignAgent(task('a'), off, all, { history, active: signals.active }).agent).toBe('codex');
  });
});

describe('routing inputs', () => {
  it('keeps other teams’ readings without renewing them on a partial refresh', () => {
    const at = Date.now();
    saveQuotaSnapshot(cfg, [reading('claude', 0)], at);
    saveQuotaSnapshot(cfg, [reading('codex', 0.75)], at + 60_000);
    expect(remainingQuota(cfg, at + 60_000)).toEqual({ claude: 0, codex: 75 });
    saveQuotaSnapshot(cfg, [reading('gemini', 0.25)], at + 90_000);
    expect(remainingQuota(cfg, at + 120_000)).toEqual({ codex: 75, gemini: 25 });
    saveQuotaSnapshot(cfg, [{...reading('codex', 0), available: false}], at + 125_000);
    expect(remainingQuota(cfg, at + 125_000)).toEqual({ gemini: 25 });
  });

  it('shares only fresh account windows for matching binaries and expires them individually', () => {
    const at = Date.now();
    const codex = reading('codex', 0.82);
    saveQuotaSnapshot(
      cfg,
      [
        {
          ...codex,
          buckets: [
            ...codex.buckets,
            { window: 'weekly', remainingFraction: 0, resetTime: new Date(at + 1000).toISOString() },
            { window: 'other', remainingFraction: 0 },
            { window: '5h', remainingFraction: NaN },
          ],
        },
        { ...reading('claude', 0), note: 'rate limited private note' },
        { ...reading('gemini', 0), available: false },
      ],
      at,
    );
    saveQuotaSnapshot(cfg, [reading('claude', 0)], at - 5);
    expect(remainingQuota(cfg, at)).toEqual({ codex: 0 });
    expect(remainingQuota(cfg, at + 1000)).toEqual({ codex: 82 });
    expect(remainingQuota(cfg, at + 120000)).toEqual({});
    expect(remainingQuota(ConfigSchema.parse({ agents: { codex: { bin: 'custom' } } }), at)).toEqual({});
    const file = join(hubHome(), readdirSync(hubHome())[0]);
    expect(readFileSync(file, 'utf8')).not.toContain('private');
    writeFileSync(file, 'invalid');
    expect(remainingQuota(cfg)).toEqual({});
  });

  it('uses only completed outcomes attributable to that agent and project', async () => {
    const cwd = tempDir();
    const store = (id: string, project: string, outcome: string, results: object[]) => {
      const dir = join(hubHome(), 'runs', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plan.json'), JSON.stringify({ cwd: project }));
      writeFileSync(join(dir, 'result.json'), JSON.stringify({ delivery: { outcome }, results }));
    };
    const fail = {
      task: task('a'),
      agent: 'codex',
      status: 'failed',
      durationMs: 5,
      ok: false,
      error: 'compile failed',
    };
    store('1', cwd, 'partial', [
      fail,
      fail,
      { ...fail, status: 'done', ok: true },
      { ...fail, status: 'skipped' },
      { ...fail, status: 'merge-failed' },
      { ...fail, status: 'held' },
      { ...fail, error: 'quota exhausted' },
      { ...fail, durationMs: 0 },
      { ...fail, error: 'please login' },
    ]);
    store('2', tempDir(), 'partial', [fail]);
    store('3', cwd, 'cancelled', [fail]);
    store('4', cwd, 'partial', []);
    writeFileSync(join(hubHome(), 'runs/4/result.json'), '{');
    expect(await projectHistory(cwd)).toEqual({ backend: { codex: { ok: 1, total: 3 } } });
    const signals = await new RoutingPool().snapshot(cwd, cfg);
    expect(assignAgent(task('a'), cfg, all, signals).agent).toBe('claude');
  });

  it('uses the same quota reason for CLI preview, dispatch, and saved logs', async () => {
    const cwd = tempDir();
    saveQuotaSnapshot(cfg, [reading('codex', 0.01), reading('gemini', 0.8)]);
    const plan = { goal: 'plan', summary: 'summary', tasks: [task('a')] };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await printPlan(plan, cfg, all, cwd);
    const gemini = new MockAdapter('gemini', (_, opts) => {
      writeFileSync(join(opts.cwd, 'a.txt'), 'a');
      return { text: 'done' };
    });
    const run = await executePlan(plan, {
      cwd,
      config: cfg,
      available: all,
      adapters: { gemini, claude: new MockAdapter('claude', () => ({})), codex: new MockAdapter('codex', () => ({})) },
    });
    const r = run.results[0];
    expect(r.agent).toBe('gemini');
    expect(r.assignReason).toContain('1%');
    expect(log.mock.calls.flat().join()).toContain(r.assignReason);
    expect(readFileSync(join(run.logDir, 'a-gemini.log'), 'utf8')).toContain(r.assignReason);
  });

  it('rejects an exhausted manual choice before starting a run, and records the final worker after a failed handoff', async () => {
    const cwd = tempDir();
    const routingPool = new RoutingPool();
    const plan = { goal: 'plan', summary: 'summary', tasks: [task('a')] };
    const codex = new MockAdapter('codex', () => ({ ok: false, error: 'quota exceeded' }));
    const claude = new MockAdapter('claude', () => {
      throw new Error('offline');
    });
    const opts = {
      cwd,
      config: cfg,
      available: all,
      routingPool,
      overrides: { a: 'codex' as const },
      adapters: { codex, claude, gemini: new MockAdapter('gemini', () => ({})) },
    };
    saveQuotaSnapshot(cfg, [reading('codex', 0)]);
    await expect(executePlan(plan, opts)).rejects.toThrow('指定');
    expect(codex.calls).toHaveLength(0);
    expect(readdirSync(hubHome())).not.toContain('runs');
    saveQuotaSnapshot(cfg, [reading('codex', 0.02)]);
    const run = await executePlan(plan, opts);
    expect(run.results[0]).toMatchObject({
      agent: 'claude',
      status: 'failed',
      error: 'offline',
      handoffHistory: [{ fromAgent: 'codex', toAgent: 'claude' }],
      assignReason: expect.stringContaining('手动指定'),
    });
    expect(routingPool.signals(cfg).active).toEqual({});
  });

  it('transfers reservations on quota handoff, skips exhausted workers on later tasks and releases after errors', async () => {
    const cwd = tempDir();
    const routingPool = new RoutingPool();
    const counts: object[] = [];
    const codex = new MockAdapter('codex', () => {
      counts.push(routingPool.signals(cfg).active!);
      return { ok: false, error: 'quota exceeded' };
    });
    const claude = new MockAdapter('claude', (_, opts) => {
      counts.push(routingPool.signals(cfg).active!);
      if (counts.length === 3) throw new Error('adapter crashed');
      writeFileSync(join(opts.cwd, 'a.txt'), 'a');
      return { text: 'done' };
    });
    const plan = { goal: 'plan', summary: 'summary', tasks: [task('a'), task('b')] };
    const run = await executePlan(plan, {
      cwd,
      config: cfg,
      available: all,
      routingPool,
      adapters: { codex, claude, gemini: new MockAdapter('gemini', () => ({})) },
    });
    expect(counts).toEqual([{ codex: 1 }, { claude: 1 }, { claude: 1 }]);
    expect(run.results[0].assignReason).toContain('额度交接');
    expect(run.results[1].error).toContain('crashed');
    expect(routingPool.signals(cfg).active).toEqual({});
  });
});
