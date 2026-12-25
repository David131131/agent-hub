import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, symlinkSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runNativeSetup, type NativeSetupOptions } from '../desktop/electron/nativeConnect/index.js';
import type { Runtime } from '../desktop/electron/nodeRuntime.js';
import { KIMI_PACKAGE, DSH_PACKAGE } from '../src/core/registry.js';
import { fakeBin, tempDir } from './helpers.js';

let root: string, bin: string, state: Runtime;
const progress = vi.fn();
beforeEach(() => {
  root = realpathSync(tempDir('hub-connect-test-'));
  bin = join(root, 'official test cli');
  mkdirSync(bin);
  if (process.platform !== 'win32') symlinkSync(process.execPath, join(bin, 'node'));
  state = {
    info: { source: 'system', node: '24.24.0', npm: '11.0.0' },
    path: bin,
    tools: join(root, "Agent Hub's tools"),
  };
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('AGENT_HUB_API_KEY', 'sensitive');
  vi.stubEnv('OPENAI_API_KEY', 'sensitive');
  vi.stubEnv('BROWSER', 'sensitive');
  vi.stubEnv('npm_config_registry', 'sensitive');
  vi.stubEnv('NODE_OPTIONS', '--no-warnings');
  progress.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
function setup(id: NativeSetupOptions['id'], action: NativeSetupOptions['action'] = 'login'): NativeSetupOptions {
  return {
    id,
    action,
    bin: id === 'gemini' ? 'agy' : id,
    signal: new AbortController().signal,
    progress,
    runtime: {
      get current() {
        return state;
      },
      get dsh() {
        return state;
      },
      ensure: vi.fn(async () => state),
      forDsh: vi.fn(async () => state),
    },
  };
}
function fixture(name: string, body = '') {
  fakeBin(
    bin,
    name,
    `const fs=require('node:fs'),args=process.argv.slice(2);
 fs.writeFileSync(${JSON.stringify(join(root, 'trace'))},JSON.stringify({args,cwd:process.cwd(),env:process.env,pid:process.pid}));
 console.error('https://example.invalid/auth?token=private-do-not-forward');
 ` + body,
  );
}
const trace = () => JSON.parse(readFileSync(join(root, 'trace'), 'utf8'));
const output = (result: unknown) => JSON.stringify([result, progress.mock.calls]);

it('rejects path overrides, unknown commands and unsupported flows before any runtime access', async () => {
  for (const opts of [
    { ...setup('codex'), bin: './codex' },
    { ...setup('gemini'), bin: 'gemini' },
    { ...setup('claude', 'install'), bin: 'claude; echo' },
    setup('dsh'),
    setup('gemini', 'install'),
    { ...setup('codex'), action: 'logout' as never },
    { ...setup('codex'), id: 'constructor' as never },
  ]) {
    expect((await runNativeSetup(opts)).ok).toBe(false);
    expect(opts.runtime.ensure).not.toHaveBeenCalled();
    expect(opts.runtime.forDsh).not.toHaveBeenCalled();
  }
  expect(progress).not.toHaveBeenCalled();
});

it.skipIf(process.platform === 'win32').each(['claude', 'codex', 'gemini', 'kimi'] as const)(
  'runs only native %s login in a disposable directory',
  async (id) => {
    const opts = setup(id);
    fixture(opts.bin);
    const result = await runNativeSetup(opts);
    expect(result.ok).toBe(true);
    const { args, env, cwd } = trace();
    expect(args).toEqual(id === 'claude' ? ['auth', 'login'] : ['login']);
    expect(env.HOME).toBe(root);
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain('sensitive');
    expect(cwd).not.toBe(process.cwd());
    expect(existsSync(cwd)).toBe(false);
    expect(output(result)).not.toMatch(/https:|private-do-not-forward/);
    expect(progress.mock.calls[0][0]).toContain('默认浏览器');
    expect(output(result)).not.toMatch(/终端|\blogin\b|\bauth\b|\bnpm\b|命令行|PowerShell/i);
  },
);
it.skipIf(process.platform === 'win32')(
  'emits only the full device code from the Kimi device prompt, once',
  async () => {
    fixture(
      'kimi',
      `console.error('Bearer private-do-not-forward');
 const label='If the browser did not open, paste the URL above and enter code: ';
 console.log(label+'FAKE-CODE');
 console.error(label+'FAKE-CODE?token=private-do-not-forward');
 process.stderr.write(label+'ABCD-');
 setTimeout(()=>{console.error('23E4'); console.error(label+'FAKE-CODE')},20);`,
    );
    const result = await runNativeSetup(setup('kimi'));
    expect(result.ok).toBe(true);
    expect(progress.mock.calls.map((c) => c[1]).filter(Boolean)).toEqual(['ABCD-23E4']);
    expect(JSON.stringify(result)).not.toContain('ABCD-23E4');
    expect(output(result)).not.toMatch(/https:|private-do-not-forward|FAKE-CODE/);
  },
);
it.skipIf(process.platform === 'win32').each([
  ['codex', '@openai/codex'],
  ['kimi', KIMI_PACKAGE],
  ['dsh', DSH_PACKAGE],
] as const)('passes a fixed official %s package to npm without scripts or user config', async (id, pkg) => {
  fixture('npm');
  const opts = setup(id, 'install');
  const result = await runNativeSetup(opts);
  expect(result.ok).toBe(true);
  const { args, env, cwd } = trace();
  expect(args.slice(0, 4)).toEqual(['install', '--global', '--prefix', state.tools]);
  expect(args.at(-1)).toBe(pkg);
  expect(args).toEqual(
    expect.arrayContaining([
      '--registry=https://registry.npmjs.org/',
      '--ignore-scripts',
      '--userconfig=' + cwd + '/user.npmrc',
      '--globalconfig=' + cwd + '/global.npmrc',
    ]),
  );
  expect(env.HOME).toBe(cwd);
  expect(existsSync(cwd)).toBe(false);
  expect(output(result) + JSON.stringify(env)).not.toMatch(/https:|sensitive|private-do-not-forward/);
  if (id !== 'codex') expect(opts.runtime.forDsh).toHaveBeenCalledWith(true);
});

it('cancels an in-flight runtime lookup without resuming it after the user leaves', async () => {
  const stop = new AbortController();
  let resolve!: (r: Runtime) => void;
  const opts = setup('codex');
  opts.runtime.ensure = () =>
    new Promise((done) => {
      resolve = done;
    });
  const pending = runNativeSetup({ ...opts, signal: stop.signal });
  stop.abort();
  const first = await Promise.race([pending, new Promise<undefined>((done) => setImmediate(() => done(undefined)))]);
  resolve(state);
  await pending;
  expect(first).toMatchObject({ ok: false, message: expect.stringContaining('取消') });
  expect(progress).not.toHaveBeenCalled();
});

it('refuses unavailable and too-old runtimes without relaying arbitrary diagnostics', async () => {
  state.info = { source: 'system', npm: '11.0.0', node: '24.14.0' };
  for (const id of ['kimi', 'dsh'] as const) expect((await runNativeSetup(setup(id, 'install'))).ok).toBe(false);
  state.info = { source: 'unavailable', message: 'https://example.invalid/private-do-not-forward' };
  const result = await runNativeSetup(setup('codex', 'install'));
  expect(result.ok).toBe(false);
  expect(output(result)).not.toContain('private-do-not-forward');
  expect(progress).not.toHaveBeenCalled();
});

it.skipIf(process.platform === 'win32')(
  'drops late codes and clears the scratch directory on cancellation',
  async () => {
    const stop = new AbortController();
    fixture(
      'kimi',
      `process.on('SIGINT',()=>{console.error('If the browser did not open, paste the URL above and enter code: LATE-CODE');process.exit(0)});
 setInterval(()=>{},1000)`,
    );
    const pending = runNativeSetup({ ...setup('kimi'), signal: stop.signal });
    try {
      await vi.waitFor(() => expect(existsSync(join(root, 'trace'))).toBe(true), { timeout: 5000 });
    } finally {
      stop.abort();
    }
    const result = await pending;
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('取消') });
    expect(output(result)).not.toMatch(/LATE-CODE|private-do-not-forward/);
    expect(existsSync(trace().cwd)).toBe(false);
  },
  12000,
);

it.skipIf(process.platform === 'win32')(
  'times out a real fixture process and hides all private error output',
  async () => {
    fixture('codex', `console.error('Authorization: Bearer private-do-not-forward');setInterval(()=>{},1000)`);
    const stop = new AbortController();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = runNativeSetup({ ...setup('codex'), signal: stop.signal });
      await vi.waitFor(() => expect(existsSync(join(root, 'trace'))).toBe(true), { timeout: 5000 });
      vi.advanceTimersByTime(300000);
      const result = await pending;
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining('超时') });
      expect(output(result)).not.toMatch(/private-do-not-forward|终端|\blogin\b|命令行/i);
      expect(existsSync(trace().cwd)).toBe(false);
    } finally {
      stop.abort();
      vi.useRealTimers();
    }
  },
  10000,
);

it.skipIf(process.platform === 'win32')(
  'rejects concurrent installs until the cancelled child has actually stopped',
  async () => {
    const stop = new AbortController();
    fixture('npm', 'setInterval(()=>{},1000)');
    const pending = runNativeSetup({ ...setup('codex', 'install'), signal: stop.signal });
    try {
      await vi.waitFor(() => expect(existsSync(join(root, 'trace'))).toBe(true), { timeout: 5000 });
      expect(await runNativeSetup(setup('dsh', 'install'))).toMatchObject({
        ok: false,
        message: expect.stringContaining('另一项'),
      });
    } finally {
      stop.abort();
    }
    expect((await pending).ok).toBe(false);
    fixture('npm');
    expect((await runNativeSetup(setup('codex', 'install'))).ok).toBe(true);
  },
  12000,
);

it.skipIf(process.platform === 'win32')('does not follow links out of the app install directory', async () => {
  fixture('npm');
  mkdirSync(state.tools);
  symlinkSync(root, join(state.tools, 'bin'), 'dir');
  expect((await runNativeSetup(setup('codex', 'install'))).ok).toBe(false);
  expect(existsSync(join(root, 'trace'))).toBe(false);
});

it.skipIf(process.platform === 'win32')(
  'ignores relative search paths and aliases for a project-local CLI',
  async () => {
    const project = join(root, 'project'),
      scripts = join(project, 'node_modules', '.bin'),
      alias = join(root, 'alias');
    mkdirSync(scripts, { recursive: true });
    symlinkSync(scripts, alias, 'dir');
    fakeBin(scripts, 'codex', 'process.exit(2)');
    state.path = ['.', scripts, alias, bin].join(':');
    fixture('codex');
    const result = await runNativeSetup(setup('codex'));
    expect(result.ok).toBe(true);
    expect(trace().env.PATH).toBe(bin);
  },
);

it.skipIf(process.platform === 'win32')('never relays CLI errors or opens a URL from a failing process', async () => {
  fixture(
    'agy',
    `console.log('https://accounts.google.com.evil.invalid/'); console.error('password=private-do-not-forward');process.exitCode=1`,
  );
  const result = await runNativeSetup(setup('gemini'));
  expect(result.ok).toBe(false);
  expect(result.message).toContain('默认浏览器');
  expect(output(result)).not.toMatch(/终端|\blogin\b|\bagy\b|命令行/i);
  expect(output(result)).not.toMatch(/https:|private-do-not-forward/);
});

const anthropic = `
 const path=require('node:path');
 const prefix=args[args.indexOf('--prefix')+1];
 const cli=path.join(prefix,'lib/node_modules/@anthropic-ai/claude-code');
 const name='@anthropic-ai/claude-code-'+process.platform+'-'+process.arch;
 const platform=path.join(cli,'node_modules',name);
 const version='2.1.358';
 fs.mkdirSync(platform,{recursive:true});
 fs.writeFileSync(path.join(cli,'package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version,optionalDependencies:{[name]:version}}));
 fs.writeFileSync(path.join(platform,'package.json'),JSON.stringify({name,version}));
 const exe=path.join(platform,'claude');
 const bytes=Buffer.alloc(1024*1024);
 bytes.writeUInt32BE(process.platform==='darwin'?0xcffaedfe:0x7f454c46);
 fs.writeFileSync(exe,bytes,{mode:0o755});
`;
it.skipIf(process.platform === 'win32')(
  'publishes a matched Claude native binary without running its install hook or replacing an existing file',
  async () => {
    fixture('npm', anthropic);
    const result = await runNativeSetup(setup('claude', 'install'));
    expect(result.ok).toBe(true);
    const { args } = trace();
    expect(args).toContain('--ignore-scripts');
    expect(args.at(-1)).toBe('@anthropic-ai/claude-code@latest');
    expect(existsSync(args[args.indexOf('--prefix') + 1])).toBe(false);
    const target = join(state.tools, 'bin', 'claude');
    expect(readFileSync(target)).toHaveLength(1024 * 1024);
    expect((await runNativeSetup(setup('claude', 'install'))).ok).toBe(false);
    expect(readFileSync(target)).toHaveLength(1024 * 1024);
  },
);

it
  .skipIf(process.platform === 'win32')
  .each([
    "fs.writeFileSync(path.join(platform,'package.json'),JSON.stringify({name,version:'mismatch'}));",
    'fs.writeFileSync(exe,Buffer.alloc(1024*1024));',
    "const elsewhere=path.join(process.env.HOME,'alias');fs.renameSync(platform,elsewhere);fs.symlinkSync(elsewhere,platform);",
  ])('rejects a substituted Claude platform package (%#)', async (corrupt) => {
  fixture('npm', anthropic + corrupt);
  const result = await runNativeSetup(setup('claude', 'install'));
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining('官方') });
  expect(existsSync(join(state.tools, 'bin', 'claude'))).toBe(false);
  expect(existsSync(trace().args[3])).toBe(false);
});

it.skipIf(process.platform === 'win32')(
  'never shows a command or terminal hint when the official program is missing',
  async () => {
    const result = await runNativeSetup(setup('codex'));
    expect(result.ok).toBe(false);
    expect(output(result)).not.toMatch(/终端|\blogin\b|\bauth\b|命令行|PowerShell|ENOENT/);
  },
);
it('never dispatches if setup is cancelled by the progress observer or earlier', async () => {
  const stop = new AbortController();
  const opts = { ...setup('codex'), signal: stop.signal, progress: () => stop.abort() };
  const first = await runNativeSetup(opts);
  const second = await runNativeSetup(opts);
  expect(first).toMatchObject({ ok: false, message: expect.stringContaining('取消') });
  expect(second).toEqual(first);
  expect(opts.runtime.ensure).toHaveBeenCalledOnce();
});
