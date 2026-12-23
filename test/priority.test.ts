import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import {
  Hub,
  ConfigSchema,
  leadReplySchema,
  normalizePlan,
  pickNextAgent,
  isQuotaOrRateLimitError,
  saveQuotaSnapshot,
  chooseAgent,
  type AgentId,
} from '../src/core/index.js';
import { readQuotaProviders } from '../desktop/src/shared/setup.js';
import { connectedQuotas, workingCount, quotaPercent, lowestQuota } from '../desktop/src/shared/activity.js';
import { emptyWorkspace } from '../desktop/src/shared/workspace.js';
import { MockAdapter, tempDir } from './helpers.js';

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});
const config = ConfigSchema.parse({});
const all = new Set<AgentId>(['claude', 'codex', 'gemini']);
const task = (id: string) => ({ id, title: id, instructions: 'x', type: 'backend' as const, dependsOn: [] });
it('matches API diagnostics on either stream and skips exhausted providers even in fallback order', () => {
  for (const sample of [
    'You have reached your 5-hour limit',
    'API Error: 429',
    'HTTP 529 overloaded',
    'API Error: 529',
  ]) {
    expect(isQuotaOrRateLimitError('warning', '', sample)).toBe(true);
  }
  expect(isQuotaOrRateLimitError('disk quota exceeded')).toBe(false);
  saveQuotaSnapshot(config, [{ id: 'codex', available: true, buckets: [{ window: '5h', remainingFraction: 0 }] }]);
  expect(pickNextAgent(new Set(['claude']), config, all)).toBe('gemini');
  expect(pickNextAgent(new Set(['claude', 'gemini']), config, all)).toBeUndefined();
});
it('allows automatic assignment in strict plans, bounds waves and prevents case collisions', () => {
  const schema = JSON.stringify(leadReplySchema(['codex']));
  expect(schema).toContain('"enum":["codex"]');
  expect(schema).not.toContain('"claude"');
  expect(normalizePlan({ tasks: [{ ...task('x'), agent: null }] }).plan?.tasks[0].agent).toBeUndefined();
  expect(normalizePlan({ tasks: [task('api'), task('API')] }).plan).toBeNull();
  expect(normalizePlan({ tasks: Array.from({ length: 9 }, (_, i) => task('t' + i)) }).plan).toBeNull();
  expect(chooseAgent({ ...task('x'), agent: 'codex' }, config, all, { active: { codex: 1 } }).agent).not.toBe('codex');
  expect(
    chooseAgent({ ...task('x'), agent: 'codex' }, config, all, { active: { codex: 1 }, sameModel: true }).agent,
  ).toBe('codex');
});
it('uses an enabled substitute when the configured Lead is offline', async () => {
  const claude = new MockAdapter(
    'claude',
    () => {
      throw new Error('unavailable');
    },
    { auth: 'missing' },
  );
  const codex = new MockAdapter('codex', () => ({ structured: { reply: 'ok', plan: null } }));
  const gemini = new MockAdapter('gemini', () => {
    throw new Error('disabled');
  });
  const hub = await Hub.open(tempDir(), {
    config: ConfigSchema.parse({ enabledAgents: ['claude', 'codex'] }),
    adapters: { claude, codex, gemini },
  });
  expect(hub.lead.readyAgent()).toBe('codex');
  const reply = await hub.chat('hello');
  expect(reply.handoff).toMatchObject({ fromAgent: 'claude', toAgent: 'codex' });
  expect(claude.calls.length + gemini.calls.length).toBe(0);
  expect(reply.agent).toBe('codex');
});
it('counts live and merging workers across projects and renders true zero', () => {
  const a = emptyWorkspace('a'),
    b = emptyWorkspace('b');
  a.activity = 'running';
  a.liveTasks = [
    { agent: 'claude', status: 'merging' },
    { agent: 'claude', status: 'running' },
  ] as typeof a.liveTasks;
  b.activity = 'reviewing';
  b.activeAgent = 'claude';
  expect(workingCount({ a, b }, 'claude')).toBe(3);
  a.activity = 'idle';
  expect(workingCount({ a, b }, 'claude')).toBe(1);
  expect(quotaPercent(0)).toBe(0);
  expect(quotaPercent(NaN)).toBeUndefined();
});
it('shows only verified, installed quota providers even if cached readings or named members remain', () => {
  const account = { id: 'codex', installed: true, auth: 'ok' } as const;
  const member = { ...account, id: 'codex@review' } as const;
  const quota = { id: account.id, supported: true, available: true, buckets: [] };
  expect(connectedQuotas([], [quota])).toEqual([]);
  expect(connectedQuotas([account], [])).toEqual([]);
  for (const state of [
    { ...account, installed: false },
    { ...account, auth: 'missing' as const },
    { ...account, auth: 'unknown' as const },
  ]) {
    expect(connectedQuotas([state, member], [quota], ['codex'])).toEqual([]);
  }
  expect(connectedQuotas([account, member], [quota, quota])).toEqual([quota]);
  expect(connectedQuotas([member], [quota])).toEqual([quota]);
  expect(connectedQuotas([account], [{ ...quota, supported: false }])).toEqual([]);
});

it('intersects connected subscriptions with the saved project team, sharing named accounts', () => {
  const accounts = (['claude','codex'] as const).map(id => ({ id, installed: true, auth: 'ok' as const }));
  const quotas = accounts.map(({id}) => ({ id, supported: true, available: true, buckets: [] }));
  const visible = (enabled?: AgentId[]) =>
    connectedQuotas(accounts, quotas, ['claude','codex'], enabled).map(q => q.id);
  expect(visible()).toEqual(['claude', 'codex']);
  expect(visible(['codex'])).toEqual(['codex']);
  expect(visible(['claude@writer', 'claude@editor'])).toEqual(['claude']);
  expect(visible(['ollama'])).toEqual([]);
  expect(visible([])).toEqual([]);
  expect(connectedQuotas(accounts, quotas, ['codex'], ['claude@writer'])).toEqual([]);
  expect(connectedQuotas(accounts, quotas, [], ['codex'])).toEqual([]);
});

it('distinguishes existing users from a first connection with no subscription and keeps consent notices', () => {
  const account = { id: 'claude', installed: true, auth: 'ok' } as const;
  const quota = { id: account.id, supported: true, available: false, buckets: [], note: '查询已关闭' };
  const visible = (saved: string | null) => connectedQuotas([account], [quota], readQuotaProviders(saved));
  expect(visible(null)).toEqual([quota]);
  expect(visible('[]')).toEqual([]);
  expect(visible('["codex"]')).toEqual([]);
  expect(visible('["claude","codex"]')).toEqual([quota]);
  expect(visible('malformed')).toEqual([]);
  expect(readQuotaProviders('["codex@review","unknown","codex",true]')).toEqual(['codex']);
});

it('summarizes the most restrictive known quota without mistaking missing data for exhaustion', () => {
  const quota: import('../desktop/src/shared/types.js').AgentQuota = {
    id: 'codex', supported: true, available: true,
    buckets: [
      {id:'hour', label:'5h', window:'5h', remainingFraction:0.89},
      {id:'week', label:'周', window:'weekly', remainingFraction:0.47},
    ],
  };
  expect(lowestQuota(quota)).toBe(47);
  quota.buckets[0]!.remainingFraction=0;
  expect(lowestQuota(quota)).toBe(0);
  quota.buckets[0]!.remainingFraction=NaN;
  expect(lowestQuota(quota)).toBe(47);
  expect(lowestQuota({...quota,available:false})).toBeUndefined();
  expect(lowestQuota({...quota,buckets:[]})).toBeUndefined();
  expect(lowestQuota()).toBeUndefined();
});

it('invalidates Claude data on 401 and prevents repeated reads during cooldown', async () => {
  vi.useFakeTimers();
  const dir = tempDir();
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'local-fixture' } }));
  const api = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 20 } }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', api);
  const { fetchClaudeQuota, setClaudeQuotaConsent } = await import('../desktop/electron/claudeUsage.js');
  setClaudeQuotaConsent(true);
  expect((await fetchClaudeQuota()).available).toBe(true);
  expect((await fetchClaudeQuota(true)).available).toBe(false);
  await fetchClaudeQuota(true);
  expect(api).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(61000);
  expect((await fetchClaudeQuota()).buckets).toEqual([]);
  expect(api).toHaveBeenCalledTimes(3);
});
it('coalesces simultaneous Gemini model and quota probes and ignores non-finite samples', async () => {
  const exec = await import('../src/core/exec.js');
  const run = vi.spyOn(exec, 'runCommand').mockImplementation(async (_cmd, args) => ({
    exitCode: 0,
    stdout:
      args[0] === 'models'
        ? 'demo\tDemo'
        : '{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"remaining_fraction":1e999}]}]}}',
    stderr: '',
    timedOut: false,
    aborted: false,
    durationMs: 1,
  }));
  const { fetchGeminiQuota } = await import('../desktop/electron/quota.js');
  const { fetchGeminiModels } = await import('../desktop/electron/models.js');
  const [q] = await Promise.all([
    fetchGeminiQuota('fake'),
    fetchGeminiQuota('fake', true),
    fetchGeminiModels('fake'),
    fetchGeminiModels('fake'),
  ]);
  expect(run).toHaveBeenCalledTimes(2);
  expect(q.buckets).toEqual([]);
});

it('uses saved history once if a Claude session expires', async () => {
  let n = 0;
  const claude = new MockAdapter('claude', (prompt, opts) => {
    n++;
    if (n === 1) return { structured: { reply: 'initial answer', plan: null }, sessionId: 'old-id' };
    if (n === 2) return { ok: false, error: 'No conversation found' };
    expect(opts.resumeId).toBeUndefined();
    expect(prompt).toContain('original question');
    expect(prompt).toContain('continue');
    return { structured: { reply: 'resumed', plan: null }, sessionId: 'new-id' };
  });
  const hub = await Hub.open(tempDir(), {
    config,
    adapters: { claude, codex: new MockAdapter('codex', () => ({})), gemini: new MockAdapter('gemini', () => ({})) },
  });
  await hub.chat('original question');
  expect((await hub.chat('continue')).reply).toBe('resumed');
  expect(hub.lead.sessionId).toBe('new-id');
  expect(n).toBe(3);
});
