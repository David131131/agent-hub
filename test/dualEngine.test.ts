import { existsSync, readFileSync, writeFileSync, rmSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { saveLocalChoice } from '../src/core/connections.js';
import { loadConfig, saveTeam } from '../src/core/config.js';
import { forecastPlan } from '../src/core/usage.js';
import { runHubWorker } from '../src/core/engine/dispatch.js';
import { CLOUD_ENDPOINTS, canWork, type AgentId } from '../src/core/registry.js';
import { engineViews, engineTarget, revokeEngine, reservedModel } from '../src/core/engine/grants.js';
import { verifyEngine } from '../src/core/engine/verification.js';
import type { Turn, TurnResult } from '../src/core/engine/protocol.js';
import { BudgetExceeded, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { chooseAgent } from '../src/core/router.js';
import { runWorker } from '../src/core/permissions.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { dispatchRepair, recipients } from '../desktop/electron/desktopChecks/repairWorker.js';
import type { ProjectSessions } from '../desktop/electron/sessions.js';
import type { RepairRecord } from '../desktop/src/shared/repairs.js';
import { tempDir, MockAdapter } from './helpers.js';

let home: string, dir: string;
const localChoice = (model = 'independent-8b', port = 11434) => saveLocalChoice({ provider: 'ollama', model, port });
const team = (...ids: AgentId[]) => saveTeam(dir, { enabledAgents: ids, lead: ids[0], review: false });
const sample = { id: 'T1', title: 'test', instructions: 'change text', type: 'general' as const, dependsOn: [] };
const answer = (text: string): TurnResult => ({
  ok: true,
  text,
  exitCode: 0,
  durationMs: 12,
  tokens: 4,
  stdout: '',
  stderr: '',
});
const transport: Turn = async ({ messages }) => {
  const last = messages.at(-1)!;
  if (last.role === 'tool') return answer(JSON.parse(last.content).receipt);
  const nonce = last.content.match(/nonce "([^"]+)"/)![1];
  return { ...answer(''), calls: [{ id: 'p1', name: 'hub_probe', arguments: { nonce } }] };
};
const yes = async () => true;
const enable = (id: AgentId = 'ollama', turn: Turn = transport) =>
  verifyEngine(
    dir,
    id,
    yes,
    () => turn,
    () => {},
  );
beforeEach(() => {
  home = tempDir();
  dir = join(home, 'project');
  mkdirSync(dir);
  vi.stubEnv('AGENT_HUB_HOME', home);
  localChoice();
  team('ollama');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});

it.each(['codex', 'codex@QA', 'claude', 'gemini', 'dsh', 'kimi', 'qwen', 'minimax', 'glm', 'grok', 'doubao'] as const)(
  'never offers Hub execution to %s, including named members',
  async (id) => {
    team(id);
    expect(['native', 'reserved']).toContain(engineViews(loadConfig(dir))[id]?.kind);
    const approve = vi.fn(yes);
    await expect(
      verifyEngine(
        dir,
        id,
        approve,
        () => transport,
        () => {},
      ),
    ).rejects.toThrow(/原有/);
    expect(approve).not.toHaveBeenCalled();
  },
);
it.each(['claude', 'codex', 'gemini', 'dsh'] as const)(
  'preserves the native %s worker and passes through its access and session',
  async (id) => {
    const adapter = new MockAdapter(id, () => ({ text: 'native', sessionId: 'kept' }));
    const res = await runWorker(
      { mode: 'full' },
      adapter,
      { title: 'native', detail: 'task', isolatedProject: dir },
      'prompt',
      { cwd: dir, resumeId: 'native-id' },
    );
    expect(res.sessionId).toBe('kept');
    expect(adapter.calls[0].opts).toMatchObject({ mode: 'worker', workerAccess: 'full', resumeId: 'native-id' });
  },
);
it.each([
  'Qwen3:8b',
  'org/deepseek-v4',
  'Claude-Opus',
  'gpt-5.2',
  'Kimi-K2',
  'glm-4.5',
  'grok-4',
  'minimax-m2',
  'gemini-3',
  'doubao-seed',
  'ＧＰＴ－４',
  'z-code',
])('blocks native model family %s via local aliases', (model) => {
  localChoice(model);
  expect(() => engineTarget(loadConfig(dir), 'ollama')).toThrow(/厂商/);
});
it('blocks known endpoints behind a generic name', () => {
  expect(reservedModel('private-model', 'https://api.openai.com/v1')).toBe(true);
  expect(reservedModel('private-model', 'https://api.anthropic.com/v1')).toBe(true);
});
it('requires a genuine result round trip and meters every verification request', async () => {
  const confirm = vi.fn(async () => false);
  await expect(
    verifyEngine(
      dir,
      'ollama',
      confirm,
      () => transport,
      () => {},
    ),
  ).rejects.toThrow(/取消/);
  expect((await usageReport(dir)).today).toBe(0);
  await expect(enable('ollama', async () => answer('I can use tools'))).rejects.toThrow(/验证工具/);
  await expect(
    enable('ollama', async (request) => (request.messages.length > 1 ? answer('missing') : transport(request))),
  ).rejects.toThrow(/返回值/);
  expect(canWork(loadConfig(dir), 'ollama')).toBe(false);
  await enable();
  expect(engineViews(loadConfig(dir)).ollama?.kind).toBe('hub');
  const report = await usageReport(dir);
  expect(report.today).toBe(5);
  expect(report.records.every((r) => r.kind === 'tool-test' && r.tokens === 4)).toBe(true);
  revokeEngine(dir, 'ollama');
  expect(canWork(loadConfig(dir), 'ollama')).toBe(false);
});
it('cannot inject grants from a project file or bypass a daily limit', async () => {
  writeFileSync(join(dir, '.agent-hub.json'), JSON.stringify({ hubWorkers: ['ollama'] }));
  saveUsageSettings(dir, { dailyLimit: 1, mode: 'local-only' });
  await expect(enable()).rejects.toBeInstanceOf(BudgetExceeded);
  expect(canWork(loadConfig(dir), 'ollama')).toBe(false);
  expect((await usageReport(dir)).today).toBe(0);
});
it('never enables a custom API under local-only', async () => {
  team('compatible');
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://example.invalid/v1');
  vi.stubEnv('AGENT_HUB_API_MODEL', 'independent');
  vi.stubEnv('AGENT_HUB_API_KEY', 'test');
  saveUsageSettings(dir, { dailyLimit: 0, mode: 'local-only' });
  const spy = vi.fn(transport);
  await expect(enable('compatible', spy)).rejects.toThrow(/仅本地/);
  expect(spy).not.toHaveBeenCalled();
});
it('binds activation to a specific member, project directory, model and port', async () => {
  team('ollama', 'ollama@B');
  await enable('ollama@B');
  expect(loadConfig(dir).hubWorkers).toEqual(['ollama@B']);
  localChoice('other');
  expect(loadConfig(dir).hubWorkers).toBeUndefined();
  localChoice();
  expect(loadConfig(dir).hubWorkers).toBeUndefined();
  await enable();
  localChoice('independent-8b', 22112);
  expect(loadConfig(dir).hubWorkers).toBeUndefined();
  await enable();
  renameSync(dir, dir + '-old');
  mkdirSync(dir);
  team('ollama');
  expect(loadConfig(dir).hubWorkers).toBeUndefined();
});
it('rechecks the recipient after the user confirms', async () => {
  const spy = vi.fn(transport);
  await expect(
    verifyEngine(
      dir,
      'ollama',
      async () => {
        localChoice('other');
        return true;
      },
      () => spy,
      () => {},
    ),
  ).rejects.toThrow(/改变/);
  expect(spy).not.toHaveBeenCalled();
});
it('will not silently downgrade a native team to a Hub worker when the CLI is unavailable or out of quota', async () => {
  team('codex', 'ollama');
  await enable();
  const cfg = loadConfig(dir);
  const both = new Set<AgentId>(['codex', 'ollama']);
  expect(chooseAgent(sample, cfg, both).agent).toBe('codex');
  expect(chooseAgent(sample, cfg, both, { remaining: { codex: 0 } }).noneAvailable).toBe(true);
  expect(chooseAgent(sample, cfg, new Set(['ollama'])).noneAvailable).toBe(true);
  expect(chooseAgent(sample, cfg, both, {}, 'ollama')).toMatchObject({
    agent: 'ollama',
    reason: expect.stringContaining('Hub Agent'),
  });
  team('ollama');
  expect(chooseAgent(sample, loadConfig(dir), both).agent).toBe('ollama');
});
it('accepts only a member id and a boolean for Hub IPC', () => {
  expect(() => validateIpc('hub:setHubEngine', [dir, 'ollama', true])).not.toThrow();
  for (const input of [
    [dir, 'other', true],
    [dir, 'ollama', 'true'],
    [dir, 'ollama', true, { cwd: dir }],
  ])
    expect(() => validateIpc('hub:setHubEngine', input)).toThrow();
});

it('keeps vendor endpoints reserved, including a generic model label', () => {
  for (const hosts of Object.values(CLOUD_ENDPOINTS))
    for (const { url } of hosts) expect(reservedModel('fictional', url), url).toBe(true);
});
it('forecasts bounded model turns only for an active Hub worker', async () => {
  team('codex', 'ollama');
  await enable();
  const config = loadConfig(dir);
  expect(forecastPlan([[sample]], 1, () => 'ollama', [], config, false).calls).toEqual([2, 12]);
  expect(forecastPlan([[sample]], 1, () => 'codex', [], config, false).calls).toEqual([1, 1]);
});

async function custom() {
  team('compatible');
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://independent.example.invalid/v1');
  vi.stubEnv('AGENT_HUB_API_MODEL', 'independent-fixture');
  vi.stubEnv('AGENT_HUB_API_KEY', 'test-key');
  await enable('compatible');
  const cwd = join(home, 'isolated');
  mkdirSync(cwd);
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = String(init.body);
      requests.push(url);
      const call = requests.length === 1;
      const message = call
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'write-1',
                type: 'function',
                function: { name: 'create_file', arguments: JSON.stringify({ path: 'note.txt', content: 'first' }) },
              },
            ],
          }
        : { role: 'assistant', content: body.includes('文件已新建') ? 'written' : 'missing result' };
      return Response.json({
        choices: [{ finish_reason: call ? 'tool_calls' : 'stop', message }],
        usage: { total_tokens: 9 },
      });
    }),
  );
  const invoke = (root = cwd, approve = async () => true) =>
    runHubWorker(dir, 'compatible', { mode: 'ask', approve }, 'create note.txt', {
      mode: 'worker',
      cwd: root,
      usageTag: { kind: 'task', runId: 'run', taskId: 'test' },
    });
  return { requests, invoke, cwd };
}
it('meters the compatible API round trip and only edits the isolated target', async () => {
  const { requests, invoke, cwd } = await custom();
  await expect(invoke(dir)).rejects.toThrow(/隔离/);
  expect(requests).toHaveLength(0);
  expect(await invoke()).toMatchObject({ ok: true, text: 'written', tokens: 18 });
  expect(requests).toEqual(Array(2).fill('https://independent.example.invalid/v1/chat/completions'));
  expect((await usageReport(dir)).today).toBe(4);
  expect(readFileSync(join(cwd, 'note.txt'), 'utf8')).toBe('first');
  expect(existsSync(join(dir, 'note.txt'))).toBe(false);
});
it('keeps each authorized repair turn metered and never switches engines when a grant is revoked', async () => {
  const { requests, cwd } = await custom();
  const adapter = new MockAdapter('compatible', () => ({ text: 'unexpected native fallback' }));
  const hub = {
    config: loadConfig(dir),
    statuses: [{ id: adapter.id, installed: true, auth: 'ready' }],
    adapters: { compatible: adapter },
  };
  const approve = vi.fn(yes);
  const sessions = { repairContext: () => ({ hub, mode: 'ask', approve }) } as unknown as ProjectSessions;
  const record: RepairRecord = {
    id: '20261220-200000-0abc', dir, conversationId: 'demo', phase: 'repairing', agent: adapter.id,
    startedAt: 10, updatedAt: 10, sourceHead: 'a'.repeat(40), message: '', selected: [1],
    files: [], canReplay: false, canReview: false,
    before: {
      id: 'failed-check', runtimeId: '', dir, phase: 'failed', message: '', startedAt: 1, endedAt: 5,
      capture: false, steps: [
        { action: 'window', state: 'passed' },
        { action: 'assert', expected: '明细', state: 'failed' },
      ],
    },
  };
  const [recipient] = recipients(sessions, dir, 'demo');
  expect(recipient).toMatchObject({ id: 'compatible', images: false });
  const repair = () => dispatchRepair(sessions, record, recipient, cwd, undefined,
    new AbortController().signal, async () => {}, async () => { throw Error('Unexpected native continuation'); });
  await repair();
  expect(readFileSync(join(cwd, 'note.txt'), 'utf8')).toBe('first');
  expect(existsSync(join(dir, 'note.txt'))).toBe(false);
  expect(approve).toHaveBeenCalledTimes(2); // Worker and file creation.
  const entries = (await usageReport(dir)).records.filter(r => r.runId === record.id);
  expect(entries.map(r => r.kind)).toEqual(['repair', 'repair']);
  revokeEngine(dir, adapter.id);
  await expect(repair()).rejects.toThrow(/权限已变更/);
  expect(requests).toHaveLength(2);
  expect(adapter.calls).toHaveLength(0);
});

it('enforces the budget again between tool requests', async () => {
  const { requests, invoke } = await custom();
  saveUsageSettings(dir, { dailyLimit: 3, mode: 'balanced' });
  await expect(invoke()).rejects.toBeInstanceOf(BudgetExceeded);
  expect(requests).toHaveLength(1);
  expect((await usageReport(dir)).today).toBe(3);
});
it('a declined write never starts a second call or changes a file', async () => {
  const { requests, invoke, cwd } = await custom();
  expect(await invoke(cwd, async () => false)).toMatchObject({ ok: false });
  expect(requests).toHaveLength(1);
  expect(existsSync(join(cwd, 'note.txt'))).toBe(false);
});
it('invalidates a grant on account rotation even when the model name and endpoint match', async () => {
  const { requests, invoke, cwd } = await custom();
  const result = await invoke(cwd, async () => {
    vi.stubEnv('AGENT_HUB_API_KEY', 'a-different-key');
    return true;
  });
  expect(result.ok).toBe(false);
  expect(requests).toHaveLength(1);
  expect(existsSync(join(cwd, 'note.txt'))).toBe(false);
  expect(loadConfig(dir).hubWorkers).toBeUndefined();
});

it('a project routing preference cannot switch a mixed team to a Hub worker', async () => {
  team('codex', 'ollama');
  await enable();
  writeFileSync(join(dir, '.agent-hub.json'), JSON.stringify({ routing: { general: 'ollama' } }));
  const both = new Set<AgentId>(['codex', 'ollama']);
  const config = loadConfig(dir);
  expect(chooseAgent(sample, config, both).agent).toBe('codex');
  saveTeam(dir, { enabledAgents: ['codex', 'ollama'], lead: 'codex', review: false, routing: { general: 'ollama' } });
  expect(chooseAgent(sample, loadConfig(dir), both).agent).toBe('ollama');
});
