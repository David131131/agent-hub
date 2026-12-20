import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { git, tempDir } from './helpers.js';
import { createToolSession, type ToolSessionOptions } from '../src/core/hubTools/index.js';

let top: string, cwd: string, controller: AbortController;
const approve = vi.fn(async (_request: Parameters<NonNullable<ToolSessionOptions['approve']>>[0]) => true);
function start(mode: ToolSessionOptions['mode'] = 'auto', callback: ToolSessionOptions['approve'] = approve) {
  const session = createToolSession({ cwd, signal: controller.signal, mode, approve: callback });
  return (name: string, args: unknown = {}) => session.execute({ name, arguments: args });
}
function file(path: string, body: string) {
  writeFileSync(join(cwd, path), body);
}
function pkg(test: string) {
  file('package.json', JSON.stringify({ scripts: { test, pretest: 'exit 99', posttest: 'exit 98' } }));
}
function repo() {
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'core.autocrlf', 'false');
  file('hello.txt', 'initial\n');
  file('.env', 'PRIVATE_FIXTURE_VALUE=token\n');
  git(cwd, 'add', '--', 'hello.txt', '.env');
  git(cwd, 'commit', '-m', 'init');
}
beforeEach(() => {
  top = realpathSync(tempDir('hub-tools-process-'));
  cwd = join(top, 'local project & 检查');
  mkdirSync(cwd);
  controller = new AbortController();
  approve.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  controller.abort();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(top, { recursive: true, force: true, maxRetries: 3 });
});

it.each(['ask', 'auto', 'full'] as const)('requires a fresh decision for every process in %s', async (mode) => {
  repo();
  pkg('node --test');
  const call = start(mode);
  approve.mockResolvedValue(false);
  for (const name of ['git_status', 'git_diff', 'run_check', 'run_check']) {
    const result = await call(name, name === 'run_check' ? { task: 'test' } : {});
    expect(result).toMatchObject({ ok: false, denied: true });
  }
  expect(approve).toHaveBeenCalledTimes(4);
  expect(approve.mock.calls[2][0]).toMatchObject({ cwd, detail: expect.stringContaining('node --test') });
});
it.each(['ask', 'auto', 'full'] as const)(
  'fails closed without an approver or on a thrown decision in %s',
  async (mode) => {
    const session = createToolSession({ cwd, mode, signal: controller.signal });
    for (const name of ['run_check', 'git_diff', 'git_status']) {
      expect(await session.execute({ name, arguments: name === 'run_check' ? { task: 'test' } : {} })).toMatchObject({
        ok: false,
        denied: true,
      });
    }
    if (mode === 'ask') expect((await session.execute({ name: 'list_files', arguments: {} })).denied).toBe(true);
    approve.mockRejectedValueOnce(Error('not to be printed'));
    expect(await start(mode)('run_check', { task: 'test' })).toMatchObject({ ok: false, denied: true });
  },
);

it.each([false, true])(
  'reports safe Git status and separate staged and working diffs (worktree=%s)',
  async (linked) => {
    repo();
    if (linked) {
      const target = join(top, 'checkout');
      git(cwd, 'worktree', 'add', '--detach', target, 'HEAD');
      cwd = target;
    }
    file('hello.txt', 'staged\n');
    git(cwd, 'add', '--', 'hello.txt');
    file('hello.txt', 'working\napi_key=fixture-secret\n');
    file('.env', 'PRIVATE_FIXTURE_VALUE=updated\n');
    file('local note.txt', 'fresh\n');
    file('credentials.json', '{}\n');
    file('private.pem', 'pem\n');
    file('外部.txt', '初始\n');
    file('hardlink', 'local\n');
    linkSync(join(cwd, 'hardlink'), join(top, 'hard'));
    if (process.platform !== 'win32') symlinkSync(join(top, 'hard'), join(cwd, 'link.txt'));
    const call = start();
    const status = await call('git_status');
    expect(status.ok, status.output).toBe(true);
    expect(status.output).toContain('MM hello.txt');
    expect(status.output).toContain('?? local note.txt');
    expect(status.output).toContain('外部.txt');
    expect(status.output).not.toMatch(/\.env|pem|credentials|hardlink|link\.txt/);
    const working = await call('git_diff');
    expect(working.ok, working.output).toBe(true);
    expect(working.output).toContain('+working');
    expect(working.output).not.toMatch(/PRIVATE_FIXTURE_VALUE|fixture-secret|\.env/);
    const staged = await call('git_diff', { path: 'hello.txt', staged: true });
    expect(staged.output).toContain('+staged');
    expect(staged.output).not.toContain('+working');
    expect((await call('git_diff', { path: '.env' })).ok).toBe(false);
    expect((await call('git_diff', { path: ':(glob)**' })).ok).toBe(false);
    expect((await call('git_diff', { path: 'hardlink' })).ok).toBe(false);
    expect(approve).toHaveBeenCalledTimes(6);
  },
);
it('does not discover a parent repository or follow a forged .git link', async () => {
  repo();
  const parent = cwd;
  cwd = join(cwd, 'child');
  mkdirSync(cwd);
  const call = start();
  expect((await call('git_status')).ok).toBe(false);
  file('.git', 'gitdir: ' + join(parent, '.git') + '\n');
  expect((await call('git_diff')).ok).toBe(false);
});
it('does not execute repository filters or allow extra Git flags', async () => {
  repo();
  git(cwd, 'config', 'filter.local.clean', 'false');
  file('.gitattributes', '*.txt filter=local\n');
  expect((await start()('git_status')).output).toContain('过滤器');
  expect((await start()('git_diff', { args: ['--ext-diff'] })).ok).toBe(false);
});
it('can disclose a removed safe path while withholding removed credentials', async () => {
  repo();
  git(cwd, 'rm', '--', 'hello.txt', '.env');
  const diff = await start()('git_diff', { staged: true });
  expect(diff.output).toContain('-initial');
  expect(diff.output).not.toContain('PRIVATE_FIXTURE_VALUE');
});
it('rejects shell-shaped tasks, custom scripts, hidden flags and linked dependency launchers', async () => {
  const call = start('full');
  for (const task of ['start', 'node --test', 'test && echo ok', 'pretest', 'npm test', 'push', 'constructor']) {
    expect((await call('run_check', { task })).ok).toBe(false);
  }
  for (const cmd of ['vitest run; echo no', 'node --test --watch', 'npm install', 'sh run.sh']) {
    pkg(cmd);
    expect((await call('run_check', { task: 'test' })).ok).toBe(false);
  }
  pkg('vitest run');
  mkdirSync(join(top, 'modules', 'vitest'), { recursive: true });
  writeFileSync(join(top, 'modules', 'vitest', 'vitest.mjs'), 'console.log("unexpected")');
  symlinkSync(join(top, 'modules'), join(cwd, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  expect((await call('run_check', { task: 'test' })).ok).toBe(false);
  expect((await call('run_check', { task: 'test', env: { NODE_OPTIONS: '--help' } })).ok).toBe(false);
  expect(approve).not.toHaveBeenCalled();
});
it('runs a real node:test with private environment, no lifecycle hooks and redacted output', async () => {
  pkg('node --test');
  file(
    'hello.test.cjs',
    [
      "const test=require('node:test');",
      "test('local proof',()=>{",
      "require('node:fs').writeFileSync('observed.json',JSON.stringify({home:process.env.HOME,env:process.env}));",
      "console.log('safe-diagnostic');console.log('Authorization: Bearer fixture-secret');",
      '});',
    ].join('\n'),
  );
  vi.stubEnv('AGENT_HUB_TEST_API_KEY', 'must-not-inherit');
  vi.stubEnv('CUSTOM_PRIVATE', 'must-not-inherit');
  vi.stubEnv('NODE_OPTIONS', '--require=/not-present');
  const call = start('full');
  const result = await call('run_check', { task: 'test' });
  expect(result.ok, result.output).toBe(true);
  expect(result.output).toContain('safe-diagnostic');
  expect(result.output).not.toContain('fixture-secret');
  const marker = JSON.parse(readFileSync(join(cwd, 'observed.json'), 'utf8'));
  expect(JSON.stringify(marker)).not.toContain('must-not-inherit');
  expect(marker.env.NODE_OPTIONS).toBeUndefined();
  expect(marker.home).not.toBe(process.env.HOME);
  expect(existsSync(marker.home)).toBe(false);
  approve.mockResolvedValueOnce(false);
  expect((await call('run_check', { task: 'test' })).denied).toBe(true);
  expect(approve).toHaveBeenCalledTimes(2);
}, 15000);
it('reports a failing check with useful bounded output', async () => {
  pkg('node --test');
  file('failure.test.cjs', "console.log('local diagnostic');console.log('X'.repeat(32000));process.exitCode=1;");
  const result = await start()('run_check', { task: 'test' });
  expect(result.ok).toBe(false);
  expect(result.output).toContain('local diagnostic');
  expect(result.output.length).toBeLessThanOrEqual(8000);
  expect(result.output).toContain('已截断');
});
it.each(['build', 'typecheck'] as const)(
  'runs a fixed local %s CLI fixture without forwarding user arguments',
  async (task) => {
    mkdirSync(join(cwd, 'node_modules', 'typescript', 'bin'), { recursive: true });
    file('node_modules/typescript/bin/tsc', "console.log('args='+JSON.stringify(process.argv.slice(2)));");
    file(
      'package.json',
      JSON.stringify({ scripts: { build: 'tsc -p tsconfig.build.json', typecheck: 'tsc --noEmit' } }),
    );
    file('tsconfig.build.json', '{}');
    const output = await start()('run_check', { task });
    expect(output.ok, output.output).toBe(true);
    expect(output.output).toContain(task === 'build' ? 'args=["-p","tsconfig.build.json"]' : 'args=["--noEmit"]');
  },
);
it('rechecks manifest changes after consent before running any code', async () => {
  pkg('node --test');
  file('marker.test.cjs', "require('node:fs').writeFileSync('launched','yes')");
  approve.mockImplementationOnce(async () => {
    file('package.json', '{"scripts":{"test":"node --test"},"other":true}');
    return true;
  });
  expect((await start()('run_check', { task: 'test' })).ok).toBe(false);
  expect(existsSync(join(cwd, 'launched'))).toBe(false);
});
it('cancels the process group and does not return a late result', async () => {
  pkg('node --test');
  file('slow.test.cjs', "require('node:fs').writeFileSync('started','yes');setInterval(()=>{},1000)");
  const job = start()('run_check', { task: 'test' });
  await vi.waitFor(() => expect(existsSync(join(cwd, 'started'))).toBe(true), { timeout: 5000 });
  controller.abort();
  expect(await job).toMatchObject({ ok: false, output: expect.stringContaining('取消') });
}, 15000);
it('enforces the check deadline and keeps timeout separate from denial', async () => {
  pkg('node --test');
  file('slow.test.cjs', 'setInterval(()=>{},1000)');
  const native = global.setTimeout;
  vi.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void, ms: number, ...args: unknown[]) =>
    native(fn, ms === 90_000 ? 100 : ms, ...args)) as typeof setTimeout);
  const result = await start()('run_check', { task: 'test' });
  expect(result.ok).toBe(false);
  expect(result.output).toContain('超时');
  expect(result.denied).toBeUndefined();
}, 15000);

it('does not report a successful test run when discovery found zero tests', async () => {
  pkg('node --test');
  const result = await start()('run_check', { task: 'test' });
  expect(result.ok).toBe(false);
  expect(result.output).toContain('未发现测试');
});
