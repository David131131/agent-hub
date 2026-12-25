import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { ConfigSchema, Hub, ClaudeAdapter, CodexAdapter, GeminiAdapter, type Plan } from '../src/core/index.js';
import {
  applyUsageSettings,
  forecastPlan,
  periodStart,
  usageTotals,
  repeatedTasks,
  type UsageRecord,
} from '../src/core/usage.js';
import {
  meteredAdapters,
  usageSettings,
  saveUsageSettings,
  usageReport,
  checkBudget,
  BudgetExceeded,
} from '../src/core/usageStore.js';
import { reportedTokens, codexEvents } from '../src/core/adapters/usage.js';
import { chooseAgent } from '../src/core/router.js';
import { leadHandoffPrompt } from '../src/core/quota.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { tempDir, makeRepo, MockAdapter, fakeBin } from './helpers.js';

const config = ConfigSchema.parse({ verification: { enabled: false }, review: false });
const task = { id: 'docs', type: 'writing' as const, title: '更新说明', instructions: '更新文档', dependsOn: [] };
const plan: Plan = { goal: '写文档', summary: '更新说明', tasks: [task] };
let home: string, dir: string;
beforeEach(() => {
  home = tempDir();
  dir = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('keeps missing totals unknown and avoids double counting cached input', () => {
  expect(reportedTokens({ input_tokens: 60, cached_input_tokens: 40, output_tokens: 9 })).toBe(69);
  expect(
    reportedTokens(
      { input_tokens: 2, output_tokens: 5, cache_read_input_tokens: 30, cache_creation_input_tokens: 6 },
      true,
    ),
  ).toBe(43);
  expect(reportedTokens({ total_tokens: 0 })).toBe(0);
  for (const bad of [null, {}, { output_tokens: 4 }, { total_tokens: 1.5 }, { totalTokens: -5 }, { total_tokens: '7' }])
    expect(reportedTokens(bad)).toBeUndefined();
  expect(usageTotals([])).toEqual({ calls: 0, reported: 0, tokens: undefined });
});

it('extracts CLI totals from result envelopes only and redacts Codex events', async () => {
  const base = { mode: 'readonly' as const, cwd: dir };
  const bin = fakeBin(
    dir,
    'usage-fixture',
    `
  const args=process.argv.slice(2);
  if(args[0]==='exec'){
    if(!args.includes('--json'))process.exit(2);
    console.log(JSON.stringify({type:'item.started',item:{type:'command_execution',command:'private command'}}));
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'final answer'}}));
    console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:98,cached_input_tokens:45,output_tokens:10}}));
  }else console.log(JSON.stringify({result:'result',response:'result',usage:{input_tokens:30,output_tokens:6,cache_read_input_tokens:8}}));
  `,
  );
  const output: string[] = [];
  const result = await new CodexAdapter({ ...config.agents.codex, bin }).run('test', {
    ...base,
    onOutput: (c) => output.push(c),
  });
  expect(result).toMatchObject({ ok: true, tokens: 108, text: 'final answer' });
  expect(JSON.stringify([result, output])).not.toContain('private command');
  expect((await new ClaudeAdapter({ ...config.agents.claude, bin }).run('test', base)).tokens).toBe(44);
  expect((await new GeminiAdapter({ ...config.agents.gemini, bin }).run('test', base)).tokens).toBe(36);
  const stream = codexEvents();
  stream.push('{"type":"turn.com', 'stdout');
  stream.push('pleted","usage":{"total_tokens":111}}', 'stdout');
  expect(stream.finish().tokens).toBe(111);
});

it('shares a budget between simultaneous clients, keeps unfinished slots, never stores text or failed outputs', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const agent = new MockAdapter('claude', async () => {
    await gate;
    return { text: 'private answer', stderr: 'private log', tokens: 75 };
  });
  const input = { mode: 'readonly' as const, cwd: dir };
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 2 });
  const a = meteredAdapters(dir, { claude: agent });
  const b = meteredAdapters(dir, a);
  const promise = Promise.all([a.claude!.run('private prompt', input), b.claude!.run('private prompt', input)]);
  expect((await usageReport(dir)).today).toBe(2);
  await expect(b.claude!.run('third', input)).rejects.toBeInstanceOf(BudgetExceeded);
  expect(agent.calls).toHaveLength(2);
  release();
  await promise;
  const { records } = await usageReport(dir);
  expect(usageTotals(records)).toEqual({ calls: 2, reported: 2, tokens: 150 });
  expect(records.map((r) => r.result)).toEqual(['ok', 'ok']);
  const files = readdirSync(home, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json'));
  expect(files.map((f) => readFileSync(join(home, f), 'utf8')).join('')).not.toContain('private');
  const other = tempDir();
  await meteredAdapters(other, { claude: agent }).claude!.run('test', { ...input, cwd: other });
  const report = await usageReport(other, 'today', [other, dir, dir]);
  expect(report.projects.map((p) => p.calls)).toEqual([1, 2]);
  expect(report.settings.dailyLimit).toBe(0);
});

it('resets at local midnight and includes failures, excluding calls aborted before dispatch', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 7, 31, 23, 59, 30));
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'quality' });
  const agent = meteredAdapters(dir, {
    codex: new MockAdapter('codex', () => {
      throw Error('offline');
    }),
  }).codex!;
  await expect(agent.run('message', { mode: 'worker', cwd: dir, signal: AbortSignal.abort() })).rejects.toThrow();
  expect((await usageReport(dir)).today).toBe(0);
  await expect(agent.run('message', { mode: 'worker', cwd: dir })).rejects.toThrow('offline');
  expect(() => checkBudget(dir)).toThrow(BudgetExceeded);
  vi.setSystemTime(new Date(2026, 8, 1, 0, 0, 1));
  expect(() => checkBudget(dir)).not.toThrow();
  const r = await usageReport(dir);
  expect(r.today).toBe(0);
  expect(r.records[0].result).toBe('failed');
  expect(periodStart('month')).toBe(new Date(2026, 8, 1).getTime());
  expect(periodStart('week')).toBe(new Date(2026, 7, 26).getTime());
});

it('refuses a corrupt budget until it is repaired and validates all new IPC arguments', async () => {
  const prefs = { mode: 'economy' as const, dailyLimit: 4 };
  validateIpc('hub:saveUsage', [dir, prefs]);
  validateIpc('hub:getUsage', [dir, 'week']);
  for (const bad of [-1, 10001, 1.5, NaN, '1'])
    expect(() => validateIpc('hub:saveUsage', [dir, { ...prefs, dailyLimit: bad }])).toThrow();
  expect(() => validateIpc('hub:getUsage', [dir, 'bad'])).toThrow();
  expect(() => validateIpc('hub:saveUsage', [dir, { ...prefs, permissions: 'full' }])).toThrow();
  saveUsageSettings(dir, prefs);
  const base = join(home, 'usage');
  writeFileSync(join(base, readdirSync(base)[0], 'settings.json'), '{');
  expect(() => usageSettings(dir)).toThrow('预算');
  expect(() => checkBudget(dir)).toThrow('预算');
  expect((await usageReport(dir)).settingsInvalid).toBe(true);
  saveUsageSettings(dir, prefs);
  expect((await usageReport(dir)).settings).toEqual(prefs);
  expect(() => checkBudget(dir)).not.toThrow();
});

it('uses light members only for small independent tasks, preserves manual choices and explicit verification opt-outs', () => {
  const pref = applyUsageSettings(config, { mode: 'economy', dailyLimit: 5, lightAgent: 'codex' });
  expect(pref.compactContext).toBe(true);
  expect(pref.verification.maxRepairRounds).toBe(1);
  const available = new Set(config.enabledAgents);
  expect(chooseAgent(task, pref, available).agent).toBe('codex');
  expect(chooseAgent({ ...task, dependsOn: ['T1'] }, pref, available).agent).toBe(config.routing.writing);
  expect(chooseAgent(task, pref, available, {}, 'claude').agent).toBe('claude');
  const quality = applyUsageSettings(config, { mode: 'quality', dailyLimit: 0 });
  expect(quality.verification).toMatchObject({ enabled: false, maxRepairRounds: 3 });
  expect(
    applyUsageSettings(
      { ...config, verification: { ...config.verification, maxRepairRounds: 0 } },
      { mode: 'quality', dailyLimit: 0 },
    ).verification.maxRepairRounds,
  ).toBe(0);
  expect(config.verification.maxRepairRounds).toBe(2);
  const opts = {
    previousAgent: 'codex' as const,
    history: Array.from({ length: 35 }, (_, i) => ({
      role: 'user' as const,
      text: '主题' + i + ' ' + 'x'.repeat(1500),
    })),
    latestMessage: '最新消息',
    reason: 'test',
    compact: true,
  };
  const compact = leadHandoffPrompt({ ...opts, economy: true });
  expect(compact).toContain('主题34');
  expect(compact).toContain('最新消息');
  expect(compact.length).toBeLessThan(leadHandoffPrompt(opts).length);
});

it('forecasts from completed samples only, distinguishes serial/parallel waves and avoids imaginary totals', () => {
  const records: UsageRecord[] = Array.from({ length: 3 }, () => ({
    agent: 'claude',
    kind: 'task',
    taskType: 'writing',
    start: Date.now(),
    duration: 60000,
    tokens: 200,
    result: 'ok',
  }));
  const waves = [[task, { ...task, id: 'a' }], [{ ...task, id: 'b', dependsOn: ['a'] }]];
  const estimate = (slots: number, rs: UsageRecord[]) => forecastPlan(waves, slots, () => 'claude', rs, config, true);
  expect(estimate(2, records)).toMatchObject({ calls: [3, 4], duration: [120000, 120000], tokens: [600, 600] });
  expect(estimate(1, records).duration).toEqual([180000, 180000]);
  expect(estimate(2, [...records.slice(1), { ...records[0], retry: true }]).duration).toBeUndefined();
  expect(
    estimate(
      2,
      records.map((r) => ({ ...r, tokens: undefined })),
    ).tokens,
  ).toBeUndefined();
  expect(
    estimate(
      2,
      records.map((r) => ({ ...r, start: 0 })),
    ).duration,
  ).toBeUndefined();
  expect(forecastPlan(waves, 1, () => 'codex', records, config, false).tokens).toBeUndefined();
});

it('measures Hub retries, delivery summary, and project budget across runtime refresh', async () => {
  const cwd = makeRepo();
  let calls = 0;
  const claude = new MockAdapter('claude', (_prompt, o) => {
    if (o.mode === 'readonly') return { text: 'summary', tokens: 36 };
    if (++calls === 1) return { ok: false, error: 'ECONNRESET', tokens: 3 };
    writeFileSync(join(o.cwd, 'new.md'), 'done');
    return { text: 'done', tokens: 12 };
  });
  const cfg = ConfigSchema.parse({
    enabledAgents: ['claude'],
    lead: 'claude',
    reviewer: 'claude',
    maxTaskRetries: 1,
    verification: { enabled: false },
  });
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 3 });
  const hub = await Hub.open(cwd, { config: cfg, adapters: { claude } });
  hub.updateRuntime(cfg, hub.adapters);
  const { run } = await hub.execute(plan);
  const r = await usageReport(cwd);
  expect(r.records.map((c) => c.kind)).toEqual(['task', 'task', 'review']);
  expect(r.records[1]).toMatchObject({ retry: true, taskId: 'docs', taskType: 'writing', runId: run.runId });
  expect(usageTotals(r.records).tokens).toBe(51);
  expect(repeatedTasks([...r.records, { ...r.records[0], runId: 'another' }])).toEqual([r.records[1]]);
  await expect(hub.chat('above budget')).rejects.toThrow(BudgetExceeded);
  expect(claude.calls).toHaveLength(3);
}, 30000);

it('applies meeting policy on refresh without replacing the team or losing the first draft at the budget limit', async () => {
  const cfg = ConfigSchema.parse({ enabledAgents: ['claude', 'codex'], lead: 'claude', reviewer: 'codex' });
  const claude = new MockAdapter('claude', () => ({ structured: { reply: '初步方案', plan } }));
  const codex = new MockAdapter('codex', () => ({ text: '同意' }));
  saveUsageSettings(dir, { mode: 'economy', dailyLimit: 5 });
  const hub = await Hub.open(dir, { config: cfg, adapters: { claude, codex } });
  expect((await hub.chatWithMeeting('帮我写说明', { meeting: true })).meeting).toBeNull();
  expect(codex.calls).toHaveLength(0);
  saveUsageSettings(dir, { mode: 'quality', dailyLimit: 5 });
  hub.updateRuntime(cfg);
  expect((await hub.chatWithMeeting('一起评审')).meeting).not.toBeNull();
  expect(codex.calls).toHaveLength(1);
  expect((await usageReport(dir)).records.map((r) => r.kind)).toEqual(['lead', 'lead', 'meeting', 'meeting']);
  const last = await hub.chatWithMeeting('保留草案');
  expect(last.turn.reply).toContain('预算不足');
  expect(last.turn.plan?.tasks[0].id).toBe('docs');
  expect(last.meeting).toBeNull();
  expect(codex.calls).toHaveLength(1);
  expect((await usageReport(dir)).today).toBe(5);
});

it('desktop estimates ignore unknown model identity, continuations and unrelated workers', () => {
  const keys = {claude: 'a'.repeat(64)};
  const sample: UsageRecord = {
    start:Date.now(), agent:'claude', modelKey:keys.claude, kind:'task', taskType:task.type,
    continuation:'fresh',tokens:200,result:'ok',
  };
  const estimate=(extra:Partial<UsageRecord>,models:typeof keys | {}=keys)=>
    forecastPlan([[task]],1,()=> 'claude',[sample,sample,{...sample,...extra}],config,false,models).tokens;
  expect(estimate({})).toEqual([200,200]);
  expect(estimate({},{})).toBeUndefined();
  for(const row of [
    {continuation:'native'}, {continuation:'steer'}, {continuation:'history'}, {continuation:undefined},
    {modelKey:undefined}, {modelKey:'b'.repeat(64)}, {tokenUsage:{scope:'unknown'}}, {agent:'gemini'}, {grantId:'prior'},
  ] as Partial<UsageRecord>[]) expect(estimate(row)).toBeUndefined();
});
