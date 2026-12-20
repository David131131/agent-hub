import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Hub } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { saveWorkspace } from '../desktop/electron/workspaces.js';
import { MockAdapter, tempDir } from './helpers.js';

afterEach(() => vi.unstubAllEnvs());

it('reconciles a recorded stop with a stale checkpoint on open and again before resuming', async () => {
  const home = tempDir(), cwd = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  const runId = '20261220-125900-abcd';
  const root = join(home, 'runs', runId);
  mkdirSync(root, { recursive: true });
  const tasks = ['A', 'B'].map((id) => ({ id, title: id, type: 'general', instructions: id, dependsOn: [] }));
  writeFileSync(join(root, 'plan.json'), JSON.stringify({ cwd, plan: { goal: 'test', summary: 'test', tasks } }));
  const pending = (id: string) => ({
    agent: 'claude' as const, title: id, taskId: id, stableId: crypto.randomUUID(),
    query: { kind: 'input' as const, question: id + '?' },
  });
  const a = pending('A'), b = pending('B');
  const job = (waiting: typeof a) => ({ source: runId, head: 'a'.repeat(40), stamp: 'b'.repeat(64), waiting });
  const stale = JSON.stringify({
    runId, delivery: {}, jobs: { A: job(a), B: job(b) }, pid: 2147483647, results: [], mode: 'worktree',
  });
  const path = join(root, 'checkpoint.json');
  const read = () => JSON.parse(readFileSync(path, 'utf8')).jobs;
  writeFileSync(path, stale);
  saveWorkspace(cwd, {
    conversationId: crypto.randomUUID(), runId, runMode: 'worktree', liveTasks: [], runWarnings: [], meetingEnabled: false,
    messages: [{
      id: crypto.randomUUID(), role: 'system', content: 'declined', timestamp: new Date().toISOString(),
      assistance: {
        requestId: crypto.randomUUID(), stableId: a.stableId, kind: 'input', question: a.query.question,
        participants: [a], decision: 'declined', result: 'declined', outcome: 'declined', resolvedAt: Date.now(),
      },
    }],
    requests: [{
      id: crypto.randomUUID(), stableId: b.stableId, participants: [b], query: b.query, phase: 'interrupted',
      runId, created: Date.now(),
    }],
  });
  const claude = new MockAdapter('claude', () => ({}));
  const sessions = new ProjectSessions(() => {}, (dir) => Hub.open(dir, { adapters: { claude } }));
  const { workspace } = await sessions.open(cwd);
  expect(read().A.dismissed).toBe(true);
  expect(read().B.dismissed).toBeUndefined();
  expect(workspace.state.requests?.[0].recovery?.taskIds).toEqual(['B']);
  writeFileSync(path, stale);
  const stop = async () => { throw new Error('stop before running'); };
  await expect(sessions.execute(cwd, '', runId, stop)).rejects.toThrow('stop before running');
  expect(read().A.dismissed).toBe(true);
  expect(read().B.dismissed).toBeUndefined();
  expect(claude.calls).toHaveLength(0);
});
