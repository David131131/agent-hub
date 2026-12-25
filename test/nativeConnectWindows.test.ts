// Run the Windows npm layout and production executable resolver against a
// disposable file tree on every host. No real executable or installer runs.
import { beforeEach, afterEach, vi, expect, it } from 'vitest';
import { join, win32 } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runNativeSetup, type NativeSetupOptions } from '../desktop/electron/nativeConnect/index.js';
import type { Runtime } from '../desktop/electron/nodeRuntime.js';
import { runCommand } from '../src/core/exec.js';
import { windowsCommand } from '../src/core/commands.js';

vi.mock('../src/core/commands.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/commands.js')>()),
  windows: true,
}));
vi.mock('../src/core/exec.js', () => ({ runCommand: vi.fn() }));

let root: string, runtime: Runtime;
const fake = vi.mocked(runCommand);
const completed = { exitCode: 0, stdout: '', stderr: '', durationMs: 10, timedOut: false, aborted: false };
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hub-win-connect-')));
  runtime = {
    info: { source: 'managed', node: '24.24.0', npm: '11.0.0' },
    path: root,
    bin: root,
    tools: join(root, 'Hub & 工具'),
  };
  fake.mockReset().mockResolvedValue(completed);
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
function setup(id: NativeSetupOptions['id'], action: NativeSetupOptions['action'] = 'login') {
  const get = async () => runtime;
  return runNativeSetup({
    id,
    bin: id === 'gemini' ? 'agy' : id,
    action,
    signal: new AbortController().signal,
    progress: vi.fn(),
    runtime: { ensure: get, forDsh: get, current: runtime, dsh: runtime },
  });
}
const folder = 'C:\\Users\\小明\\Hub & 工具';
function resolve(argv: string[], name: string, ...files: string[]) {
  const entries = new Set(files.map((file) => win32.join(folder, file)));
  return windowsCommand(name, argv, '.;' + folder, (file) => entries.has(file));
}
it.each([
  ['claude', 'claude.exe', undefined],
  ['gemini', 'agy.exe', undefined],
  ['codex', 'codex.cmd', 'node_modules/@openai/codex/bin/codex.js'],
  ['kimi', 'kimi.cmd', 'node_modules/@moonshot-ai/kimi-code/dist/main.mjs'],
] as const)(
  'resolves %s through a native executable or a known JS entry, never a batch interpreter',
  async (id, file, entry) => {
    expect((await setup(id)).ok).toBe(true);
    const [name, args] = fake.mock.calls[0];
    const login = id === 'claude' ? ['auth', 'login'] : ['login'];
    expect(resolve(args, name, file, ...(entry ? ['node.exe', entry] : []))).toEqual({
      cmd: win32.join(folder, entry ? 'node.exe' : file),
      args: entry ? [win32.join(folder, entry), ...login] : login,
    });
    expect(() => resolve(args, name, name + '.cmd')).toThrow();
  },
);
it('keeps an install prefix containing spaces, Unicode and shell metacharacters in one npm argument', async () => {
  expect((await setup('dsh', 'install')).ok).toBe(true);
  const [name, args, opts] = fake.mock.calls[0];
  const entry = 'node_modules/npm/bin/npm-cli.js';
  const command = resolve(args, name, 'npm.cmd', 'node.exe', entry);
  expect(command.cmd).toBe(win32.join(folder, 'node.exe'));
  expect(command.args.slice(0, 5)).toEqual([
    win32.join(folder, entry),
    'install',
    '--global',
    '--prefix',
    runtime.tools,
  ]);
  expect(opts?.env?.APPDATA).toBe(opts?.cwd);
  expect(opts?.env?.LOCALAPPDATA).toBe(opts?.cwd);
  expect(opts?.env?.USERPROFILE).toBe(opts?.cwd);
});
it('stages a Windows Claude executable without a .cmd launcher or postinstall script', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' }, arch: { value: 'x64' } }));
  fake.mockImplementationOnce(async (_, args) => {
    const root = join(args[3], 'node_modules', '@anthropic-ai', 'claude-code');
    const name = '@anthropic-ai/claude-code-win32-x64';
    const platform = join(root, 'node_modules', name);
    mkdirSync(platform, { recursive: true });
    const version = '2.1.358';
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: '@anthropic-ai/claude-code', version, optionalDependencies: { [name]: version } }),
    );
    writeFileSync(join(platform, 'package.json'), JSON.stringify({ name, version }));
    const bytes = Buffer.alloc(1024 * 1024);
    bytes.write('MZ');
    writeFileSync(join(platform, 'claude.exe'), bytes);
    return completed;
  });
  const result = await setup('claude', 'install');
  expect(result.ok).toBe(true);
  expect(existsSync(join(runtime.tools, 'claude.exe'))).toBe(true);
  expect(existsSync(join(runtime.tools, 'claude.cmd'))).toBe(false);
  expect(fake).toHaveBeenCalledOnce();
});
