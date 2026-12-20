import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigSchema, createAdapters, Hub, isQuotaFailure, memberStatuses } from '../src/core/index.js';
import { CompatibleAdapter } from '../src/core/adapters/compatible.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { MockAdapter, tempDir } from './helpers.js';

const options = { mode: 'readonly', cwd: '' } as const;
const api = 'compatible@A';
const other = 'compatible@B';
const settings = ConfigSchema.parse({
  lead: api, reviewer: other, enabledAgents: [api, other], agents: { [api]: { model: 'project-model' } },
});
beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://test.invalid/v1');
  vi.stubEnv('AGENT_HUB_API_MODEL', 'default-model');
  vi.stubEnv('AGENT_HUB_API_KEY', 'fake-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('pings exactly one enabled API model and distinguishes other members and the shared account', async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({choices: [{message:{content:'OK'}}]}));
  vi.stubGlobal('fetch', request);
  const adapters = createAdapters(settings);
  const selected = { compatible: adapters.compatible, [api]: adapters[api], [other]: adapters[other] };
  const result = await Hub.detect(selected, true, settings.enabledAgents);
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(request.mock.calls[0][1].body)).model).toBe('project-model');
  expect(result.find(s => s.id === api)).toMatchObject({ auth: 'ok', pingPassed: true, pingTarget: api, pingModel: 'project-model' });
  for (const id of ['compatible', other]) {
    const status = result.find(s => s.id === id);
    expect(status).toMatchObject({ auth: 'ok', pingTarget: api, pingModel: 'project-model' });
    expect(status?.pingPassed).toBeFalsy();
  }
  expect(memberStatuses(result, [other])[1]?.pingPassed).toBeFalsy();
  const passive = await Hub.detect(selected, false, settings.enabledAgents);
  expect(passive.some(s => s.pingPassed)).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  const account = await adapters.compatible.detect({ ping: true });
  expect(account).toMatchObject({ pingModel: 'default-model', pingPassed: true });
  expect(request).toHaveBeenCalledTimes(2);
  expect(memberStatuses([account], [api])[1]?.pingPassed).toBeFalsy();
});

it('does not copy a CLI test to another model or retain it after runtime settings change', async () => {
  const a = 'codex@a', b = 'codex@b';
  const adapters = {
    codex: new MockAdapter('codex', () => ({})),
    [a]: new MockAdapter(a, () => ({})), [b]: new MockAdapter(b, () => ({})),
  };
  const probes = Object.values(adapters).map(adapter => vi.spyOn(adapter, 'detect'));
  const config = ConfigSchema.parse({ lead:a, reviewer:b, enabledAgents:[a,b], agents:{[a]:{model:'one'},[b]:{model:'two'}} });
  const hub = await Hub.open(tempDir(), { config, adapters, ping:true });
  expect(hub.statuses.filter(s => s.pingPassed).map(s => s.id)).toEqual([a]);
  expect(probes.map(p => p.mock.calls.length)).toEqual([0,1,0]);
  hub.updateRuntime(ConfigSchema.parse({ ...config, agents:{[a]:{model:'new'}} }), adapters);
  expect(hub.statuses.some(s => s.pingPassed)).toBe(false);
});

it('respects a declined probe and never marks an absent adapter as tested', async () => {
  const declined = new MockAdapter('codex', () => ({}), { pingPassed: false });
  const statuses = await Hub.detect({ codex: declined }, true, ['codex@A']);
  expect(statuses.some(status => status.pingPassed)).toBe(false);
  const base = new MockAdapter('codex', () => ({}));
  const fallback = await Hub.detect({ codex: base }, true, ['codex@A']);
  expect(fallback.filter(status => status.pingPassed).map(status => status.id)).toEqual(['codex']);
});

it.each([429, 401, 503])('limits handoff to a real HTTP 429 and an enabled provider (%d)', async (status) => {
  const request = vi.fn(async () => new Response('secret token or quota exceeded', {status}));
  vi.stubGlobal('fetch', request);
  const codex = new MockAdapter('codex', () => ({structured:{reply:'rescued',plan:null}}));
  const disabled = new MockAdapter('claude', () => ({}));
  const config = ConfigSchema.parse({ lead:'compatible', enabledAgents:['compatible','codex'], fallbackOrder:['claude','codex'] });
  const hub = await Hub.open(tempDir(), { config, adapters:{compatible:new CompatibleAdapter(),claude:disabled,codex} });
  if (status === 429) {
    expect((await hub.chat('help')).agent).toBe('codex');
    expect(codex.calls).toHaveLength(1);
  } else {
    await expect(hub.chat('help')).rejects.toThrow(status === 401 ? '授权' : '503');
    expect(codex.calls).toHaveLength(0);
  }
  expect(disabled.calls).toHaveLength(0);
  expect(request).toHaveBeenCalledTimes(1);
});

it('never sends an API ping, request or handoff in local-only mode', async () => {
  const dir = tempDir();
  saveUsageSettings(dir, { mode: 'local-only', dailyLimit: 0 });
  const local = new MockAdapter('ollama', () => ({ok:false,error:'HTTP 429'}));
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const config = ConfigSchema.parse({ enabledAgents:['ollama','compatible'],lead:'compatible' });
  const hub = await Hub.open(dir, { config, adapters:{ollama:local,compatible:new CompatibleAdapter()}, ping:true });
  await expect(hub.chat('test')).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it.each(['length','tool_calls','empty'])('meters rejected replies once when usage is present (%s)', async (reason) => {
  const dir = tempDir();
  const choice = reason === 'length' ? {message:{content:'cut'},finish_reason:reason}
    : {message: reason === 'empty' ? {content:' '} : {tool_calls:[{}]}};
  const request = vi.fn(async () => Response.json({choices:[choice], usage:{prompt_tokens:1800,completion_tokens:14}}));
  vi.stubGlobal('fetch', request);
  const adapter = meteredAdapters(dir, { compatible:new CompatibleAdapter() }).compatible!;
  const result = await adapter.run('request', options);
  expect(result).toMatchObject({ok:false,text:'',tokens:1814});
  const report = await usageReport(dir, 'today');
  expect(report.today).toBe(1);
  expect(report.records).toMatchObject([{tokens:1814,result:'failed'}]);
  expect(request).toHaveBeenCalledTimes(1);
});

it('signals only definite pre-dispatch refusals and distinguishes HTTP error kinds', async () => {
  const adapter = new CompatibleAdapter();
  const request = vi.fn(async () => new Response('hidden', { status: 429 }));
  vi.stubGlobal('fetch', request);
  expect(await adapter.run('hi', { ...options, mode:'worker' })).toMatchObject({ dispatched:false });
  expect(await adapter.run('hi', { ...options, signal:AbortSignal.abort() })).toMatchObject({ dispatched:false });
  const response = await adapter.run('hi', options);
  expect(response).toMatchObject({errorKind:'rate-limit'});
  expect(isQuotaFailure({ ...response, error: 'unrecognized provider text' })).toBe(true);
  expect(isQuotaFailure({ ...response, errorKind: 'auth', error: 'HTTP 429' })).toBe(false);
  expect(isQuotaFailure({ ...response, ok: true })).toBe(false);
  expect(response).not.toMatchObject({dispatched:false});
  vi.stubEnv('AGENT_HUB_API_KEY', undefined);
  expect(await adapter.run('hi', options)).toMatchObject({ dispatched:false });
  expect(request).toHaveBeenCalledTimes(1);
});

it('keeps reported HTTP error usage without exposing provider diagnostics', async () => {
  const request = vi.fn(async () => Response.json({
    error: 'private diagnostic', usage: { total_tokens: 4 },
  }, { status: 403 }));
  vi.stubGlobal('fetch', request);
  const result = await new CompatibleAdapter().run('test', options);
  expect(result).toMatchObject({ ok:false, tokens:4, errorKind:'auth' });
  expect(JSON.stringify(result)).not.toContain('private diagnostic');
});
