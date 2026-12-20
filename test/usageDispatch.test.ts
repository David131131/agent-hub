import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { ConfigSchema, Hub, normalizePlan } from '../src/core/index.js';
import { BudgetExceeded, checkBudget, meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

it('refunds a local-only source rejection, then allows one actual inference without cloud fallback', async () => {
  const cwd = tempDir();
  saveUsageSettings(cwd, { mode: 'local-only', dailyLimit: 1 });
  let confirmed = false;
  const ollama = new MockAdapter('ollama', () => confirmed
    ? { ok: true, dispatched: true, structured: { reply: 'local', plan: null } }
    : { ok: false, dispatched: false, error: '模型来源未确认' });
  const cloud = new MockAdapter('claude', () => ({ text: 'unexpected' }));
  const hub = await Hub.open(cwd, {
    config: ConfigSchema.parse({ lead: 'ollama', enabledAgents: ['ollama', 'claude'] }),
    adapters: { ollama, claude: cloud },
  });
  await expect(hub.chat('first')).rejects.toThrow('来源未确认');
  expect(await usageReport(cwd)).toMatchObject({ today: 0, records: [] });
  expect(() => checkBudget(cwd)).not.toThrow();
  confirmed = true;
  await expect(hub.chat('second')).resolves.toMatchObject({ reply: 'local' });
  await expect(hub.chat('third')).rejects.toBeInstanceOf(BudgetExceeded);
  expect((await usageReport(cwd)).today).toBe(1);
  expect(ollama.calls).toHaveLength(2);
  expect(cloud.calls).toHaveLength(0);
});

it('reuses a released non-final slot exactly once while the other client is still running', async () => {
  const cwd = tempDir();
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 2 });
  const input = { cwd, mode: 'readonly' as const };
  let rejectBeforeDispatch!: () => void, complete!: () => void;
  const firstGate = new Promise<void>((resolve) => { rejectBeforeDispatch = resolve; });
  const secondGate = new Promise<void>((resolve) => { complete = resolve; });
  const base = new MockAdapter('compatible', async (prompt) => {
    if (prompt === 'first') {
      await firstGate;
      return { ok: false, dispatched: false, error: 'missing credentials' };
    }
    await secondGate;
    return { tokens: 100 };
  });
  const a = meteredAdapters(cwd, { compatible: base }).compatible!;
  const b = meteredAdapters(cwd, { compatible: base }).compatible!;
  const first = a.run('first', input);
  const second = b.run('second', input);
  try {
    await expect(a.run('too early', input)).rejects.toBeInstanceOf(BudgetExceeded);
    rejectBeforeDispatch();
    await first;
    expect((await usageReport(cwd)).today).toBe(1);
    saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 1 });
    await expect(a.run('lowered', input)).rejects.toBeInstanceOf(BudgetExceeded);
    saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 2 });
    const replacement = a.run('replacement', input);
    await expect(b.run('excess', input)).rejects.toBeInstanceOf(BudgetExceeded);
    complete();
    await Promise.all([second, replacement]);
    expect(base.calls).toHaveLength(3);
    expect(await usageReport(cwd)).toMatchObject({ today: 2, projects: [{ calls: 2, tokens: 200 }] });
  } finally {
    rejectBeforeDispatch();
    complete();
    await Promise.all([first, second]);
  }
});

it('admits only one process when two clients race for the last refunded slot', async () => {
  const cwd = tempDir();
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 1 });
  const blocked = new MockAdapter('compatible', () => ({ ok: false, error: 'missing key', dispatched: false }));
  await meteredAdapters(cwd, { compatible: blocked }).compatible!.run('blocked', { mode: 'readonly', cwd });
  const child = `
    import { BudgetExceeded, meteredAdapters } from './src/core/usageStore.ts';
    import { MockAdapter } from './test/helpers.ts';
    const cwd = ${JSON.stringify(cwd)};
    const adapter = new MockAdapter('claude', () => ({ text: 'done' }));
    try {
      await meteredAdapters(cwd, { claude: adapter }).claude.run('race', { mode: 'readonly', cwd });
      console.log('ran');
    } catch (error) {
      if (!(error instanceof BudgetExceeded) || adapter.calls.length !== 0) throw error;
      console.log('blocked');
    }
  `;
  const run = () => promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', child]);
  const clients = await Promise.all([run(), run()]);
  expect(clients.map((r) => r.stdout.trim()).sort()).toEqual(['blocked', 'ran']);
  expect(await usageReport(cwd)).toMatchObject({ today: 1, records: [{ agent: 'claude', result: 'ok' }] });
}, 20000);

it('counts a cancellation after dispatch, but releases one explicitly stopped before it', async () => {
  const cwd = tempDir();
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 1 });
  for (const dispatched of [false, true]) {
    const controller = new AbortController();
    const adapter = new MockAdapter('compatible', () => {
      controller.abort();
      return { ok: false, error: 'cancelled', dispatched };
    });
    await meteredAdapters(cwd, { compatible: adapter }).compatible!.run('try', {
      mode: 'readonly', cwd, signal: controller.signal,
    });
    expect((await usageReport(cwd)).today).toBe(Number(dispatched));
  }
  expect((await usageReport(cwd)).records).toMatchObject([{ result: 'cancelled' }]);
});

it('counts a truncated paid answer exactly once and retains unknown dispatch failures', async () => {
  const cwd = tempDir();
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 2 });
  const input = { mode: 'readonly' as const, cwd };
  const adapter = new MockAdapter('compatible', (prompt) => prompt === 'truncated'
    ? { ok: false, error: 'length', tokens: 1814, dispatched: true }
    : { ok: false, error: 'timeout' });
  const wrapped = meteredAdapters(cwd, meteredAdapters(cwd, { compatible: adapter })).compatible!;
  await wrapped.run('truncated', input);
  await wrapped.run('unknown', input);
  await expect(wrapped.run('extra', input)).rejects.toBeInstanceOf(BudgetExceeded);
  const report = await usageReport(cwd);
  expect(report).toMatchObject({ today: 2, projects: [{ calls: 2, tokens: 1814, reported: 1 }] });
  expect(report.records.map((r) => r.result)).toEqual(['failed', 'failed']);
});

it.each([undefined, 'ollama'] as const)(
  'reserves both repair rounds for writable members even with a read-only preferred setting (%s)',
  async (repairAgent) => {
    const cwd = makeRepo();
    saveUsageSettings(cwd, { mode: 'local-first', dailyLimit: 3 });
    const config = ConfigSchema.parse({
      enabledAgents: ['ollama', 'codex', 'claude'],
      fallbackOrder: ['ollama', 'codex', 'claude'],
      review: false,
      verification: { maxRepairRounds: 2, repairAgent },
    });
    const codex = new MockAdapter('codex', (_, opts) => {
      if (opts.usageTag?.kind === 'repair') return { ok: false, error: 'could not fix' };
      writeFileSync(join(opts.cwd, 'index.html'), '<img src="missing.png">');
      return { text: 'saved' };
    });
    const readonly = new MockAdapter('ollama', () => ({ text: 'unexpected' }));
    const claude = new MockAdapter('claude', (_, opts) => {
      writeFileSync(join(opts.cwd, 'index.html'), '<h1>Working</h1>');
      return { text: 'fixed' };
    });
    const hub = await Hub.open(cwd, { config, adapters: { codex, ollama: readonly, claude } });
    const plan = normalizePlan({ tasks: [{ id: 'page', title: 'Page', type: 'backend', instructions: 'save' }] }).plan!;
    const { run } = await hub.execute(plan);
    expect(run.delivery!.verification.repairs.map((r) => r.agent)).toEqual(['codex', 'claude']);
    expect(run.ok, run.delivery?.error).toBe(true);
    expect(readFileSync(join(cwd, 'index.html'), 'utf8')).toBe('<h1>Working</h1>');
    expect(readonly.calls).toHaveLength(0);
    expect((await usageReport(cwd)).records.map((r) => r.kind)).toEqual(['task', 'repair', 'repair']);
  },
  20000,
);

it('does not try a CLI configured with a read-only sandbox or a disabled writable member for repairs', async () => {
  const cwd = makeRepo();
  const plan = normalizePlan({ tasks: [{ id: 'page', title: 'Page', type: 'frontend', instructions: 'save' }] }).plan!;
  const config = ConfigSchema.parse({
    enabledAgents: ['codex', 'claude'],
    agents: { codex: { workerSandbox: 'read-only' } },
    fallbackOrder: ['gemini', 'codex', 'claude'],
    review: false,
    verification: { maxRepairRounds: 1, repairAgent: 'codex' },
  });
  const codex = new MockAdapter('codex', () => ({ text: 'unexpected' }));
  const gemini = new MockAdapter('gemini', () => ({ text: 'unexpected' }));
  const claude = new MockAdapter('claude', (_, opts) => {
    const html = opts.usageTag?.kind === 'repair' ? '<p>Ready</p>' : '<img src="missing.png">';
    writeFileSync(join(opts.cwd, 'index.html'), html);
    return { text: 'saved' };
  });
  const hub = await Hub.open(cwd, { config, adapters: { codex, claude, gemini } });
  const { run } = await hub.execute(plan);
  expect(run.delivery!.verification.repairs.map((r) => r.agent)).toEqual(['claude']);
  expect(run.ok, run.delivery?.error).toBe(true);
  expect(codex.calls).toHaveLength(0);
  expect(gemini.calls).toHaveLength(0);
}, 20000);
