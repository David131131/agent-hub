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
    expect(progress.mock.calls[0][0]).toContain([opts.bin, ...args].join(' '));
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
