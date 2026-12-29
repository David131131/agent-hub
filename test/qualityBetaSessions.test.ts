import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { filePatch } from '../desktop/electron/diff.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { Hub } from '../src/core/index.js';
import { reviewRecord } from '../src/core/review.js';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';

let dir: string, home: string, projects: ProjectSessions, work: WorkCenter, codex: MockAdapter;
let id: string, projectKey: string, fingerprint: string;
const session = () => work.command(dir, { type: 'list' }).sessions.find(s => s.id === id)!;
const read = (path: string) => readFileSync(join(path, 'README.md'), 'utf8');
async function reopen() {
  projects = new ProjectSessions(() => {}, async path => Hub.open(path, {
    adapters: { codex, claude: new MockAdapter('claude', () => { throw Error('unexpected Lead call'); }) },
  }), async () => true);
  await projects.open(dir);
  work = new WorkCenter(projects, async () => true);
}
async function phase(text: string) {
  const prev = session();
  work.command(dir, {
    type: 'run', id, projectKey, fingerprint, text,
    lastId: prev.rounds.at(-1)?.id, candidateId: prev.candidateId,
  });
  await vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { interval: 50, timeout: 30000 });
  const round = session().rounds.at(-1)!;
  expect(round, round.message).toMatchObject({ phase: 'pending', calls: 1 });
  return round;
}
beforeEach(async () => {
  dir = makeRepo();
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ enabledAgents: ['codex', 'claude'], lead: 'claude', review: false }));
  const native = randomUUID();
  codex = new MockAdapter('codex', (_, { cwd }) => {
    writeFileSync(join(cwd, 'README.md'), codex.calls.length === 1 ? 'theme\n' : 'theme and mobile\n');
    return { text: 'done', sessionId: native };
  });
  await reopen();
  const state = work.command(dir, { type: 'list' });
  projectKey = state.projectKey;
  fingerprint = state.members.find(m => m.id === 'codex')!.fingerprint;
  id = work.command(dir, { type: 'create', member: 'codex', projectKey, fingerprint }).sessions[0].id;
});
afterEach(async () => {
  if (projects?.hasWorkSession(dir)) {
    projects.stopAll();
    await vi.waitFor(() => expect(projects.hasWorkSession(dir)).toBe(false), { timeout: 10000 });
  }
  vi.unstubAllEnvs();
  for (const path of [dir, home]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
});

it('keeps old patches and drafts but only accepts the current session version after restart', async () => {
  const original = git(dir, 'rev-parse', 'HEAD');
  const first = await phase('Add a theme');
  work.command(dir, { type: 'draft', id, projectKey, text: 'Keep the timer at phone width' });
  await reopen();
  expect(session().draft).toBe('Keep the timer at phone width');
  const second = await phase(session().draft);
  expect(second).toMatchObject({ from: first.head, continuity: 'verified' });
  expect(codex.calls[1].opts.cwd).toBe(codex.calls[0].opts.cwd);
  await reopen();
  expect(session().candidateId).toBe(second.id);
  expect((await filePatch(reviewRecord(first.id), 'README.md')).text).toContain('+theme\n');
  await expect(projects.decide(dir, first.id, first.head!, 'accept')).rejects.toThrow(/最新|更新|过期/);
  expect(read(dir)).toBe('# test\n');
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(original);
  expect(reviewRecord(first.id).d.outcome).toBe('pending');
  await projects.decide(dir, first.id, first.head!, 'discard');
  expect(existsSync(codex.calls[0].opts.cwd)).toBe(true);
  writeFileSync(join(dir, 'README.md'), 'manual\n');
  await expect(projects.decide(dir, second.id, second.head!, 'accept')).rejects.toThrow(/改动/);
  expect(read(dir)).toBe('manual\n');
  expect(read(reviewRecord(second.id).target)).toBe('theme and mobile\n');
  writeFileSync(join(dir, 'README.md'), '# test\n');
  const accepted = await projects.decide(dir, second.id, second.head!, 'accept');
  expect(accepted.cleanupWarning).toBeUndefined();
  expect(existsSync(codex.calls[0].opts.cwd)).toBe(false);
  await reopen();
  expect(session().rounds.at(-1)).toMatchObject({ phase: 'published', id: second.id });
  expect(read(dir)).toBe('theme and mobile\n');
  writeFileSync(join(dir, 'README.md'), 'my edit after adoption\n');
  await expect(projects.decide(dir, second.id, second.head!, 'undo')).rejects.toThrow(/改动/);
  expect(read(dir)).toBe('my edit after adoption\n');
  writeFileSync(join(dir, 'README.md'), 'theme and mobile\n');
  await projects.decide(dir, second.id, second.head!, 'undo');
  expect(read(dir)).toBe('# test\n');
  expect(git(dir, 'rev-parse', 'HEAD^')).toBe(second.head);
  expect(codex.calls).toHaveLength(2);
}, 90000);

it('can accept the last durable candidate recovered after a crash without repeating the call', async () => {
  const first = await phase('Add a theme');
  const file = join(workspacePaths(dir).workSessions, id + '.json');
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  const round = stored.session.rounds[0];
  delete round.ended;
  delete round.head;
  delete stored.session.candidateId;
  delete stored.candidateKey;
  round.phase = 'checking';
  writeFileSync(file, JSON.stringify(stored));
  await reopen();
  expect(session().candidateId).toBe(first.id);
  await projects.decide(dir, first.id, first.head!, 'accept');
  expect(read(dir)).toBe('theme\n');
  expect(codex.calls).toHaveLength(1);
}, 60000);

it.each(['passed', 'unverified'] as const)('does not accept %s over a failed check', async status => {
  const first = await phase('Add a theme');
  const record = reviewRecord(first.id);
  record.d.verification.status = status;
  record.d.verification.checks = [{ name: 'layout', state: 'failed' }];
  writeFileSync(record.file, JSON.stringify(record.run));
  await expect(projects.decide(dir, first.id, first.head!, 'accept')).rejects.toThrow(/验收|检查/);
  expect(read(dir)).toBe('# test\n');
  expect(read(record.target)).toBe('theme\n');
  expect(reviewRecord(first.id).d.outcome).toBe('pending');
  await projects.decide(dir, first.id, first.head!, 'discard');
}, 60000);

it('retains the active worktree when discarding an earlier failed report for the same commit', async () => {
  const flag = join(home, 'ready');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  writeFileSync(join(dir, 'check.cjs'), "process.exit(require('node:fs').existsSync(" + JSON.stringify(flag) + ") ? 0 : 1)");
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'offline readiness check');
  const failed = await phase('Add a theme');
  expect(failed.verification).toBe('failed');
  writeFileSync(flag, 'ready');
  await work.request(dir, { type: 'revalidate', projectKey, id, candidateId: failed.id, head: failed.head! });
  const verified = session().rounds.at(-1)!;
  expect(verified).toMatchObject({ revalidatedFrom: failed.id, head: failed.head, verification: 'passed', calls: 0 });
  const checkout = codex.calls[0].opts.cwd;
  await reopen();
  await projects.decide(dir, failed.id, failed.head!, 'discard');
  expect(existsSync(reviewRecord(failed.id).target)).toBe(false);
  expect(existsSync(checkout)).toBe(true);
  expect(codex.calls).toHaveLength(1);
  const next = await phase('Also support a narrow screen');
  expect(next).toMatchObject({ from: verified.head, continuity: 'verified' });
  expect(codex.calls[1].opts.cwd).toEqual(checkout);
  expect(read(dir)).toBe('# test\n');
}, 90000);

it('preserves an unreviewed local edit in the separate native checkout during cleanup', async () => {
  const first = await phase('Add a theme');
  const checkout = codex.calls[0].opts.cwd;
  git(checkout, 'update-index', '--assume-unchanged', 'README.md');
  writeFileSync(join(checkout, 'README.md'), 'private notes\n');
  expect(git(checkout, 'status', '--porcelain')).toBe('');
  const result = await projects.decide(dir, first.id, first.head!, 'accept');
  expect(read(dir)).toBe('theme\n');
  expect(result.cleanupWarning).toContain('索引标记');
  expect(read(checkout)).toBe('private notes\n');
}, 60000);
