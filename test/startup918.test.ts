import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Hub, saveTeam, type AgentStatus } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { CorruptWorkspaceError, loadWorkspace, saveWorkspace, workspacePaths } from '../desktop/electron/workspaces.js';
import { emptyWorkspace } from '../desktop/src/shared/workspace.js';
import { MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function prepare() {
  const dir = tempDir();
  const adapters = { codex: new MockAdapter('codex', () => ({})), claude: new MockAdapter('claude', () => ({})) };
  const inactive = vi.spyOn(adapters.claude, 'detect');
  const active = vi.spyOn(adapters.codex, 'detect');
  saveTeam(dir, { lead: 'codex', reviewer: 'codex', enabledAgents: ['codex', 'codex@second'] });
  const sessions = new ProjectSessions(
    () => {},
    (d) => Hub.open(d, { teamFirst: true, adapters }),
  );
  return { dir, adapters, sessions, active, inactive };
}

it('lets a ready team through ahead of non-members while retaining aliases and the normal full CLI scan', async () => {
  const { dir, adapters, sessions, inactive, active } = prepare();
  const { hub, identity } = await sessions.open(dir);
  expect(hub?.statuses.map((s) => s.id)).toEqual(['codex', 'codex@second']);
  expect(active).toHaveBeenCalledOnce();
  expect(inactive).not.toHaveBeenCalled();
  const status = await adapters.claude.detect();
  const detect = vi.spyOn(Hub, 'detect').mockResolvedValue([status]);
  const results = await Promise.all([
    sessions.completeAccounts(dir, identity),
    sessions.completeAccounts(dir, identity),
  ]);
  expect(detect).toHaveBeenCalledOnce();
  const [, ping, , includes] = detect.mock.calls[0]!;
  expect(ping).toBe(false);
  expect(includes?.('codex')).toBe(false);
  expect(includes?.('claude')).toBe(true);
  expect(results).toEqual([[status], [status]]);
  expect(hub?.statuses.map((s) => s.id)).toEqual(['codex', 'claude', 'codex@second']);
  detect.mockRestore();
  expect((await Hub.open(dir, { adapters })).statuses.map((s) => s.id)).toContain('claude');
});
it('declines late status rows after reconfiguration, explicit re-scan or replacement', async () => {
  const { dir, sessions } = prepare();
  const { hub, identity } = await sessions.open(dir);
  const before = hub?.statuses;
  const detect = vi.spyOn(Hub, 'detect');
  expect(await sessions.completeAccounts(dir, 'other')).toEqual([]);
  expect(detect).not.toHaveBeenCalled();
  let settle!: (rows: AgentStatus[]) => void;
  detect.mockReturnValueOnce(new Promise((r) => (settle = r))).mockResolvedValueOnce(before!);
  const first = sessions.completeAccounts(dir, identity);
  await sessions.detect(dir, false);
  settle([{ id: 'claude', name: 'old', auth: 'ok', installed: true }]);
  expect(await first).toEqual([]);
  expect(hub?.statuses).toEqual(before);
});
it('revalidates a replaced workspace and never suppresses the recovery flow', async () => {
  const { dir, sessions } = prepare();
  const check = {};
  saveWorkspace(dir, emptyWorkspace(dir));
  expect(loadWorkspace(dir, check)).toBeTruthy();
  expect(loadWorkspace(dir, check, true)).toBeNull();
  expect(loadWorkspace(dir, check)).toBeTruthy();
  await sessions.open(dir);
  const path = workspacePaths(dir).current;
  writeFileSync(path, '{"corrupt":true}');
  expect(() => loadWorkspace(dir, check, true)).toThrow(CorruptWorkspaceError);
  await expect(sessions.open(dir)).rejects.toThrow(CorruptWorkspaceError);
  if (process.platform !== 'win32') {
    unlinkSync(path);
    const outside = join(tempDir(), 'file');
    writeFileSync(outside, '{}');
    symlinkSync(outside, path);
    expect(() => loadWorkspace(dir, check, true)).toThrow();
  }
});
