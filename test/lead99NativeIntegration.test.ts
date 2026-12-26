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
import { assessRound, type AutonomyBinding } from '../desktop/electron/workSessions/autonomy/index.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { makeRepo, MockAdapter, tempDir, git } from './helpers.js';

let dir: string, home: string, book: WorkBook, projects: ProjectSessions, cid: string;
let codex: MockAdapter, claude: MockAdapter, grantId: string, files: FileChecks, calls: number;
let handler: ConstructorParameters<typeof MockAdapter>[1];
let controller: AbortController;
const confirm = vi.fn(async () => true);
const task = '添加设置页，旧阶段的私有说明。';
const next = '本项：添加夜间模式。\n仅修改设置，不改变其他主题。\n验收条件：重启后仍保留选择。';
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
    writeFileSync(join(cwd, 'settings.json'), JSON.stringify({ stage: codex.calls.length }));
    return { text: 'first private answer', sessionId: firstId, tokens: 5 };
  };
  codex = new MockAdapter('codex', (p, o) => handler(p, o), { version: 'codex-cli 0.179.0' });
  claude = new MockAdapter('claude', (_p, { cwd }) => {
    writeFileSync(join(cwd, 'second.txt'), 'done ' + claude.calls.length);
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
  const lastIndex = session.rounds.at(-1)?.goalStage?.index ?? -1;
  const r: WorkRound = {
    id: newRunId(),
    taskId: 'work',
    goalStage: { id: grantId, index: autonomy?.kind === 'repair' ? lastIndex : lastIndex + 1 },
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
        autonomy && ['stage', 'handoff'].includes(autonomy.kind)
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

it('continues only the pinned native thread and uses fresh checks on each distinct candidate', async () => {
  const a = row('codex');
  const first = await execute(a, task);
  expect(assessRound(first).kind, JSON.stringify(first)).toBe('passed');
  const second = await execute(a, next, pin(a, 'continue'));
  expect(assessRound(second).kind, JSON.stringify(second)).toBe('passed');
  expect(second).toMatchObject({ from: first.head, continuity: 'verified', prompt: next });
  expect(second.head).not.toBe(first.head);
  expect(a.session.candidateId).toBe(second.id);
  expect(a.checkout?.nativeId).toBe(firstId);
  expect(codex.calls[1].opts.resumeId).toBe(firstId);
  expect(codex.calls[1].opts.cwd).toBe(codex.calls[0].opts.cwd);
  const { prompt } = codex.calls[1];
  expect(prompt).toContain(next);
  for (const value of [firstId, first.answer!, task, first.head!, 'scope.txt', '近期候选摘要'])
    expect(prompt).not.toContain(value);
  for (const [index, r] of [first, second].entries()) {
    const record = reviewRecord(r.id);
    expect(record.range.head).toBe(r.head);
    expect(r.checks.filter((c) => c.name === 'npm run test')).toHaveLength(1);
    expect(record.d.verification.checks).toEqual(r.checks);
    expect(JSON.parse(readFileSync(join(record.target, 'settings.json'), 'utf8'))).toEqual({ stage: index + 1 });
  }
  expect(files.hits).toBeGreaterThan(0);
  expect(a.session.draft).toBe('saved draft');
  expect(calls).toBe(2);
  const records = (await usageReport(dir)).records.filter((r) => r.grantId === grantId);
  expect(records).toHaveLength(2);
  expect(records.find((r) => r.runId === second.id)).toMatchObject({
    continuation: 'native',
    contextChars: { summary: 0 },
  });
  expect(claude.calls).toHaveLength(0);
  expect(confirm).not.toHaveBeenCalled();
  expect(git(dir, 'status', '--porcelain')).toBe('');
}, 60000);

it('checks the working tree again after the meter waits for approval', async () => {
  const a = row('codex');
  const first = await execute(a, task);
  let validations = 0;
  const cwd = codex.calls[0].opts.cwd;
  const second = await execute(a, next, pin(a, 'continue'), async () => {
    if (++validations === 2) writeFileSync(join(cwd, 'manual.txt'), 'user edit');
  });
  expect(validations).toBe(2);
  expect(second.phase, second.message).toBe('failed');
  expect(calls).toBe(1);
  expect(codex.calls).toHaveLength(1);
  expect(a.session.candidateId).toBe(first.id);
  expect(a.checkout?.nativeId).toBe(firstId);
  expect(readFileSync(join(cwd, 'manual.txt'), 'utf8')).toBe('user edit');
}, 60000);

it.each([
  ['wrong', secondId],
  ['missing', undefined],
] as const)(
  'stops after a %s native receipt without fallback or re-delivery',
  async (_name, receipt) => {
    const a = row('codex');
    const first = await execute(a, task);
    handler = (_p, { cwd }) => {
      writeFileSync(join(cwd, 'unsafe.txt'), 'wrong receipt');
      return { text: 'do not persist this answer', sessionId: receipt, tokens: 8 };
    };
    const failed = await execute(a, next, pin(a, 'continue'));
    expect(failed).toMatchObject({ phase: 'failed', continuity: 'unverified' });
    expect(assessRound(failed).kind).toBe('blocked');
    expect(JSON.stringify(failed)).not.toContain('do not persist');
    expect(a.session.candidateId).toBe(first.id);
    expect(a.checkout).toBeUndefined();
    expect(codex.calls[1].opts.resumeId).toBe(firstId);
    expect(codex.calls).toHaveLength(2);
    expect(claude.calls).toHaveLength(0);
    expect(calls).toBe(2);
    expect((await usageReport(dir)).records.filter((r) => r.grantId === grantId)).toHaveLength(2);
    expect(reviewRecord(first.id).d.verification.status).toBe('passed');
  },
  60000,
);

it('keeps a passed receipt historical when checks fail on the next stage, and blocks the third', async () => {
  const a = row('codex');
  const first = await execute(a, task);
  handler = (_p, { cwd }) => {
    writeFileSync(join(cwd, 'check.cjs'), "throw new TypeError('expected value')");
    return { sessionId: firstId, text: 'OK' };
  };
  const second = await execute(a, next, pin(a, 'continue'));
  expect(assessRound(second).kind, JSON.stringify(second)).toBe('repair');
  expect(reviewRecord(first.id).d.verification.status).toBe('passed');
  expect(reviewRecord(second.id).d.verification.status).toBe('failed');
  expect(first.checks.find((c) => c.name === 'npm run test')?.state).toBe('passed');
  expect(second.checks.find((c) => c.name === 'npm run test')?.state).toBe('failed');
  const denied = await execute(a, 'third', pin(a, 'continue'));
  expect(denied.phase).toBe('failed');
  expect(a.session.candidateId).toBe(second.id);
  expect(codex.calls).toHaveLength(2);
  expect(calls).toBe(2);
}, 60000);

it('accepts an explicitly authorized unchecked stage, without treating it as passed', async () => {
  const a = row('codex');
  handler = (_p, { cwd, resumeId }) => {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify(resumeId ? { scripts: { test: 'node check.cjs' } } : {}));
    writeFileSync(join(cwd, 'phase.txt'), resumeId ? 'second' : 'first');
    return { sessionId: firstId, text: 'done' };
  };
  const first = await execute(a, task);
  expect(assessRound(first).kind, JSON.stringify(first)).toBe('unchecked');
  const second = await execute(a, next, pin(a, 'continue'));
  expect(assessRound(second).kind, JSON.stringify(second)).toBe('passed');
  expect(reviewRecord(first.id).d.verification.status).toBe('unverified');
  expect(codex.calls[1].opts.resumeId).toBe(firstId);
  expect(calls).toBe(2);
}, 60000);

it('rejects an altered checkout binding in the original delivery plan before metering', async () => {
  const a = row('codex');
  const first = await execute(a, task);
  const path = join(reviewRecord(first.id).run.logDir, 'plan.json');
  const plan = JSON.parse(readFileSync(path, 'utf8'));
  plan.workCheckout.key = '0'.repeat(64);
  writeFileSync(path, JSON.stringify(plan));
  const denied = await execute(a, next, pin(a, 'continue'));
  expect(denied.phase).toBe('failed');
  expect(denied.activity).toEqual([]);
  expect(a.session.candidateId).toBe(first.id);
  expect(calls).toBe(1);
  expect(codex.calls).toHaveLength(1);
}, 60000);

it('preserves another native member across stages', async () => {
  const a = row('claude');
  const first = await execute(a, task);
  const second = await execute(a, next, pin(a, 'continue'));
  expect(second.continuity).toBe('verified');
  expect(claude.calls[1].opts.resumeId).toBe(secondId);
  expect(claude.calls[1].opts.cwd).toBe(claude.calls[0].opts.cwd);
  expect(assessRound(second).kind, JSON.stringify(second)).toBe('passed');
  expect(second.from).toBe(first.head);
  expect(codex.calls).toHaveLength(0);
  expect(calls).toBe(2);
}, 60000);

it('pins a new receipt after repair and advances more than one stage on the same checkout', async () => {
  const a = row('codex');
  const normal = handler;
  handler = (_p, { cwd }) => {
    writeFileSync(join(cwd, 'settings.json'), '{');
    return { sessionId: firstId, text: 'broken' };
  };
  const broken = await execute(a, task);
  expect(assessRound(broken).kind).toBe('repair');
  handler = normal;
  const fixed = await execute(a, '修复设置格式。', pin(a, 'repair'));
  expect(assessRound(fixed).kind, JSON.stringify(fixed)).toBe('passed');
  const second = await execute(a, next, pin(a, 'continue'));
  expect(assessRound(second).kind, JSON.stringify(second)).toBe('passed');
  const third = await execute(a, '第三阶段，保持前两项功能。', pin(a, 'continue'));
  expect(assessRound(third).kind, JSON.stringify(third)).toBe('passed');
  expect(a.session.candidateId).toBe(third.id);
  expect(a.checkout?.runId).toBe(broken.id);
  expect([fixed.from, second.from, third.from]).toEqual([broken.head, fixed.head, second.head]);
  expect(calls).toBe(4);
  expect(new Set(codex.calls.map((c) => c.opts.cwd)).size).toBe(1);
  expect(codex.calls.map((c) => c.opts.resumeId)).toEqual([undefined, firstId, firstId, firstId]);
}, 60000);
