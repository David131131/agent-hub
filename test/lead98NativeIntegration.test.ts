import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Hub } from '../src/core/index.js';
import { newRunId } from '../src/core/executor.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { reviewRecord } from '../src/core/review.js';
import { usageReport } from '../src/core/usageStore.js';
import { FileChecks } from '../src/core/verification.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkBook, type StoredWork } from '../desktop/electron/workSessions/store.js';
import { perform, targets } from '../desktop/electron/workSessions/worker.js';
import { assessRound, nextPrompt, type AutonomyBinding } from '../desktop/electron/workSessions/autonomy/index.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import type { TaskGrant } from '../desktop/src/shared/coordination.js';
import { makeRepo, MockAdapter, tempDir, git } from './helpers.js';

let dir: string, home: string, book: WorkBook, projects: ProjectSessions, cid: string;
let codex: MockAdapter, claude: MockAdapter, grantId: string, files: FileChecks, calls: number;
let handler: ConstructorParameters<typeof MockAdapter>[1];
let controller: AbortController;
const confirm = vi.fn(async () => true);
const task: TaskGrant = {
  taskId: 'a',
  title: '更新设置',
  label: 'Codex',
  member: 'codex',
  fingerprint: 'a'.repeat(64),
  prompt: '实现设置主题。不要更改其他功能。',
  reason: 'test',
};
const firstId = randomUUID(),
  secondId = randomUUID();
beforeEach(async () => {
  home = tempDir();
  dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  grantId = randomUUID();
  files = new FileChecks();
  calls = 0;
  controller = new AbortController();
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ lead: 'codex', enabledAgents: ['codex', 'claude'], review: false }),
  );
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  writeFileSync(join(dir, 'check.cjs'), 'process.exit(0)');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'check');
  handler = (_p, { cwd, resumeId }) => {
    if (!resumeId) writeFileSync(join(cwd, 'scope.txt'), 'keep me');
    writeFileSync(join(cwd, 'settings.json'), resumeId ? '{}' : '{');
    return { text: 'first private answer', sessionId: firstId, tokens: 5 };
  };
  codex = new MockAdapter('codex', (p, o) => handler(p, o), { version: 'codex-cli 0.179.0' });
  claude = new MockAdapter('claude', (_p, { cwd }) => {
    writeFileSync(join(cwd, 'second.txt'), 'done');
    return { sessionId: secondId, text: 'ok', tokens: 7 };
  });
  projects = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { codex, claude } }),
    async () => true,
  );
  await projects.open(dir);
  cid = projects.states[0].conversationId;
  book = new WorkBook(dir, projectKey(dir));
});
afterEach(() => {
  projects.stopAll();
  vi.unstubAllEnvs();
  for (const p of [home, dir]) rmSync(p, { recursive: true, force: true, maxRetries: 3 });
});

function row(id: 'codex' | 'claude'): StoredWork {
  const member = targets(projects, dir, cid).find((t) => t.member.id === id)!.member;
  return {
    projectKey: book.projectKey,
    session: { id: randomUUID(), member, title: 'goal', updated: Date.now(), draft: 'saved draft', rounds: [] },
  };
}
function pin(item: StoredWork, kind: AutonomyBinding['kind']): AutonomyBinding {
  const last = item.session.rounds.at(-1)!;
  return { kind, owner: item.session.id, runId: last.id, head: last.head! };
}
type Input = Parameters<typeof perform>[0];
async function execute(item: StoredWork, prompt: string, autonomy?: AutonomyBinding, validate = async () => {}) {
  const { session } = item;
  const r: WorkRound = {
    id: newRunId(),
    taskId: 'work',
    prompt,
    phase: 'confirming',
    started: Date.now(),
    message: '',
    activity: [],
    files: [],
    checks: [],
  };
  const claim = projects.claimWork(dir, controller);
  const target = targets(projects, dir, cid).find((t) => t.member.id === session.member.id)!;
  session.rounds.push(r);
  const binding: NonNullable<Input['binding']> = {
    grantId,
    fileChecks: files,
    autonomy,
    controller,
    validate,
    checkSource: () => {},
    round: () => {},
    combination: () => {
      throw Error('no automatic merge');
    },
    reserve: () => {
      calls++;
      return () => {
        calls--;
      };
    },
  };
  try {
    await perform({
      sessions: projects,
      dir,
      cid,
      item,
      round: r,
      target,
      binding,
      signal: controller.signal,
      inherited:
        autonomy && autonomy.kind !== 'repair'
          ? { owner: autonomy.owner, runId: autonomy.runId, head: autonomy.head }
          : undefined,
      validateGroup: (source) => expect(source.key).toBe(book.projectKey),
      bindNative: () => {},
      setGuide: () => {},
      save: () => book.save(item),
      notify: () => {},
      confirm,
    });
  } catch (e) {
    r.phase = 'failed';
    r.message = e instanceof Error ? e.message : 'failed';
  } finally {
    r.ended = Date.now();
    book.save(item);
    claim.release();
  }
  return r;
}

it('repairs via the metered original thread, then starts the next stage in a different checkout from that candidate', async () => {
  const a = row('codex');
  const broken = await execute(a, task.prompt);
  expect(assessRound(broken).kind, JSON.stringify(broken)).toBe('repair');
  const fix = await execute(a, nextPrompt(task, broken, 'repair'), pin(a, 'repair'));
  expect(assessRound(fix).kind, JSON.stringify(fix)).toBe('passed');
  expect(fix).toMatchObject({ from: broken.head, continuity: 'verified' });
  expect(codex.calls[1].opts.resumeId).toBe(firstId);
  expect(codex.calls[1].opts.cwd).toBe(codex.calls[0].opts.cwd);
  expect(codex.calls[1].prompt).not.toContain(broken.answer);
  expect(codex.calls[1].prompt).not.toContain(task.prompt);
  expect(files.hits).toBeGreaterThan(0);
  expect(fix.checks.filter((c) => c.name === 'npm run test')).toHaveLength(1);
  const b = row('claude');
  const done = await execute(b, '下一项', pin(a, 'stage'));
  expect(assessRound(done).kind, JSON.stringify(done)).toBe('passed');
  expect(done.from).toBe(fix.head);
  expect(claude.calls[0].opts.resumeId).toBeUndefined();
  expect(claude.calls[0].opts.cwd).not.toBe(codex.calls[0].opts.cwd);
  expect(claude.calls[0].prompt).not.toContain(firstId);
  expect(claude.calls[0].prompt).not.toContain(broken.answer);
  expect(readFileSync(join(reviewRecord(done.id).target, 'settings.json'), 'utf8')).toBe('{}');
  expect(a.session.draft).toBe('saved draft');
  expect(a.checkout?.nativeId).toBe(firstId);
  expect(b.checkout?.nativeId).toBe(secondId);
  expect(calls).toBe(3);
  expect((await usageReport(dir)).records.filter((r) => r.grantId === grantId)).toHaveLength(3);
  expect(git(dir, 'status', '--porcelain')).toBe('');
  expect(confirm).not.toHaveBeenCalled();
}, 60000);

it('refuses changed source, existing receiver, and missing prior native ID before spending another call', async () => {
  const a = row('codex');
  const broken = await execute(a, task.prompt);
  expect(assessRound(broken).kind).toBe('repair');
  const source = pin(a, 'handoff');
  expect((await execute(row('claude'), 'skip failed check', pin(a, 'stage'))).phase).toBe('failed');
  const b = row('claude');
  expect((await execute(b, 'handoff', { ...source, head: 'f'.repeat(40) })).phase).toBe('failed');
  expect((await execute(b, 'handoff', source)).phase).toBe('failed');
  delete a.checkout!.nativeId;
  const bad = await execute(a, 'repair', pin(a, 'repair'));
  expect(bad.message).toContain('原生会话');
  expect(codex.calls).toHaveLength(1);
  expect(claude.calls).toHaveLength(0);
  expect(calls).toBe(1);
}, 60000);

it('allows a fresh authorized handoff with a proven failed candidate but no private transcript or thread', async () => {
  const a = row('codex');
  const broken = await execute(a, task.prompt);
  const b = row('claude');
  const next = await execute(b, nextPrompt(task, broken, 'handoff'), pin(a, 'handoff'));
  expect(next).toMatchObject({ from: broken.head, continuity: 'new' });
  expect(readFileSync(join(claude.calls[0].opts.cwd, 'settings.json'), 'utf8')).toBe('{');
  expect(claude.calls[0].opts.resumeId).toBeUndefined();
  expect(claude.calls[0].prompt).toContain(task.prompt);
  expect(claude.calls[0].prompt).not.toContain('first private');
  expect(claude.calls[0].prompt).not.toContain(firstId);
  expect(reviewRecord(broken.id).d.outcome).toBe('pending');
  expect(calls).toBe(2);
}, 60000);

it('classifies an acknowledged no-op separately from unknown delivery, without retrying it', async () => {
  handler = () => ({ text: 'ok', sessionId: firstId, tokens: 9 });
  const idle = await execute(row('codex'), 'no changes');
  expect(assessRound(idle).kind, JSON.stringify(idle)).toBe('handoff');
  handler = () => ({ text: 'ok', tokens: 9 });
  const unknown = await execute(row('codex'), 'no receipt');
  expect(assessRound(unknown).kind).toBe('blocked');
  expect(codex.calls).toHaveLength(2);
}, 60000);

it('does not fall back to a new thread when the pinned receipt disappears during validation', async () => {
  const a = row('codex');
  await execute(a, task.prompt);
  const failed = await execute(a, 'fix', pin(a, 'repair'), async () => {
    delete a.checkout!.nativeId;
  });
  expect(failed.phase).toBe('failed');
  expect(codex.calls).toHaveLength(1);
  expect(calls).toBe(1);
}, 60000);

it('does not count removing a failed test script as a verified repair', async () => {
  const a = row('codex');
  handler = (_p, { cwd, resumeId }) => {
    const scripts = resumeId ? { build: 'node check.cjs' } : { test: 'node fail.cjs' };
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }));
    writeFileSync(join(cwd, 'fail.cjs'), "throw new TypeError('missing key')");
    return { text: 'ok', sessionId: firstId, tokens: 4 };
  };
  const original = await execute(a, task.prompt);
  expect(assessRound(original).kind, JSON.stringify(original)).toBe('repair');
  const changed = await execute(a, 'fix', pin(a, 'repair'));
  expect(changed.phase, changed.message).toBe('pending');
  expect(assessRound(changed).kind).toBe('blocked');
  expect(reviewRecord(changed.id).d.verification.status).toBe('unverified');
  expect(calls).toBe(2);
}, 60000);
