import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { ConfigSchema, executePlan, normalizePlan, type AdapterMap, type HubEvent } from '../src/core/index.js';
import { ClaudeAdapter } from '../src/core/adapters/claude.js';
import type { Ask } from '../src/core/assistance.js';
import type { ExecuteOptions } from '../src/core/executor.js';
import { TaskControlDecision, TaskControls, type TaskAction, type TaskControlState } from '../src/core/taskControl.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { fakeBin, git, makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => { vi.stubEnv('AGENT_HUB_HOME', tempDir()); });
afterEach(() => vi.unstubAllEnvs());

const primary = { id: 'page', title: 'UI', type: 'frontend', instructions: '整理页面' };
const plan = normalizePlan({ tasks: [primary] }).plan!;
const siblings = normalizePlan({ tasks: [
  primary, { ...primary, id: 'api', type: 'backend' }, { ...primary, id: 'child', dependsOn: ['page'] },
] }).plan!;
const wait = (check: () => unknown) =>
  vi.waitFor(() => expect(check()).toBeTruthy(), { interval: 15, timeout: 12000 });
const aborted = (signal: AbortSignal) => new Promise<void>((resolve) =>
  signal.addEventListener('abort', () => resolve(), { once: true }));
const parked: Ask = async (_, signal) => {
  await aborted(signal);
  throw signal.reason;
};

function scenario(adapters: AdapterMap, extra: Partial<ExecuteOptions> = {}, tasks = plan) {
  const cwd = extra.cwd ?? makeRepo();
  const config = ConfigSchema.parse({
    review: false, maxTaskRetries: 0, smartRouting: { enabled: false },
    enabledAgents: ['claude', 'codex', 'ollama'], concurrency: 1,
    agents: { codex: { model: 'target-model' } },
  });
  const controls = new TaskControls();
  const events: HubEvent[] = [];
  const latest = new Map<string, TaskControlState>();
  const controller = new AbortController();
  const options: ExecuteOptions = {
    config, cwd, controls, adapters, available: new Set(config.enabledAgents),
    manualReview: true, signal: controller.signal, permissions: { mode: 'auto', assist: parked },
    onEvent: (event) => {
      events.push(event);
      if (event.type === 'task-control') latest.set(event.taskId, event.control);
    },
    ...extra,
  };
  const run = executePlan(tasks, options);
  onTestFinished(() => { controller.abort(); });
  const state = () => latest.get('page')!;
  const until = (phase: TaskControlState['phase']) => wait(() => state()?.phase === phase);
  const command = (action: TaskAction, agent?: TaskControlState['agent']) => {
    const { token, runId, taskId } = state();
    return () => controls.dispatch({ token, runId, taskId, action, agent });
  };
  return { cwd, config, events, controller, command, run, state, until };
}

it('pauses only one task, releases its slot, and resumes once after the old writer has actually exited', async () => {
  let exit!: () => void;
  const closing = new Promise<void>((resolve) => { exit = resolve; });
  const claude = new MockAdapter('claude', async (_, opts) => {
    const file = join(opts.cwd, 'page.txt');
    if (opts.usageTag?.taskId === 'child') {
      writeFileSync(join(opts.cwd, 'child.txt'), 'ready');
      return { text: 'child done' };
    }
    if (existsSync(file)) {
      writeFileSync(file, readFileSync(file, 'utf8') + ' continued');
      return { text: 'done' };
    }
    writeFileSync(file, 'draft');
    await aborted(opts.signal!);
    await closing;
    return { text: 'stale result' };
  });
  const codex = new MockAdapter('codex', (_, opts) => {
    writeFileSync(join(opts.cwd, 'api.txt'), 'ready');
    return { text: 'ready' };
  });
  const s = scenario({ claude, codex }, {}, siblings);
  await wait(() => claude.calls.length === 1);
  const pause = s.command('pause');
  pause();
  expect(s.state()).toMatchObject({ phase: 'pausing', actions: [] });
  expect(() => pause()).toThrow();
  expect(() => s.command('resume')()).toThrow();
  expect(s.controller.signal.aborted).toBe(false);
  expect(codex.calls).toHaveLength(0);
  exit();
  await s.until('paused');
  await wait(() => s.events.some((e) => e.type === 'task-prepared' && e.taskId === 'api'));
  const resume = s.command('resume');
  resume();
  expect(() => resume()).toThrow();
  const result = await s.run;
  expect(result.results.map((r) => r.status)).toEqual(['done', 'done', 'done']);
  expect(codex.calls).toHaveLength(1);
  expect(claude.calls[1].opts.cwd).toBe(claude.calls[0].opts.cwd);
  expect(claude.calls[1].opts.usageTag?.retry).toBe(true);
  expect(claude.calls[1].prompt).toContain('不要重复');
  expect(readFileSync(join(result.delivery!.candidateDir!, 'page.txt'), 'utf8')).toBe('draft continued');
  expect(s.state()).toMatchObject({ phase: 'disabled', actions: [] });
  expect(s.state().reason).toContain('合并');
  expect(() => resume()).toThrow();
});

it('stops a live CLI without discarding the isolated draft, the sibling or the enclosing run', async () => {
  const claude = new MockAdapter('claude', async (_, opts) => {
    writeFileSync(join(opts.cwd, 'draft.txt'), 'one');
    await aborted(opts.signal!);
    return { ok: false, error: 'stopped' };
  });
  const codex = new MockAdapter('codex', (_, opts) => {
    writeFileSync(join(opts.cwd, 'api.txt'), 'saved');
    return { text: 'ready' };
  });
  const s = scenario({ claude, codex }, {}, siblings);
  await wait(() => claude.calls.length);
  s.command('stop')();
  const result = await s.run;
  expect(s.controller.signal.aborted).toBe(false);
  expect(result.results.map((r) => r.status)).toEqual(['cancelled', 'done', 'skipped']);
  expect(readFileSync(join(result.results[0].keptWorktree!, 'draft.txt'), 'utf8')).toBe('one');
  expect(codex.calls).toHaveLength(1);
});

it('offers quota handoff only to the displayed writable recipient and never forwards private output', async () => {
  const claude = new MockAdapter('claude', (_, opts) => {
    writeFileSync(join(opts.cwd, 'draft'), 'partial');
    return { ok: false, text: 'private note', error: '429 rate limit private note', sessionId: 'private-session' };
  });
  const codex = new MockAdapter('codex', () => ({ text: 'done' }));
  const ollama = new MockAdapter('ollama', () => ({ text: 'read only' }));
  const ask = vi.fn(parked);
  const approve = vi.fn(async () => true);
  const s = scenario({ claude, codex, ollama }, { permissions: { mode: 'ask', assist: ask, approve } });
  await s.until('blocked');
  expect(s.state().issue?.kind).toBe('quota');
  expect(s.state().targets).toEqual([{ agent: 'codex', model: 'target-model', service: 'OpenAI' }]);
  expect(JSON.stringify(ask.mock.calls[0][0])).not.toContain('private');
  expect(codex.calls).toHaveLength(0);
  expect(() => s.command('handoff', 'ollama')()).toThrow();
  const handoff = s.command('handoff', 'codex');
  s.config.agents.codex.model = 'different-model';
  expect(() => handoff()).toThrow('接收方');
  s.config.agents.codex.model = 'target-model';
  handoff();
  expect(() => handoff()).toThrow();
  const result = await s.run;
  expect(ask.mock.calls[0][1].reason).toBeInstanceOf(TaskControlDecision);
  expect(approve).toHaveBeenCalledTimes(2);
  expect(result.results[0]).toMatchObject({
    status: 'done', agent: 'codex',
    handoffHistory: [{ fromAgent: 'claude', toAgent: 'codex', reason: '用户确认交接', partialFiles: ['draft'] }],
  });
  expect(ollama.calls).toHaveLength(0);
  expect(codex.calls).toHaveLength(1);
  expect(codex.calls[0].prompt).not.toContain('private');
  expect(codex.calls[0].opts).toMatchObject({ cwd: claude.calls[0].opts.cwd, usageTag: { handoff: true }, workerAccess: 'auto' });
  expect(codex.calls[0].opts.resumeId).toBeUndefined();
});

it('rechecks the budget and local-only mode at retry, then meters a single fresh call', async () => {
  const cwd = makeRepo();
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 1 });
  let n = 0;
  const claude = new MockAdapter('claude', (_, opts) => {
    if (++n === 1) return { ok: false, error: 'please log in', tokens: 50 };
    writeFileSync(join(opts.cwd, 'page.txt'), 'ready');
    return { text: 'success' };
  });
  const s = scenario(meteredAdapters(cwd, { claude }), { cwd, isolation: 'snapshot' });
  await s.until('blocked');
  expect(s.state().issue?.kind).toBe('login');
  const retry = s.command('retry');
  expect(() => retry()).toThrow('预算');
  saveUsageSettings(cwd, { mode: 'local-only', dailyLimit: 2 });
  expect(() => retry()).toThrow('仅本地');
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 2 });
  retry();
  expect(() => retry()).toThrow();
  expect((await s.run).results[0].status).toBe('done');
  expect((await usageReport(cwd)).today).toBe(2);
  expect(claude.calls[1].opts.usageTag).toMatchObject({ retry: true, handoff: false });
});

it('keeps private assistance answers and a one-turn privilege grant out of any manual retry', async () => {
  let n = 0;
  const claude = new MockAdapter('claude', (_, opts) => {
    if (++n === 1) return { text: 'AGENT_HUB_REQUEST {"kind":"permission","question":"允许本次操作？"}' };
    if (n === 2) return { ok: false, error: 'Permission denied' };
    writeFileSync(join(opts.cwd, 'page.txt'), 'ready');
    return { text: 'done' };
  });
  const codex = new MockAdapter('codex', () => ({ text: 'wrong' }));
  const assist: Ask = async (request, signal) => request.query.kind === 'permission'
    ? { text: 'private text', elevate: true } : parked(request, signal);
  const s = scenario({ claude, codex }, { permissions: { mode: 'auto', assist } });
  await s.until('blocked');
  expect(s.state().issue?.kind).toBe('permission');
  expect(s.state().targets).toEqual([]);
  expect(() => s.command('handoff', 'codex')()).toThrow();
  s.command('retry')();
  expect((await s.run).results[0].status).toBe('done');
  expect(claude.calls.map((c) => c.opts.workerAccess)).toEqual(['auto', 'full', 'auto']);
  expect(claude.calls[2].prompt).not.toContain('private text');
  expect(codex.calls).toHaveLength(0);
});

it.skipIf(process.platform === 'win32')('hands off a live subprocess only after its SIGINT cleanup has completed', async () => {
  const started = join(tempDir(), 'started');
  const bin = fakeBin(tempDir(), 'offline-cli', `
    const fs = require('node:fs');
    process.on('SIGINT', () => setTimeout(() => {
      fs.writeFileSync('saved.txt', 'stopped');
      process.exit(0);
    }, 50));
    fs.writeFileSync(${JSON.stringify(started)}, 'started');
    setInterval(() => {}, 500);
  `);
  const claude = new ClaudeAdapter({ ...ConfigSchema.parse({}).agents.claude, bin });
  let saved = '';
  const codex = new MockAdapter('codex', (_, opts) => {
    saved = readFileSync(join(opts.cwd, 'saved.txt'), 'utf8');
    return { text: 'done' };
  });
  const s = scenario({ claude, codex });
  await wait(() => existsSync(started));
  s.command('handoff', 'codex')();
  expect(s.state().phase).toBe('pausing');
  expect((await s.run).results[0].status).toBe('done');
  expect(saved).toBe('stopped');
  expect(codex.calls).toHaveLength(1);
});

it('never silently changes recipient in the original directory', async () => {
  const claude = new MockAdapter('claude', () => ({ ok: false, error: 'HTTP 429' }));
  const codex = new MockAdapter('codex', () => ({ text: 'wrong' }));
  const s = scenario({ claude, codex }, { isolation: 'in-place' });
  expect((await s.run).results[0].status).toBe('failed');
  expect(s.state()).toMatchObject({ phase: 'disabled', actions: [] });
  expect(s.state().reason).toContain('原目录');
  expect(() => s.command('handoff', 'codex')()).toThrow();
  expect(codex.calls).toHaveLength(0);
});

it('disallows handoff under full privileges and revokes blocked controls on a global stop', async () => {
  const claude = new MockAdapter('claude', () => { throw new Error('spawn cli ENOENT'); });
  const codex = new MockAdapter('codex', () => ({ text: 'wrong' }));
  const s = scenario({ claude, codex }, { permissions: { mode: 'full', assist: parked } });
  await s.until('blocked');
  expect(s.state().issue?.kind).toBe('dependency');
  expect(s.state().targets).toEqual([]);
  expect(s.state().reason).toContain('完整权限');
  const retry = s.command('retry');
  s.controller.abort();
  expect(() => retry()).toThrow();
  expect((await s.run).results[0].status).toBe('cancelled');
  expect(claude.calls).toHaveLength(1);
});

it('checks the recipient again after an approval prompt and rejects a change before dispatch', async () => {
  const claude = new MockAdapter('claude', () => ({ ok: false, error: 'HTTP 503' }));
  const codex = new MockAdapter('codex', () => ({ text: 'wrong' }));
  const approve = vi.fn(async () => true);
  const s = scenario({ claude, codex }, { permissions: { mode: 'ask', assist: parked, approve } });
  await s.until('blocked');
  approve.mockImplementationOnce(async () => {
    s.config.agents.codex.model = 'not-approved';
    return true;
  });
  s.command('handoff', 'codex')();
  const result = await s.run;
  expect(result.results[0].status).toBe('failed');
  expect(result.results[0].error).toContain('接收方');
  expect(codex.calls).toHaveLength(0);
});

it('refuses to resume if the worktree changed branch while parked', async () => {
  const claude = new MockAdapter('claude', () => ({ ok: false, error: 'command not found: vite' }));
  const s = scenario({ claude });
  await s.until('blocked');
  git(claude.calls[0].opts.cwd, 'switch', '-q', '-c', 'unrelated');
  s.command('retry')();
  const result = await s.run;
  expect(result.results[0].error).toContain('分支发生变化');
  expect(claude.calls).toHaveLength(1);
});

it('restores only the original blocked recipient through the existing assistance checkpoint', async () => {
  const claude = new MockAdapter('claude', (_, opts) => {
    writeFileSync(join(opts.cwd, 'draft.txt'), 'draft');
    return { ok: false, error: 'network error private detail' };
  });
  const s = scenario({ claude });
  await s.until('blocked');
  const runId = s.state().runId;
  const base = join(process.env.AGENT_HUB_HOME!, 'runs', runId);
  const file = join(base, 'checkpoint.json');
  const checkpoint = { ...JSON.parse(readFileSync(file, 'utf8')), pid: 2147483647 };
  expect(checkpoint.jobs.page.waiting.query.kind).toBe('manual');
  expect(JSON.stringify(checkpoint)).not.toContain('private detail');
  const retry = s.command('retry');
  s.command('stop')();
  expect((await s.run).results[0].status).toBe('cancelled');
  expect(() => retry()).toThrow();
  renameSync(join(base, 'result.json'), join(base, 'cancelled-fixture.json'));
  writeFileSync(file, JSON.stringify(checkpoint));
  const restore = new MockAdapter('claude', () => ({ text: 'continued' }));
  const assist = vi.fn(async () => ({ text: 'continue' }));
  const options = {
    cwd: s.cwd, resumeRunId: runId,
    permissions: { mode: 'auto' as const, assist },
  };
  const changed = ConfigSchema.parse({ review: false, agents: { claude: { model: 'changed' } } });
  await expect(scenario({ claude: restore }, { ...options, config: changed }).run).rejects.toThrow('接收方');
  expect(assist).not.toHaveBeenCalled();
  const resumed = scenario({ claude: restore }, options);
  expect((await resumed.run).results[0].status).toBe('done');
  expect(resumed.state().reason).toContain('恢复');
  expect(resumed.state().actions).toEqual([]);
  expect(assist).toHaveBeenCalledOnce();
  expect(restore.calls).toHaveLength(1);
  expect(restore.calls[0].opts.cwd).toBe(claude.calls[0].opts.cwd);
});
