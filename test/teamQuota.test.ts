import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hub, loadConfig, saveTeam, type AgentStatus } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { fetchAllQuotas } from '../desktop/electron/quota.js';
import * as claude from '../desktop/electron/claudeUsage.js';
import * as codex from '../desktop/electron/codexUsage.js';
import { MockAdapter, tempDir } from './helpers.js';

const team = { lead: 'codex', reviewer: 'codex', enabledAgents: ['codex'] };
beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  vi.spyOn(claude, 'claudeQuotaGrant').mockReturnValue(new AbortController().signal);
  vi.spyOn(claude, 'fetchClaudeQuota').mockResolvedValue(claude.disabledClaudeQuota());
  vi.spyOn(codex, 'fetchCodexQuota').mockResolvedValue({ id: 'codex', supported: true, available: false, buckets: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('never queries disabled providers, even when the previous team requested them', async () => {
  const dir = tempDir();
  saveTeam(dir, team);
  const quotas = await fetchAllQuotas(dir, true, ['codex', 'claude', 'gemini']);
  expect(quotas.map(q => q.id)).toEqual(['codex']);
  expect(codex.fetchCodexQuota).toHaveBeenCalledTimes(1);
  expect(claude.claudeQuotaGrant).not.toHaveBeenCalled();
  expect(claude.fetchClaudeQuota).not.toHaveBeenCalled();
});

it('queries a shared account once and skips unbound accounts and empty selections', async () => {
  const dir = tempDir();
  saveTeam(dir, { ...team, enabledAgents: ['codex', 'claude@a', 'claude@b'] });
  expect(await fetchAllQuotas(dir, false, [])).toEqual([]);
  expect(await fetchAllQuotas(dir, true, ['claude'])).toMatchObject([{ id: 'claude' }]);
  expect(claude.fetchClaudeQuota).toHaveBeenCalledTimes(1);
  expect(codex.fetchCodexQuota).not.toHaveBeenCalled();
  expect(() => validateIpc('hub:getQuotas', [false, dir, ['claude']])).not.toThrow();
  expect(() => validateIpc('hub:getQuotas', [false, dir, ['claude@a']])).toThrow();
  expect(() => validateIpc('hub:getQuotas', [false, dir, ['constructor']])).toThrow();
});

it('saves the configured team without trying to reopen an offline project', async () => {
  const dir = tempDir();
  const offline = vi.fn(async () => { throw new Error('offline'); });
  const sessions = new ProjectSessions(() => {}, offline);
  await sessions.open(dir);
  sessions.saveProjectTeam(dir, team);
  expect(offline).toHaveBeenCalledTimes(1);
  expect(loadConfig(dir).enabledAgents).toEqual(['codex']);
  expect(() => sessions.saveProjectTeam(tempDir(), team)).toThrow('请先打开项目');
});

it('does not let a delayed probe write stale members back into the running Hub', async () => {
  const dir = tempDir();
  const agent = new MockAdapter('codex', () => ({}));
  saveTeam(dir, { ...team, enabledAgents: ['codex', 'claude'] });
  const sessions = new ProjectSessions(() => {}, d => Hub.open(d, { adapters: { codex: agent } }));
  const { hub, error } = await sessions.open(dir);
  expect(hub, error).toBeDefined();
  let finish!: (rows: AgentStatus[]) => void;
  const old = new Promise<AgentStatus[]>(resolve => { finish = resolve; });
  vi.spyOn(Hub, 'detect').mockReturnValueOnce(old).mockResolvedValueOnce([await agent.detect()]);
  const first = sessions.detect(dir);
  sessions.saveProjectTeam(dir, team);
  await sessions.detect(dir);
  finish([{ id: 'claude', name: 'stale', installed: true, auth: 'ok' }]);
  await first;
  expect(hub?.statuses.map(s => s.id)).toEqual(['codex']);
});
