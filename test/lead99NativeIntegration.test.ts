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
    goalStage: { id: grantId, index: session.rounds.length },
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
