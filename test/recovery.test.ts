import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { cpSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Hub, type Plan } from '../src/core/index.js';
import { interrupted, reconcileInterrupted } from '../src/core/recovery.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { loadWorkspace, saveWorkspace } from '../desktop/electron/workspaces.js';
import { makeRepo, MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
});
afterEach(() => vi.unstubAllEnvs());

const plan: Plan = {
  goal: 'test',
  summary: 'test',
  tasks: ['A', 'B'].map((id) => ({ id, title: id, type: 'general', instructions: id, dependsOn: [] })),
};
const confirm = async () => 'worktree' as const;
const wait = (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy(), { interval: 25, timeout: 12000 });

async function declineAndInterrupt() {
  const cwd = makeRepo();
  const agent = new MockAdapter('claude', (prompt, opts) => {
    if (opts.mode === 'readonly') return { structured: { reply: 'plan', plan } };
    if (opts.resumeId) {
      writeFileSync(join(opts.cwd, 'continued.txt'), opts.resumeId);
      return { text: 'done' };
    }
    const id = /你的任务：(\w+)/.exec(prompt)![1];
    writeFileSync(join(opts.cwd, id + '.txt'), 'draft');
    return { text: 'AGENT_HUB_REQUEST ' + JSON.stringify({ kind: 'input', question: id + '?' }), sessionId: id };
  });
  const open = () => new ProjectSessions(() => {}, (dir) => Hub.open(dir, { adapters: { claude: agent } }));
  const sessions = open();
  const { workspace } = await sessions.open(cwd);
  await sessions.chat(cwd, 'plan');
  const run = sessions.execute(cwd, workspace.state.messages.at(-1)!.id, undefined, confirm);
  await wait(() => workspace.state.requests?.length === 2);
  const id = workspace.state.runId!;
  const conversation = workspace.state.conversationId;
  const dir = join(process.env.AGENT_HUB_HOME!, 'runs', id);
  const file = join(dir, 'checkpoint.json');
  const read = () => ({ ...JSON.parse(readFileSync(file, 'utf8')), pid: 2147483647 });
  const stale = read();
  const card = workspace.state.requests!.find((c) => c.participants[0].taskId === 'A')!;
  await sessions.respond(cwd, conversation, { id: card.id, action: 'decline' }, confirm);
  // Wait until A's worker has stopped, with B still parked behind the wave barrier.
  await wait(() => readFileSync(join(dir, 'A-claude.log'), 'utf8').includes('已停止'));
  const checkpoint = read();
  const chat = loadWorkspace(cwd)!;
  sessions.stopAll();
  await run;
  renameSync(join(dir, 'result.json'), join(dir, 'stopped-fixture.json'));
  writeFileSync(file, JSON.stringify(checkpoint));
  saveWorkspace(cwd, chat);
  return { open, cwd, agent, file, id, conversation, stale, chat, checkpoint };
}

it('does not offer a paused task to another directory copied back to the original path', async () => {
  const { cwd, id } = await declineAndInterrupt();
  expect(interrupted(id, cwd)).toBeDefined();
  renameSync(cwd, cwd + '.moved');
  cpSync(cwd + '.moved', cwd, { recursive: true });
  expect(interrupted(id, cwd)).toBeUndefined();
}, 30000);

it('persists a declined task before the wave finishes and resumes only the other question once', async () => {
  const { open, cwd, agent, id, conversation, checkpoint } = await declineAndInterrupt();
  expect(Object.keys(checkpoint.jobs)).toEqual(['B']);
  expect(checkpoint.results).toMatchObject([{ task: { id: 'A' }, status: 'cancelled', ok: false }]);
  const sessions = open();
  const { workspace } = await sessions.open(cwd);
  const previous = workspace.state.requests![0];
  expect(previous.recovery?.taskIds).toEqual(['B']);
  const resume = () => sessions.respond(cwd, conversation, { id: previous.id, action: 'resume' }, confirm);
  const work = resume();
  try {
    await wait(() => workspace.state.requests?.some((c) => c.phase === 'waiting'));
    expect(workspace.state.requests?.flatMap((c) => c.participants.map((p) => p.taskId))).toEqual(['B']);
    expect(interrupted(id, cwd)).toBeUndefined();
    expect(() => resume()).toThrow();
    expect(() => sessions.respond(cwd, conversation, { id: previous.id, action: 'answer', text: 'late' }, confirm)).toThrow();
    const next = workspace.state.requests![0];
    await sessions.respond(cwd, conversation, { id: next.id, action: 'answer', text: 'continue' }, confirm);
    await work;
    expect(workspace.state.liveTasks.find((t) => t.task.id === 'A')?.status).toBe('cancelled');
    expect(interrupted(id, cwd)).toBeUndefined();
    expect(agent.calls.filter((c) => c.opts.mode === 'worker').map((c) => c.opts.resumeId)).toEqual([
      undefined, undefined, 'B',
    ]);
  } finally {
    sessions.stopAll();
    await work;
  }
}, 30000);

it('reconciles a stop saved in chat before the checkpoint, without closing another request or another run', async () => {
  const { cwd, id, file, stale, chat } = await declineAndInterrupt();
  const decision = chat.messages.find((m) => m.assistance?.outcome === 'declined')!.assistance!;
  const old = JSON.stringify(stale);
  writeFileSync(file, old);
  reconcileInterrupted(id, cwd, [{ ...decision, stableId: crypto.randomUUID() }]);
  reconcileInterrupted(id, tempDir(), [decision]);
  expect(readFileSync(file, 'utf8')).toBe(old);
  reconcileInterrupted(id, cwd, [decision]);
  const repaired = interrupted(id, cwd)!.data;
  expect(repaired.jobs!.A).toMatchObject({ dismissed: true });
  expect(repaired.jobs!.B).not.toHaveProperty('dismissed');
  const final = readFileSync(file, 'utf8');
  reconcileInterrupted(id, cwd, [decision]);
  expect(readFileSync(file, 'utf8')).toBe(final);
}, 30000);
