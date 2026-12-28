import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeSync, existsSync, realpathSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { projectRepository, type RepositoryHost } from '../desktop/electron/development/repository.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { tempDir } from './helpers.js';
import type { RepositoryCommand, RevisionAction } from '../desktop/src/shared/development.js';

let dir: string, host: RepositoryHost;
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, '.no-global') },
  }).trimEnd();
const write = (name: string, data: string) => writeFileSync(join(dir, name), data);
const scope = () => ({ dir, projectKey: projectKey(dir) });
const call = (cmd: RepositoryCommand) => projectRepository(host, scope(), cmd);
async function status() {
  const result = await call({ type: 'status' });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok || !('status' in result)) throw Error('status');
  return result.status;
}
async function act(cmd: RevisionAction) {
  const { revision } = await status();
  const result = await call({ ...cmd, revision });
  expect(result).toMatchObject({ ok: true });
}
beforeEach(() => {
  dir = realpathSync(tempDir('hub-git-panel-'));
  git('init', '-b', 'main');
  git('config', 'user.name', 'Local tester');
  git('config', 'user.email', 'local@example.invalid');
  write('hello.txt', 'one\n');
  write('other.txt', 'unchanged\n');
  git('add', '.');
  git('commit', '-m', 'base');
  host = {
    root: (path) => path,
    blocked: () => false,
    lock: async (_dir, run) => run(),
    confirm: vi.fn(async () => true),
  };
});
afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

it('shows only ordinary changes, diffs selected files and preserves the rest of the index', async () => {
  write('hello.txt', 'two\n');
  write('other.txt', 'already staged\n');
  git('add', 'other.txt');
  write('a [0].txt', 'selected\n');
  write('.env', 'SECRET=1');
  const info = await status();
  expect(info).toMatchObject({
    branch: 'main',
    head: git('rev-parse', 'HEAD'),
    clean: false,
    hidden: 1,
    writable: true,
  });
  expect(info.changes.map((c) => c.path)).toEqual(['hello.txt', 'other.txt', 'a [0].txt']);
  expect(await call({ type: 'diff', path: 'hello.txt', revision: info.revision })).toMatchObject({
    ok: true,
    diff: expect.stringContaining('+two'),
  });
  expect(await call({ type: 'diff', path: 'a [0].txt', revision: info.revision })).toMatchObject({
    ok: true,
    diff: expect.stringContaining('+selected'),
  });
  expect(await call({ type: 'commit', paths: ['.env'], message: 'no', revision: info.revision })).toEqual({
    ok: false,
    reason: 'invalid',
  });
  await act({ type: 'commit', paths: ['a [0].txt', 'hello.txt'], message: 'only two' });
  expect(git('show', '--pretty=', '--name-only', 'HEAD')).toBe('a [0].txt\nhello.txt');
  expect(git('diff', '--cached', '--name-only')).toBe('other.txt');
  expect(git('show', 'HEAD:other.txt')).toBe('unchanged');
  expect(host.confirm).toHaveBeenCalledTimes(1);
});
it('creates and switches branches, merges only by fast forward and preserves history on revert', async () => {
  await act({ type: 'create', branch: 'feature/nested' });
  write('hello.txt', 'next\n');
  await act({ type: 'commit', paths: ['hello.txt'], message: 'development' });
  const head = git('rev-parse', 'HEAD');
  await act({ type: 'switch', branch: 'main' });
  await act({ type: 'merge', branch: 'feature/nested' });
  expect(git('rev-parse', 'HEAD')).toBe(head);
  await act({ type: 'revert' });
  expect(git('rev-parse', 'HEAD^')).toBe(head);
  expect(git('show', 'HEAD:hello.txt')).toBe('one');
  expect(git('status', '--porcelain')).toBe('');
  const { revision } = await status();
  expect(await call({ type: 'merge', branch: 'feature/nested', revision })).toEqual({ ok: false, reason: 'diverged' });
});
it('does not write across denial, stale approval, dirty checkout or an active project', async () => {
  const head = git('rev-parse', 'HEAD');
  git('branch', 'other');
  write('hello.txt', 'two\n');
  const { revision } = await status();
  expect(await call({ type: 'switch', branch: 'other', revision })).toEqual({ ok: false, reason: 'dirty' });
  const commit = { type: 'commit' as const, paths: ['hello.txt'], message: 'example', revision };
  host.confirm = async () => false;
  expect(await call(commit)).toEqual({ ok: false, reason: 'cancelled' });
  host.confirm = async () => {
    write('hello.txt', 'red\n');
    return true;
  };
  expect(await call(commit)).toEqual({ ok: false, reason: 'stale' });
  expect(git('rev-parse', 'HEAD')).toBe(head);
  expect(git('diff', '--cached', '--name-only')).toBe('');
  host.blocked = () => true;
  expect(await call({ ...commit, revision: (await status()).revision })).toEqual({ ok: false, reason: 'busy' });
});
it('rejects hidden candidates and conflicts, preserves partial staging and stops on configured execution paths', async () => {
  git('branch', 'agent-hub/20261227-093301-0ace/_delivery');
  write('hello.txt', 'staged\n');
  git('add', 'hello.txt');
  write('hello.txt', 'unstaged\n');
  const info = await status();
  expect(info.branches).toEqual(['main']);
  expect(info.changes[0].selectable).toBe(false);
  expect(await call({ type: 'commit', paths: ['hello.txt'], message: 'change', revision: info.revision })).toEqual({
    ok: false,
    reason: 'invalid',
  });
  expect(await call({ type: 'create', branch: 'agent-hub/test', revision: info.revision })).toEqual({
    ok: false,
    reason: 'invalid',
  });
  closeSync(openSync(join(dir, '.git/hooks/pre-commit'), 'wx'));
  expect((await status()).writable).toBe(false);
  git('config', 'filter.demo.clean', 'false');
  expect(await call({ type: 'status' })).toEqual({ ok: false, reason: 'unsupported' });
  expect(git('show', ':hello.txt')).toBe('staged');
});
it('rejects pathspec injection or cross-version writes and does not overwrite ignored files', async () => {
  const cfg = scope(),
    revision = (await status()).revision;
  expect(() => validateIpc('hub:repository', [{ ...cfg, candidate: {} }, { type: 'status' }])).toThrow();
  expect(() =>
    validateIpc('hub:repository', [cfg, { type: 'commit', message: 'ok', paths: ['../file'], revision }]),
  ).toThrow();
  expect(() => validateIpc('hub:repository', [cfg, { type: 'revert', revision, args: ['--hard'] }])).toThrow();
  expect(await call({ type: 'commit', paths: [':(glob)*'], message: 'unsafe', revision })).toMatchObject({ ok: false });
  write('.gitignore', 'local.txt\n');
  git('add', '.gitignore');
  git('commit', '-m', 'ignore');
  git('switch', '-qc', 'other');
  write('local.txt', 'committed\n');
  git('add', '-f', 'local.txt');
  git('commit', '-m', 'in other');
  git('switch', '-q', 'main');
  write('local.txt', 'keep\n');
  expect(await call({ type: 'switch', branch: 'other', revision: (await status()).revision })).toMatchObject({
    ok: false,
  });
  expect(existsSync(join(dir, 'local.txt'))).toBe(true);
  expect(readFileSync(join(dir, 'local.txt'), 'utf8')).toBe('keep\n');
});

it('rechecks the selected content and Git state rather than using a previous diff as evidence', async () => {
  write('hello.txt', 'new content\n');
  const ask = (revision: string) => call({ type: 'diff', path: 'hello.txt', revision });
  const initial = await status();
  expect(await ask(initial.revision)).toMatchObject({ ok: true, diff: expect.stringContaining('new content') });
  write('hello.txt', 'new report!\n');
  expect(await ask(initial.revision)).toEqual({ ok: false, reason: 'stale' });
  const second = await status();
  expect(await ask(second.revision)).toMatchObject({ ok: true, diff: expect.stringContaining('new report!') });
  git('add', 'hello.txt');
  expect(await ask(second.revision)).toMatchObject({ ok: false, reason: 'stale' });
  const staged = await status();
  git('switch', '-qc', 'same-hash');
  expect(await ask(staged.revision)).toMatchObject({ ok: false, reason: 'stale' });
  const branch = await status();
  git('config', 'diff.demo.textconv', 'false');
  expect(await ask(branch.revision)).toEqual({ ok: false, reason: 'unsupported' });
});
it('concurrent readers get independent objects, writes recheck unrelated changes and still require confirmation', async () => {
  write('hello.txt', 'changed\n');
  const [a, b] = await Promise.all([status(), status()]);
  expect(a).toEqual(b);
  a.changes[0].path = 'forged';
  expect(b.changes[0].path).toBe('hello.txt');
  expect(await call({ type: 'diff', path: 'forged', revision: b.revision })).toMatchObject({ ok: false });
  write('other.txt', 'new work\n');
  expect(await call({ type: 'commit', revision: b.revision, message: 'no', paths: ['hello.txt'] })).toEqual({
    ok: false,
    reason: 'stale',
  });
  expect(host.confirm).not.toHaveBeenCalled();
  await act({ type: 'commit', message: 'one', paths: ['hello.txt'] });
  expect(host.confirm).toHaveBeenCalledOnce();
  expect(git('status', '--short')).toContain('other.txt');
});
