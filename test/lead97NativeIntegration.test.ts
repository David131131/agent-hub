import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { reviewRecord } from '../src/core/review.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { makeRepo, MockAdapter, tempDir, git } from './helpers.js';
import type { CoordinationGrant, TaskGrant } from '../desktop/src/shared/coordination.js';

let home: string, dir: string, projects: ProjectSessions, center: WorkCenter, codex: MockAdapter;
let handler: ConstructorParameters<typeof MockAdapter>[1], grant: CoordinationGrant;
const list = () => center.command(dir, { type: 'list' });
const confirm = vi.fn(async () => true);
const hooks = { validate: vi.fn(async () => {}), claim: vi.fn(() => {}) };
const claude = new MockAdapter('claude', () => {
  throw Error('unexpected dispatch');
});
const open = async () => {
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex, claude } }),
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
    JSON.stringify({
      lead: 'codex',
      enabledAgents: ['codex', 'claude'],
      review: false,
      concurrency: 2,
      parallelWorkers: true,
    }),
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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const p of [dir, home]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
});

const ledgerFile = () => join(workspacePaths(dir).workSessions, 'coordination', grant.id + '.json');
const edit = (file: string, change: (value: any) => void) => {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  change(value);
  writeFileSync(file, JSON.stringify(value));
};

it('keeps the original round historical when a later candidate replaces it', async () => {
  await start();
  const first = (await finish()).tasks[0];
  const id = grant.id;
  grant = {
    ...grant,
    id: randomUUID(),
    messageId: randomUUID(),
    tasks: [
      {
        ...task('B'),
        sessionId: first.sessionId,
        lastId: first.round!.id,
        candidateId: first.round!.id,
        candidateHead: first.round!.head,
      },
    ],
  };
  await start();
  const second = (await finish()).tasks[0];
  expect(second.round?.head).toBeTruthy();
  expect(second.round?.head).not.toBe(first.round?.head);
  const old = (await center.coordinationStatus(dir, id)).tasks[0];
  expect(old).toMatchObject({ evidence: 'stale', round: { id: first.round!.id, canReview: false } });
  expect(second.evidence).toBe('current');
  expect(codex.calls[1].opts.resumeId).toBeTruthy();
}, 60000);

it('does not use stale checks for a dirty, unprovable or discarded candidate', async () => {
  await start();
  const original = (await finish()).tasks[0];
  const { target, file, run } = reviewRecord(original.round!.id);
  const path = join(target, 'A.txt');
  const data = readFileSync(path);
  writeFileSync(path, 'outside change');
  expect((await status()).tasks[0]).toMatchObject({ evidence: 'stale', round: { canReview: false } });
  writeFileSync(path, data);
  expect((await status()).tasks[0].evidence).toBe('current');
  const saved = readFileSync(file);
  edit(file, (x) => (x.delivery.verification = { status: 'passed', checks: [{ name: 'unrelated', state: 'passed' }] }));
  expect((await status()).tasks[0]).toMatchObject({ evidence: 'unknown', round: { canReview: false } });
  writeFileSync(file, saved);
  const plan = join(run.logDir, 'plan.json');
  const originalPlan = readFileSync(plan);
  edit(plan, (x) => (x.workSessionId = randomUUID()));
  expect((await status()).tasks[0].evidence).not.toBe('current');
  writeFileSync(plan, originalPlan);
  edit(file, (x) => (x.delivery.outcome = 'discarded'));
  expect((await status()).tasks[0]).toMatchObject({
    evidence: 'stale',
    round: { phase: 'discarded', canReview: false },
  });
}, 60000);

it('binds combination evidence to the saved output as well as both inputs after restart', async () => {
  grant.tasks.push(task('B'));
  grant.callLimit = 2;
  grant.afterFirst = true;
  grant.combine = true;
  await start();
  const first = await finish();
  expect(first.combination).toMatchObject({ phase: 'pending', canReview: true });
  await open();
  expect((await status()).combination?.canReview).toBe(true);
  const ledger = readFileSync(ledgerFile());
  edit(ledgerFile(), (x) => (x.combination.head = 'a'.repeat(40)));
  expect((await status()).combination).toMatchObject({ stale: true, canReview: false });
  writeFileSync(ledgerFile(), ledger);
  const combo = first.combination!;
  const plan = join(reviewRecord(combo.id).run.logDir, 'plan.json');
  const original = readFileSync(plan);
  edit(plan, (x) => (x.workInputs[0].id = randomUUID()));
  expect((await status()).combination).toMatchObject({ stale: true, canReview: false });
  writeFileSync(plan, original);
  await projects.decide(dir, combo.id, combo.head!, 'accept');
  const published = (await status()).combination!;
  expect(published).toMatchObject({ phase: 'published', canReview: true });
  expect(published.stale).not.toBe(true);
  await projects.decide(dir, combo.id, combo.head!, 'undo');
  expect((await status()).combination).toMatchObject({ phase: 'reverted', canReview: false, stale: true });
  expect(codex.calls).toHaveLength(2);
}, 60000);

function request(taskId = 'A') {
  const member = list().members.find((m) => m.id === 'claude')!;
  return {
    id: grant.id,
    taskId,
    projectKey: grant.projectKey,
    member: member.id,
    fingerprint: member.fingerprint,
    text: '只接手这一项。保留原草稿。',
  };
}
function failedPair() {
  grant.tasks.push(task('B'));
  grant.afterFirst = true;
  grant.callLimit = 2;
  handler = () => ({ sessionId: randomUUID(), text: 'already done' });
}
it('hands off a failed task or blocked dependency once, keeping both original sessions and group unchanged', async () => {
  failedPair();
  await start();
  const result = await finish();
  expect(result.tasks.map((t) => t.phase)).toEqual(['failed', 'blocked']);
  for (const t of result.tasks)
    center.command(dir, {
      type: 'draft',
      projectKey: grant.projectKey,
      id: t.sessionId!,
      text: '我的' + t.taskId + '草稿',
    });
  const before = list();
  const initialFiles = before.sessions.map((s) => join(workspacePaths(dir).workSessions, s.id + '.json'));
  const contents = initialFiles.map((f) => readFileSync(f, 'utf8'));
  const input = request();
  const duplicate = await Promise.allSettled([
    center.reassignCoordination(dir, input),
    center.reassignCoordination(dir, input),
  ]);
  expect(duplicate.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
  const a = (await status()).tasks[0].reassigned!;
  expect(a.member).toBe('claude');
  const b = (await center.reassignCoordination(dir, request('B'))).tasks[1].reassigned!;
  expect(b.sessionId).not.toBe(a.sessionId);
  expect(list().sessions).toHaveLength(4);
  expect(list().groups).toEqual(before.groups);
  for (const { sessionId } of [a, b]) {
    const s = list().sessions.find((s) => s.id === sessionId)!;
    expect(s).toMatchObject({ draft: input.text, rounds: [], member: { id: 'claude' } });
    const data = JSON.parse(readFileSync(join(workspacePaths(dir).workSessions, s.id + '.json'), 'utf8'));
    expect(data.checkout).toBeUndefined();
    expect(data.session.candidateId).toBeUndefined();
    expect(data.session.forkedFrom).toBeUndefined();
    expect(data.group).toBeUndefined();
  }
  expect(initialFiles.map((f) => readFileSync(f, 'utf8'))).toEqual(contents);
  await open();
  expect((await status()).tasks.map((t) => t.reassigned)).toEqual([a, b]);
  await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  // Simulate a crash after the new session is durable and before ledger projection.
  edit(ledgerFile(), (x) => delete x.tasks[0].reassigned);
  await open();
  expect((await status()).tasks[0].reassigned).toEqual(a);
  await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  expect(list().sessions).toHaveLength(4);
  expect(codex.calls).toHaveLength(1);
  expect(claude.calls).toHaveLength(0);
  expect(confirm).not.toHaveBeenCalled();
  expect((await status()).calls).toBe(1);
}, 60000);

it('rejects another project, stale or same recipient, unsafe text, unknown receipts and stopped or recovered work', async () => {
  failedPair();
  await start();
  const result = await finish();
  const input = request();
  for (const change of [
    { projectKey: 'a'.repeat(64) },
    { member: 'codex' as const, fingerprint: grant.tasks[0].fingerprint },
    { fingerprint: '0'.repeat(64) },
    { text: '' },
    { text: ' '.repeat(3) },
    { text: 'x'.repeat(16001) },
    { text: 'api_key=not-a-credential' },
    { taskId: 'X' },
  ]) {
    await expect(center.reassignCoordination(dir, { ...input, ...change })).rejects.toThrow();
  }
  const ledger = readFileSync(ledgerFile());
  for (const phase of ['draft', 'interrupted', 'running', 'stopped']) {
    edit(ledgerFile(), (x) => (x.phase = phase));
    await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  }
  writeFileSync(ledgerFile(), ledger);
  const file = join(workspacePaths(dir).workSessions, result.tasks[0].sessionId + '.json');
  edit(
    file,
    (x) => (x.session.rounds[0].guidance = [{ id: randomUUID(), status: 'sending', at: Date.now(), text: '原补充' }]),
  );
  await open();
  expect((await status()).tasks[0].round?.guidance?.[0].status).toBe('unknown');
  await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  await expect(center.reassignCoordination(dir, request('B'))).rejects.toThrow();
  expect(list().sessions).toHaveLength(2);
  expect(claude.calls).toHaveLength(0);
}, 60000);

it('only considers an accepted report current at its published commit and respects undo', async () => {
  await start();
  const first = (await finish()).tasks[0];
  const r = first.round!;
  await expect(center.reassignCoordination(dir, request())).rejects.toThrow();
  await projects.decide(dir, r.id, r.head!, 'accept');
  await open();
  expect((await status()).tasks[0]).toMatchObject({
    phase: 'published',
    evidence: 'current',
    round: { canReview: true },
  });
  writeFileSync(join(dir, 'A.txt'), 'newer');
  expect((await status()).tasks[0]).toMatchObject({ evidence: 'stale', round: { canReview: false } });
  writeFileSync(join(dir, 'A.txt'), 'work A');
  await projects.decide(dir, r.id, r.head!, 'undo');
  expect((await status()).tasks[0]).toMatchObject({
    phase: 'reverted',
    evidence: 'stale',
    round: { canReview: false },
  });
}, 60000);

it('accepts a draft from a proven failed check only for unchanged versions, never including native IDs', async () => {
  const thread = randomUUID();
  handler = (_p, { cwd }) => {
    writeFileSync(join(cwd, 'data.json'), '{');
    return { sessionId: thread, text: 'done' };
  };
  await start();
  const result = await finish();
  const t = result.tasks[0];
  expect(t).toMatchObject({ phase: 'pending', evidence: 'current', round: { verification: 'failed' } });
  const input = request();
  await expect(center.reassignCoordination(dir, { ...input, text: thread })).rejects.toThrow();
  const path = join(reviewRecord(t.round!.id).target, 'data.json');
  writeFileSync(path, '{}');
  await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  writeFileSync(path, '{');
  const original = codex;
  codex = new MockAdapter(
    'codex',
    () => {
      throw Error('unexpected call');
    },
    { version: 'codex-cli 0.188.0' },
  );
  await open();
  expect((await status()).tasks[0]).toMatchObject({ evidence: 'stale', round: { canReview: false } });
  await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  codex = original;
  await open();
  const next = await center.reassignCoordination(dir, input);
  expect(next.tasks[0].reassigned?.member).toBe('claude');
  expect(JSON.stringify(next)).not.toContain(thread);
  expect(codex.calls).toHaveLength(1);
  expect(claude.calls).toHaveLength(0);
}, 60000);

it('keeps the failed round separate when a new review passes on the same commit', async () => {
  const flag = join(home, 'check-ok');
  writeFileSync(
    join(dir, 'check.cjs'),
    "process.exit(require('node:fs').existsSync(" + JSON.stringify(flag) + ')?0:1)',
  );
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'local test');
  grant.base = git(dir, 'rev-parse', 'HEAD');
  await start();
  const first = (await finish()).tasks[0];
  const r = first.round!;
  expect(r.verification).toBe('failed');
  const target = { projectKey: grant.projectKey, id: first.sessionId!, candidateId: r.id, head: r.head! };
  writeFileSync(flag, 'ready');
  await center.request(dir, { type: 'recheck', ...target });
  const diagnostic = (await status()).tasks[0];
  expect(diagnostic.round?.recheck?.checks.every((c) => c.state === 'passed')).toBe(true);
  expect(diagnostic).toMatchObject({ evidence: 'current', round: { id: r.id, verification: 'failed' } });
  await center.request(dir, { type: 'revalidate', ...target });
  const newer = list().sessions[0].rounds.at(-1)!;
  expect(newer).toMatchObject({ head: r.head, verification: 'passed', revalidatedFrom: r.id });
  expect(newer.id).not.toBe(r.id);
  await open();
  expect((await status()).tasks[0]).toMatchObject({
    evidence: 'stale',
    round: { id: r.id, verification: 'failed', canReview: false },
  });
  await expect(center.reassignCoordination(dir, request())).rejects.toThrow();
  expect(codex.calls).toHaveLength(1);
  expect(claude.calls).toHaveLength(0);
}, 60000);

it('keeps source and destination pins during asynchronous checks and rejects work that has advanced', async () => {
  failedPair();
  await start();
  const original = (await finish()).tasks[0];
  const input = request();
  const pending = center.reassignCoordination(dir, input);
  center.command(dir, { type: 'draft', id: original.sessionId!, projectKey: grant.projectKey, text: 'new local edit' });
  await expect(pending).rejects.toThrow();
  expect(list().sessions.find((s) => s.id === original.sessionId)?.draft).toBe('new local edit');
  writeFileSync(join(dir, 'README.md'), 'manual work');
  await expect(center.reassignCoordination(dir, input)).rejects.toThrow();
  expect(list().sessions).toHaveLength(2);
  expect(codex.calls).toHaveLength(1);
  expect(claude.calls).toHaveLength(0);
}, 60000);
