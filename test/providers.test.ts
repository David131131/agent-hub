import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  ConfigSchema,
  Hub,
  TeamSchema,
  createAdapters,
  loadConfig,
  supportsRole,
  chooseAgent,
} from '../src/core/index.js';
import { KimiAdapter, CompatibleAdapter, LocalAdapter } from '../src/core/adapters/index.js';
import {
  configureConnectionVault,
  apiCredentials,
  saveApiSelection,
  saveLocalChoice,
  connectionSummary,
} from '../src/core/connections.js';
import { saveUsageSettings, usageReport, meteredAdapters } from '../src/core/usageStore.js';
import { applyUsageSettings } from '../src/core/usage.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

const options = { cwd: '', mode: 'readonly' } as const;
const api = { url: 'https://models.example.com/v1', model: 'chat', key: 'example-session-secret' };
const vault = {
  seal: (v: string) => Buffer.from(v).toString('base64'),
  open: (s: string) => Buffer.from(s, 'base64').toString(),
};
const team = { enabledAgents: ['claude', 'ollama', 'kimi', 'compatible'], lead: 'claude', reviewer: 'claude' };
const config = ConfigSchema.parse(team);
const task = { id: 't', title: 't', instructions: 'do it', type: 'general' as const, dependsOn: [] };
const plan = { goal: 'test', summary: 'test', tasks: [task] };
const localOnly = { mode: 'local-only', dailyLimit: 3 } as const;
beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  for (const k of ['AGENT_HUB_API_MODEL', 'AGENT_HUB_API_BASE', 'AGENT_HUB_API_KEY']) vi.stubEnv(k, undefined);
});
afterEach(() => {
  configureConnectionVault();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('keeps opt-in services out of old teams and rejects read-only workers and project URLs', async () => {
  const dir = tempDir();
  const ids = ['kimi', 'compatible', 'ollama', 'lmstudio'] as const;
  const legacy = loadConfig(dir);
  const adapters = createAdapters(legacy);
  for (const id of ids) {
    expect(legacy.enabledAgents).not.toContain(id);
    expect(supportsRole(id, 'worker')).toBe(false);
    expect(supportsRole(id, 'review')).toBe(true);
    expect((await adapters[id].run('hello', { cwd: dir, mode: 'worker' })).ok).toBe(false);
  }
  expect(TeamSchema.safeParse({ ...team, routing: { general: 'kimi' } }).success).toBe(false);
  expect(TeamSchema.safeParse({ ...team, agents: { compatible: { url: api.url } } }).success).toBe(false);
  expect(chooseAgent(task, config, new Set(['kimi', 'ollama', 'compatible'])).noneAvailable).toBe(true);
  writeFileSync(join(dir, '.agent-hub.json'), JSON.stringify({ enabledAgents: [...ids, 'claude'] }));
  expect(loadConfig(dir).enabledAgents).toEqual(['claude']);
});

it('enforces loopback service selection and strict API forms on IPC', () => {
  const scan = { provider: 'ollama', type: 'scan', port: 11434 };
  validateIpc('hub:localAction', [scan]);
  validateIpc('hub:saveApi', [api]);
  for (const change of [
    { port: 0 },
    { port: 65536 },
    { host: '127.0.0.1' },
    { type: 'run' },
    { provider: 'evil' },
    { type: 'select' },
    { prompt: 'project' },
  ])
    expect(() => validateIpc('hub:localAction', [{ ...scan, ...change }])).toThrow();
  for (const url of [
    'http://example.com',
    'https://user:secret@example.com',
    'https://example.org?api_key=x',
    'file:///tmp/a',
    'https://example.org#frag',
  ])
    expect(() => validateIpc('hub:saveApi', [{ ...api, url }])).toThrow();
  expect(() => validateIpc('hub:saveApi', [{ ...api, key: '' }])).toThrow();
});

it('binds desktop credentials to their destination and never includes them in public settings', () => {
  expect(() => saveApiSelection(api)).toThrow(/安全存储/);
  configureConnectionVault(vault);
  saveApiSelection(api);
  saveLocalChoice({ provider: 'ollama', port: 11434, model: 'tiny' });
  const file = join(process.env.AGENT_HUB_HOME!, 'connections.json');
  expect(connectionSummary().api).toEqual({ url: api.url, model: api.model });
  expect(apiCredentials()).toEqual(api);
  const raw = readFileSync(file, 'utf8');
  expect(raw).not.toContain(api.key);
  writeFileSync(file, raw.replace('models.example.com', 'untrusted.example.com'));
  expect(() => apiCredentials()).toThrow(/无法验证/);
  saveApiSelection(null);
  expect(apiCredentials()).toBeUndefined();
  expect(connectionSummary().ollama.model).toBe('tiny');
});

it('uses fixed HTTPS routing, returns reported counts, rejects tool calls and redacts failures', async () => {
  configureConnectionVault(vault);
  saveApiSelection(api);
  const adapter = new CompatibleAdapter();
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: '{"reply":"ok","plan":null}' } }],
        usage: { prompt_tokens: 4, completion_tokens: 5 },
      }),
    )
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'unsafe', tool_calls: [{}] } }] }))
    .mockResolvedValueOnce(new Response(api.key, { status: 401 }))
    .mockRejectedValueOnce(new Error(api.key));
  vi.stubGlobal('fetch', request);
  expect((await adapter.detect()).auth).toBe('unknown');
  expect(request).not.toHaveBeenCalled();
  expect(await adapter.run('message', { ...options, schema: { type: 'object' } })).toMatchObject({
    ok: true,
    tokens: 9,
    structured: { reply: 'ok' },
  });
  const [target, init] = request.mock.calls[0]!;
  expect(target).toBe(api.url + '/chat/completions');
  expect(init.redirect).toBe('error');
  expect(init.headers.Authorization).toBe('Bearer ' + api.key);
  expect(JSON.parse(init.body).tools).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    const result = await adapter.run('test', options);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(api.key);
  }
  const signal = AbortSignal.abort();
  expect((await adapter.run('message', { ...options, signal })).ok).toBe(false);
  expect(request).toHaveBeenCalledTimes(4);
  configureConnectionVault();
  expect((await adapter.detect()).auth).toBe('missing');
  vi.stubEnv('AGENT_HUB_API_KEY', api.key);
  expect(() => apiCredentials()).toThrow();
  vi.stubEnv('AGENT_HUB_API_MODEL', api.model);
  vi.stubEnv('AGENT_HUB_API_BASE', api.url);
  expect(apiCredentials()).toEqual(api);
});

it('only calls compatible Kimi Code versions with isolated, tool-free profiles', async () => {
  const dir = tempDir();
  vi.stubEnv('AGENT_HUB_API_KEY', api.key);
  const bin = fakeBin(
    dir,
    'kimi',
    `
 const a=process.argv.slice(2);
 if(process.env.AGENT_HUB_API_KEY)process.exit(2);
 if(a[0]==='--version')console.log('2.10.1');
 else if(a[0]==='provider')console.log(JSON.stringify({models:{test:{api_key:'sensitive'},'--flag':{}}}));
 else{
  const profile=require('fs').readFileSync(a[a.indexOf('--agent-file')+1],'utf8');
  if(!profile.includes('tools: []')||!profile.includes('subagents: []')||process.cwd()===${JSON.stringify(dir)}||!a.includes('--skills-dir'))process.exit(3);
  console.log(JSON.stringify({role:'system',content:'ignored'}));
  console.log(JSON.stringify({role:'assistant',content:[{type:'thinking',text:'hidden'},{type:'text',text:'summary'}]}));
 }`,
  );
  const kimi = new KimiAdapter({ bin, model: 'test' });
  expect(await kimi.models()).toEqual(['test']);
  expect(await kimi.run('request', { ...options, cwd: dir })).toMatchObject({
    ok: true,
    text: 'summary',
    stdout: '',
    stderr: '',
  });
  const old = new KimiAdapter({ bin: fakeBin(dir, 'old', `console.log('1.52.0')`) });
  expect((await old.detect()).installed).toBe(false);
  expect((await old.run('request', options)).error).toContain('旧版');
});

it('prefers a ready local planner, keeps executable work with a worker and allows explicit cloud fallback', async () => {
  const dir = tempDir();
  const settings = { mode: 'local-first', dailyLimit: 0 } as const;
  saveUsageSettings(dir, settings);
  const claude = new MockAdapter('claude', () => ({ structured: { reply: 'cloud', plan: null } }));
  const ollama = new MockAdapter('ollama', () => ({
    structured: { reply: 'local', plan: { ...plan, tasks: [{ ...task, agent: 'kimi' }] } },
  }));
  const hub = await Hub.open(dir, { config, adapters: { ollama, claude } });
  expect(hub.config.reviewer).toBe('ollama');
  const turn = await hub.chat('prepare plan');
  expect(turn.agent).toBe('ollama');
  expect(turn.plan?.tasks[0]?.agent).toBeUndefined();
  expect(chooseAgent(task, hub.config, new Set(['claude', 'ollama'])).agent).toBe('claude');
  expect(claude.calls).toHaveLength(0);
  const offline = new MockAdapter('ollama', () => ({}), { installed: false });
  const second = await Hub.open(dir, { config, adapters: { claude, ollama: offline } });
  expect((await second.chat('next')).agent).toBe('claude');
  expect(config.lead).toBe('claude');
});

it('never hands off to cloud on quota, restore, direct dispatch or a stale runtime in local-only mode', async () => {
  const dir = tempDir();
  saveUsageSettings(dir, localOnly);
  const claude = new MockAdapter('claude', () => {
    throw Error('unexpected cloud call');
  });
  let fail = false;
  const ollama = new MockAdapter('ollama', () =>
    fail ? { ok: false, error: 'rate limit 429' } : { structured: { reply: 'analysis', plan }, tokens: 11 },
  );
  const hub = await Hub.open(dir, { config, adapters: { claude, ollama } });
  hub.restoreLead({ configuredLead: 'claude', activeAgent: 'claude', sessionId: 'old', history: [], totalCostUsd: 0 });
  expect(hub.config.enabledAgents).toEqual(['ollama']);
  const { turn, meeting } = await hub.chatWithMeeting('explain', { meeting: true });
  expect(turn.plan).toBeNull();
  expect(turn.reply).toContain('analysis');
  expect(meeting).toBeNull();
  await expect(hub.execute(plan)).rejects.toThrow(/只支持/);
  fail = true;
  await expect(hub.chat('test')).rejects.toThrow();
  await expect(meteredAdapters(dir, { claude }).claude!.run('no', options)).rejects.toThrow(/仅本地/);
  await expect(Hub.open(dir, { config, adapters: { claude } })).rejects.toThrow(/仅本地/);
  expect(claude.calls).toHaveLength(0);
  expect((await usageReport(dir)).records).toHaveLength(2);
  expect(applyUsageSettings(config, localOnly).fallbackOrder).toEqual(['ollama']);
});

it('revalidates the selected Ollama model before each call through Hub and records actual usage', async () => {
  const dir = tempDir(),
    id = 'demo:latest';
  let remote = false,
    calls = 0;
  const server = createServer((req, res) => {
    const send = (obj: unknown) => res.end(JSON.stringify(obj) + '\n');
    if (req.url === '/api/tags')
      send({
        models: [{ name: id, digest: 'a'.repeat(64), size: 123456, details: { format: 'gguf', parameter_size: '8B' } }],
      });
    else if (req.url === '/api/show')
      send({
        model_info: { 'general.architecture': 'demo', 'demo.context_length': 32768 },
        capabilities: ['completion'],
        ...(remote ? { remote_host: 'https://example.invalid' } : {}),
      });
    else if (req.url === '/api/chat') {
      calls++;
      send({
        message: { role: 'assistant', content: '{"reply":"offline","plan":null}' },
        done: true,
        prompt_eval_count: 5,
        eval_count: 4,
      });
    } else res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('no port');
    saveLocalChoice({ provider: 'ollama', port: address.port, model: id });
    saveUsageSettings(dir, localOnly);
    const hub = await Hub.open(dir, { config, adapters: { ollama: new LocalAdapter('ollama') } });
    expect((await hub.chat('explain')).reply).toBe('offline');
    expect((await usageReport(dir)).records[0]?.tokens).toBe(9);
    remote = true;
    await expect(hub.chat('private')).rejects.toThrow();
    expect(calls).toBe(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it('checks each named model and preserves a separate local reviewer after restoring a cloud handoff', async () => {
  const dir = tempDir();
  const first = 'ollama@missing';
  const second = 'ollama@planner';
  const last = 'ollama@review';
  const named = ConfigSchema.parse({ ...team, enabledAgents: ['claude', first, second, last], reviewer: last });
  saveUsageSettings(dir, { mode: 'local-first', dailyLimit: 0 });
  const unavailable = new MockAdapter(first, () => ({}), { auth: 'missing' });
  const planner = new MockAdapter(second, () => ({ structured: { reply: 'local', plan: null } }));
  const claude = new MockAdapter('claude', () => ({}));
  const hub = await Hub.open(dir, {
    config: named,
    adapters: {
      claude,
      ollama: new MockAdapter('ollama', () => ({})),
      [first]: unavailable,
      [second]: planner,
      [last]: new MockAdapter(last, () => ({})),
    },
  });
  hub.restoreLead({ configuredLead: second, activeAgent: 'claude', history: [], totalCostUsd: 0 });
  hub.updateRuntime(named);
  expect(hub.config.lead).toBe(second);
  expect(hub.config.reviewer).toBe(last);
  expect((await hub.chat('continue')).agent).toBe(second);
  expect(claude.calls).toHaveLength(0);
  expect(unavailable.calls).toHaveLength(0);
});
