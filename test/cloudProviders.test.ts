import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  CLOUD_ENDPOINTS,
  CLOUD_IDS,
  ConfigSchema,
  Hub,
  TeamSchema,
  createAdapters,
  supportsRole,
  type CloudId,
} from '../src/core/index.js';
import {
  configureConnectionVault,
  saveApiSelection,
  apiCredentials,
  connectionSummary,
  saveLocalChoice,
} from '../src/core/connections.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { runCommand, runInteractive } from '../src/core/exec.js';
import { tempDir } from './helpers.js';

function form(provider: CloudId) {
  return {
    provider,
    url: CLOUD_ENDPOINTS[provider][0].url,
    model: provider + '-chat',
    key: 'fixture-secret-' + provider,
  };
}
const opts = { cwd: '', mode: 'readonly' } as const;

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  configureConnectionVault({
    seal: (text) => Buffer.from(text).toString('base64'),
    open: (value) => Buffer.from(value, 'base64').toString(),
  });
});
afterEach(() => {
  configureConnectionVault();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(CLOUD_IDS)('routes %s only to its selected region, without tools or automatic probes', async (provider) => {
  const config = ConfigSchema.parse({});
  expect(config.enabledAgents).not.toContain(provider);
  expect(supportsRole(provider, 'lead')).toBe(true);
  expect(supportsRole(provider, 'review')).toBe(true);
  expect(supportsRole(provider, 'worker')).toBe(false);
  const adapter = createAdapters(config)[provider];
  expect(adapter.id).toBe(provider);
  const request = vi.fn(async (_target: string, _init: RequestInit) =>
    Response.json({
      choices: [{ message: { content: '{"reply":"ok","plan":null}', reasoning_content: 'private' } }],
      usage: { prompt_tokens: 4, completion_tokens: 5 },
    }),
  );
  vi.stubGlobal('fetch', request);
  expect((await adapter.detect()).auth).toBe('missing');
  for (const { url } of CLOUD_ENDPOINTS[provider]) {
    request.mockClear();
    saveApiSelection({ ...form(provider), url });
    expect((await adapter.detect()).auth).toBe('unknown');
    expect((await adapter.run('no', { ...opts, mode: 'worker' })).ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
    const reply = await adapter.run('test', { ...opts, schema: { type: 'object' } });
    expect(reply).toMatchObject({ tokens: 9, ok: true, structured: { reply: 'ok' } });
    expect(JSON.stringify(reply)).not.toContain('private');
    const [target, init] = request.mock.calls[0]!;
    expect(target).toBe(url + '/chat/completions');
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + form(provider).key });
    expect(JSON.parse(String(init.body)).model).toBe(form(provider).model);
    expect(JSON.parse(String(init.body)).tools).toBeUndefined();
  }
});

it('keeps five independent slots, local settings and the legacy custom API across writes and removal', () => {
  const legacy = { url: 'https://example.org/v1', model: 'existing', key: 'fixture-secret-custom' };
  saveApiSelection(legacy);
  saveLocalChoice({ provider: 'ollama', port: 11434, model: 'qwen3:8b' });
  for (const id of CLOUD_IDS) saveApiSelection(form(id));
  const summary = connectionSummary();
  expect(Object.keys(summary.providers)).toEqual(CLOUD_IDS);
  expect(JSON.stringify(summary)).not.toMatch(/fixture-secret|sealed/);
  const file = join(process.env.AGENT_HUB_HOME!, 'connections.json');
  expect(readFileSync(file, 'utf8')).not.toContain('fixture-secret');
  saveApiSelection({ provider: 'glm', remove: true });
  expect(apiCredentials('glm')).toBeUndefined();
  for (const id of CLOUD_IDS.filter((id) => id !== 'glm')) expect(apiCredentials(id)).toEqual(form(id));
  expect(apiCredentials()).toEqual(legacy);
  saveApiSelection(null);
  expect(apiCredentials('qwen')).toEqual(form('qwen'));
  expect(connectionSummary().ollama.model).toBe('qwen3:8b');
  // Even a custom slot with the same URL and model cannot decrypt a different provider's secret.
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.api = data.providers.qwen;
  writeFileSync(file, JSON.stringify(data));
  expect(() => apiCredentials()).toThrow(/无法验证/);
});

it('rejects mismatched providers, injected origins and model secrets in projects', () => {
  const qwen = form('qwen');
  for (const value of [
    { ...qwen, provider: 'glm' },
    { ...qwen, url: qwen.url + '.invalid' },
    { ...qwen, url: 'https://unrelated.example' },
    { ...qwen, provider: 'qwen@a' },
    { ...qwen, remove: true },
    { provider: '__proto__', remove: true },
  ])
    expect(() => validateIpc('hub:saveApi', [value])).toThrow();
  validateIpc('hub:saveApi', [qwen]);
  validateIpc('hub:saveApi', [{ provider: 'glm', remove: true }]);
  expect(
    TeamSchema.safeParse({ enabledAgents: ['qwen'], lead: 'qwen', reviewer: 'qwen', agents: { qwen } }).success,
  ).toBe(false);
});

it('preserves each named member and its usage, and blocks cloud dispatch after switching to local-only', async () => {
  const dir = tempDir();
  saveApiSelection(form('qwen'));
  saveApiSelection(form('glm'));
  const cfg = ConfigSchema.parse({
    enabledAgents: ['qwen@规划', 'glm'],
    lead: 'qwen@规划',
    reviewer: 'glm',
    agents: { 'qwen@规划': { model: 'custom-plan' } },
  });
  const all = createAdapters(cfg);
  const adapters = { qwen: all.qwen, 'qwen@规划': all['qwen@规划'], glm: all.glm };
  const request = vi.fn(async (_target: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: '{"reply":"done","plan":null}' } }], usage: { total_tokens: 12 } }),
  );
  vi.stubGlobal('fetch', request);
  const hub = await Hub.open(dir, { config: cfg, adapters });
  expect(request).not.toHaveBeenCalled();
  expect((await hub.chat('draft')).agent).toBe('qwen@规划');
  expect(JSON.parse(String(request.mock.calls[0]![1].body)).model).toBe('custom-plan');
  const metered = meteredAdapters(dir, adapters);
  await metered.glm!.run('review', opts);
  const report = await usageReport(dir);
  expect(report.records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ agent: 'qwen@规划', tokens: 12 }),
      expect.objectContaining({ agent: 'glm', tokens: 12 }),
    ]),
  );
  saveUsageSettings(dir, { mode: 'local-only', dailyLimit: 5 });
  await expect(metered.glm!.run('no', opts)).rejects.toThrow(/仅本地/);
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not reuse CLI environment keys or expose them to child agents', async () => {
  configureConnectionVault();
  const qwen = form('qwen');
  vi.stubEnv('AGENT_HUB_QWEN_API_KEY', qwen.key);
  vi.stubEnv('AGENT_HUB_QWEN_API_MODEL', qwen.model);
  vi.stubEnv('AGENT_HUB_QWEN_API_BASE', qwen.url);
  vi.stubEnv('AGENT_HUB_GLM_API_BASE', undefined);
  vi.stubEnv('AGENT_HUB_GLM_API_MODEL', undefined);
  vi.stubEnv('AGENT_HUB_GLM_API_KEY', undefined);
  expect(apiCredentials('qwen')).toEqual(qwen);
  expect(apiCredentials('glm')).toBeUndefined();
  const child = await runCommand(process.execPath, ['-e', 'console.log(Boolean(process.env.AGENT_HUB_QWEN_API_KEY))']);
  expect(child.stdout.trim()).toBe('false');
  expect(
    await runInteractive(process.execPath, ['-e', 'process.exit(process.env.AGENT_HUB_QWEN_API_KEY ? 1 : 0)']),
  ).toBe(0);
  const hint = createAdapters(ConfigSchema.parse({})).qwen.loginCommand().hint;
  expect(hint).toContain('AGENT_HUB_QWEN_API_KEY');
  expect(hint).toContain(qwen.url);
  expect(hint).not.toContain(qwen.key);
});
