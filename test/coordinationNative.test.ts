import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { makeRepo, MockAdapter, tempDir, git } from './helpers.js';
import type { CoordinationGrant, TaskGrant } from '../desktop/src/shared/coordination.js';

let home: string, dir: string, projects: ProjectSessions, center: WorkCenter, codex: MockAdapter;
let handler: ConstructorParameters<typeof MockAdapter>[1], grant: CoordinationGrant;
const list = () => center.command(dir, { type: 'list' });
const confirm = vi.fn(async () => true);
const hooks = { validate: vi.fn(async () => {}), claim: vi.fn(() => {}) };
const open = async () => {
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex } }),
    async () => true,
  );
  await projects.open(dir);
  center = new WorkCenter(projects, confirm);
};
const status = () => center.coordinationStatus(dir, grant.id);
const start = (draft = false) => center.startCoordination(dir, grant, hooks, draft);
const finish = async () => {
  await vi.waitFor(() => expect(center.isCoordinating(dir)).toBe(false), { interval: 40, timeout: 40000 });
  expect(projects.hasWorkSession(dir)).toBe(false);
  return status();
};
const task = (id: string): TaskGrant => ({
  taskId: id,
  title: '任务 ' + id,
  member: 'codex',
  fingerprint: list().members.find((m) => m.id === 'codex')!.fingerprint,
  label: 'Codex',
  prompt: 'work ' + id,
  reason: '测试',
});
beforeEach(async () => {
  vi.clearAllMocks();
  home = tempDir();
  dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false, concurrency: 2, parallelWorkers: true }),
  );
  handler = (p, { cwd, resumeId }) => {
    writeFileSync(join(cwd, p.slice(-1) + '.txt'), p.slice(-6));
    return { text: 'ok', sessionId: resumeId ?? randomUUID(), tokens: 7 };
  };
  codex = new MockAdapter('codex', (p, o) => handler(p, o), { version: 'codex-cli 0.179.0' });
  await open();
  grant = {
    id: randomUUID(),
    projectKey: list().projectKey,
    revision: '1'.repeat(64),
    conversationId: projects.states[0].conversationId,
    messageId: randomUUID(),
    base: git(dir, 'rev-parse', 'HEAD'),
    ref: 'refs/heads/main',
    goal: '目标',
    tasks: [task('A')],
    afterFirst: false,
    combine: false,
    minutes: 10,
    expiresAt: Date.now() + 600000,
    callLimit: 1,
  };
});
afterEach(async () => {
  projects.stopAll();
  if (center.isCoordinating(dir)) {
    await center.stopCoordination(dir, grant.id);
    await finish();
  }
  vi.unstubAllEnvs();
  for (const p of [dir, home]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
});

it('reserves once, appends drafts without executing and refuses replay across restart', async () => {
  const s = center.command(dir, {
    type: 'create',
    projectKey: grant.projectKey,
    member: 'codex',
    fingerprint: grant.tasks[0].fingerprint,
  }).sessions[0];
  center.command(dir, { type: 'draft', projectKey: grant.projectKey, id: s.id, text: '先保留' });
  grant.tasks[0].sessionId = s.id;
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  expect(await start(true)).toMatchObject({ phase: 'draft', calls: 0 });
  expect(list().sessions.find((t) => t.id === s.id)!.draft).toBe('先保留\n\nwork A');
  expect(list().sessions[0].rounds).toEqual([]);
  await open();
  expect((await status()).phase).toBe('draft');
  grant.conversationId = projects.states[0].conversationId;
  await expect(start()).rejects.toThrow(/已登记/);
  expect(hooks.claim).toHaveBeenCalledTimes(1);
  expect(codex.calls).toHaveLength(0);
  expect(confirm).not.toHaveBeenCalled();
});

it('binds the exact session, retains an unrelated draft and resumes the authorized candidate with no extra prompt', async () => {
  await start();
  const first = await finish();
  expect(first, first.message).toMatchObject({
    phase: 'completed',
    calls: 1,
    tasks: [{ phase: 'pending', round: { calls: 1, tokens: 7 } }],
  });
  const { sessionId, round } = first.tasks[0];
  center.command(dir, { type: 'draft', projectKey: grant.projectKey, id: sessionId!, text: '我的草稿' });
  await open();
  grant.conversationId = projects.states[0].conversationId;
  await expect(start()).rejects.toThrow(/已登记/);
  grant = {
    ...grant,
    id: randomUUID(),
    messageId: randomUUID(),
    tasks: [{ ...task('C'), sessionId, lastId: round!.id, candidateId: round!.id, candidateHead: round!.head }],
  };
  await start();
  const second = await finish();
  expect(second, second.message).toMatchObject({
    phase: 'completed',
    calls: 1,
    tasks: [{ round: { continuity: 'verified', from: round!.head } }],
  });
  expect(codex.calls).toHaveLength(2);
  expect(codex.calls[1].opts.resumeId).toBeTruthy();
  expect(codex.calls[1].opts.cwd).toBe(codex.calls[0].opts.cwd);
  expect(list().sessions[0].draft).toBe('我的草稿');
  expect(confirm).not.toHaveBeenCalled();
}, 60000);

it('passes only a proven new upstream version, then combines without writing the project', async () => {
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  grant.afterFirst = true;
  grant.combine = true;
  await start();
  const result = await finish();
  expect(result, result.message).toMatchObject({
    phase: 'completed',
    calls: 2,
    combination: { phase: 'pending', canReview: true },
  });
  expect(result.tasks[1].round!.from).toBe(result.tasks[0].round!.head);
  expect(codex.calls[1].opts.resumeId).toBeUndefined();
  expect(existsSync(join(codex.calls[1].opts.cwd, 'A.txt'))).toBe(true);
  expect(existsSync(join(dir, 'A.txt'))).toBe(false);
  await open();
  expect((await status()).combination?.id).toBe(result.combination!.id);
  expect((await usageReport(dir)).records).toHaveLength(2);
}, 60000);

it('allows only one real dispatch when two independent tasks compete for the final daily slot', async () => {
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  saveUsageSettings(dir, { mode: 'balanced', dailyLimit: 1 });
  await start();
  const result = await finish();
  expect(result).toMatchObject({ calls: 1, phase: 'failed' });
  expect(codex.calls).toHaveLength(1);
  expect(result.tasks.filter((t) => t.phase === 'pending')).toHaveLength(1);
}, 60000);
