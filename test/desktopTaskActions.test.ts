import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/hub.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => { vi.unstubAllEnvs(); });

it('accepts only scoped task actions with a valid destination for handoff', () => {
  const command = { runId: '20261220-093341-a431', taskId: 'T1', token: randomUUID(), action: 'pause' };
  const send = (patch: object) => validateIpc('hub:controlTask', ['dir', 'cid', { ...command, ...patch }]);
  send({});
  send({ action: 'handoff', agent: 'codex' });
  for (const patch of [{ token: 'token' }, { action: 'delete' }, { agent: 'codex' }, { action: 'handoff' },
    { action: 'handoff', agent: 'unknown' }, { runId: '../' }, { command: 'bad' }]) {
    expect(() => send(patch)).toThrow();
  }
});

it('allows only a source, token and bounded viewport to start dev previews', () => {
  const input = { dir: 'project', token: randomUUID(), bounds: { x: 12, y: 50, width: 720, height: 500 } };
  const start = (patch: object) => validateIpc('hub:startDevPage', [{ ...input, ...patch }]);
  start({});
  start({ runId: '20261220-093341-a431' });
  for (const patch of [{ command: 'npm start' }, { port: 3000 }, { url: 'https://example.org' },
    { runId: '../' }, { bounds: { ...input.bounds, width: Infinity } }]) expect(() => start(patch)).toThrow();
  for (const method of ['hub:capturePage', 'hub:devPageStatus']) {
    validateIpc(method, [input.token]);
    expect(() => validateIpc(method, ['stale'])).toThrow();
    expect(() => validateIpc(method, [input.token, 'project'])).toThrow();
  }
});

it('pauses just this worker, protects the workspace snapshot and resumes from the same checkout once', async () => {
  const dir = makeRepo();
  const plan = {
    goal: '文案', summary: '写一行字',
    tasks: [{ id: 'T1', title: '写入结果', type: 'writing', instructions: 'write output.txt', dependsOn: [] }],
  };
  const attempts: string[] = [];
  let started = false;
  const worker = new MockAdapter('claude', async (_, opts) => {
    if (opts.mode === 'readonly') return { structured: { reply: 'plan', plan } };
    attempts.push(opts.cwd);
    const file = join(opts.cwd, 'output.txt');
    if (attempts.length === 1) {
      writeFileSync(file, 'first');
      started = true;
      await new Promise<void>((resolve) => {
        if (opts.signal!.aborted) resolve();
        else opts.signal!.addEventListener('abort', () => resolve(), { once: true });
      });
      return { ok: false, error: 'cancelled' };
    }
    expect(readFileSync(file, 'utf8')).toBe('first');
    writeFileSync(file, 'first and second');
    return { text: 'done' };
  });
  const sessions = new ProjectSessions(() => {}, d => Hub.open(d, { adapters: { claude: worker } }));
  const { workspace } = await sessions.open(dir);
  const other = makeRepo();
  await sessions.open(other);
  await sessions.chat(dir, 'plan');
  const cid = workspace.state.conversationId;
  const current = () => workspace.state.liveTasks[0]?.control;
  const pending = sessions.execute(dir, workspace.state.messages.at(-1)!.id, undefined, async () => 'worktree');
  try {
    const wait = { interval: 20, timeout: 12000 };
    await vi.waitFor(() => expect(started && current()?.phase).toBe('running'), wait);
    const { token, taskId, runId } = current()!;
    const pause = { token, taskId, runId, action: 'pause' as const };
    expect(() => sessions.controlTask(other, cid, pause)).toThrow();
    expect(() => sessions.controlTask(dir, 'stale', pause)).toThrow();
    expect(() => sessions.controlTask(dir, cid, { ...pause, runId: '20260101-000000-aaaa' })).toThrow();
    sessions.controlTask(dir, cid, pause);
    expect(() => sessions.controlTask(dir, cid, pause)).toThrow();
    await vi.waitFor(() => expect(current()?.phase).toBe('paused'), wait);
    expect(workspace.state.requests).toHaveLength(1);
    expect(loadWorkspace(dir)?.liveTasks[0]?.control).toBeUndefined();
    const resume = { ...pause, token: current()!.token, action: 'resume' as const };
    expect(resume.token).not.toBe(token);
    sessions.controlTask(dir, cid, resume);
    expect(() => sessions.controlTask(dir, cid, resume)).toThrow();
    await pending;
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toBe(attempts[1]);
    expect(attempts[0]).not.toBe(dir);
    expect(workspace.state.liveTasks[0].status).toBe('done');
    expect(current()).toBeUndefined();
    expect(workspace.state.requests).toHaveLength(0);
    expect(workspace.state.messages.some(m => m.assistance?.outcome === 'answered')).toBe(true);
    expect(() => sessions.controlTask(dir, cid, resume)).toThrow();
  } finally {
    if (workspace.state.jobId) workspace.action({ type: 'stop', jobId: workspace.state.jobId }, () => {});
    await pending;
  }
}, 40000);
