import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { startReplay } from '../desktop/electron/desktopChecks/replay.js';
import type { RuntimeStatus } from '../desktop/src/shared/runtime.js';
import { git, tempDir } from './helpers.js';
import {
  distribution,
  inspectReplayEnvironment,
  trackedPaths,
} from '../desktop/electron/desktopChecks/distribution.js';
import { inspectDependencies } from '../desktop/electron/desktopChecks/replayDependencies.js';
import { trialCopy } from '../desktop/electron/trialCopy.js';

const roots: string[] = [];
const signal = new AbortController().signal;
const version = '36.9.5';
const main = 'out/main.cjs';
const primary = 'node_modules/@demo/app',
  child = primary + '/node_modules/format';
function directory() {
  const root = realpathSync(tempDir());
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});
function put(root: string, path: string, content: Buffer | string | object) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
}
function electron(root: string) {
  const base = join(root, 'node_modules/electron');
  const mac = process.platform === 'darwin',
    win = process.platform === 'win32';
  const exe = mac ? 'Electron.app/Contents/MacOS/Electron' : win ? 'electron.exe' : 'electron';
  const image = Buffer.from(mac ? 'cffaedfe' : win ? '4d5a0000' : '7f454c46', 'hex');
  const binary = (path: string) => {
    put(base, path, image);
    chmodSync(join(base, path), 0o755);
  };
  put(base, 'package.json', { name: 'electron', version });
  put(base, 'path.txt', exe);
  put(base, 'dist/version', version);
  binary('dist/' + exe);
  put(
    base,
    mac ? 'dist/Electron.app/Contents/Resources/default_app.asar' : 'dist/resources/default_app.asar',
    'mock archive',
  );
  if (mac) {
    const fw = 'dist/Electron.app/Contents/Frameworks/Electron Framework.framework/';
    binary(fw + 'Versions/A/Electron Framework');
    symlinkSync('Versions/A/Electron Framework', join(base, fw, 'Electron Framework'));
  }
}
type Meta = Record<string, unknown>;
function graph() {
  const project = directory();
  const pkg = {
    main,
    name: 'fixture',
    devDependencies: { electron: '^36' },
    dependencies: { '@demo/app': '^1.0.0', format: '2.x' },
  };
  const packages: Record<string, Meta> = {
    '': pkg,
    'node_modules/electron': { version, dev: true, hasInstallScript: true },
  };
  const lock = { lockfileVersion: 3, packages };
  function add(path: string, name: string, version: string, dependencies: Meta = {}) {
    packages[path] = { version, dependencies };
    put(project, path + '/package.json', { name, version, main: './index.js', dependencies });
    put(project, path + '/index.js', 'throw Error("static inspection must not execute this")');
  }
  add(primary, '@demo/app', '1.3.1', { format: '^1.1.0', middle: '~1.2.0' });
  add(child, 'format', '1.1.0');
  add('node_modules/middle', 'middle', '1.2.3', { format: '2.0.0' });
  add('node_modules/format', 'format', '2.0.0');
  put(project, primary + '/README.md', 'not runtime');
  put(project, primary + '/node_modules/extra/index.js', 'not reachable');
  put(project, 'node_modules/dev/index.js', 'not a production dependency');
  const inspect = () => inspectDependencies(project, pkg, Buffer.from(JSON.stringify(lock)), version, signal);
  return { project, pkg, lock, packages, inspect };
}
function fixture(production = true) {
  const { project, pkg, lock } = graph();
  electron(project);
  put(project, 'package.json', production ? pkg : { main, devDependencies: pkg.devDependencies });
  if (production) put(project, 'package-lock.json', lock);
  put(project, main, 'throw Error("never run")');
  put(project, '.gitignore', 'node_modules/\n');
  git(project, 'init', '-q');
  git(project, 'config', 'core.autocrlf', 'false');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'fixture');
  const head = git(project, 'rev-parse', 'HEAD');
  const source = join(directory(), 'candidate');
  git(project, 'worktree', 'add', '-q', '--detach', source, head);
  const inspect = (token?: AbortSignal) => inspectReplayEnvironment(project, source, head, token);
  return { project, source, head, inspect };
}
it('keeps a standalone Electron project without a lock eligible in both worktrees', async () => {
  const { project, source, head } = fixture(false);
  for (const path of [project, source]) {
    const { preflight } = await inspectReplayEnvironment(project, path, head);
    expect(preflight).toMatchObject({ mode: 'automatic', entry: main, electronVersion: version, dependencyCount: 0 });
  }
});
it('approves only reachable physical locations, with scoped, nested and shared versions', async () => {
  const { project, source, head, inspect } = fixture();
  const initial = await inspect();
  expect(initial.preflight).toMatchObject({ mode: 'automatic', dependencyCount: 4 });
  expect(await inspect()).toEqual(initial);
  const installation = await distribution(project, source, head, signal);
  const copy = await trialCopy(source, signal, true, {
    installation,
    tracked: await trackedPaths(source, head, signal),
  });
  try {
    expect(existsSync(join(source, 'node_modules'))).toBe(false);
    for (const path of [primary + '/README.md', primary + '/node_modules/extra', 'node_modules/dev'])
      expect(existsSync(join(copy.target, path))).toBe(false);
    for (const [path, v] of [
      [child, '1.1.0'],
      ['node_modules/format', '2.0.0'],
      ['node_modules/middle', '1.2.3'],
    ])
      expect(JSON.parse(readFileSync(join(copy.target, path, 'package.json'), 'utf8')).version).toBe(v);
    await copy.verify?.();
    put(project, child + '/index.js', 'throw Error("different module with same name and version")');
    expect((await inspect()).fingerprint).not.toBe(initial.fingerprint);
    await expect(copy.verify?.()).rejects.toMatchObject({ code: 'stale' });
  } finally {
    await copy.release();
  }
  expect(existsSync(copy.target)).toBe(false);
});
it('refuses modified copy contents before launching', async () => {
  const { project, source, head } = fixture();
  const installation = await distribution(project, source, head, signal);
  const copy = await trialCopy(source, signal, true, {
    installation,
    tracked: await trackedPaths(source, head, signal),
  });
  try {
    put(copy.target, child + '/index.js', 'changed');
    await expect(copy.verify?.()).rejects.toThrow(/变化/);
  } finally {
    await copy.release();
  }
});
it('distinguishes untracked, modified, and stale Git inputs', async () => {
  const { source, head, project, inspect } = fixture();
  const wrong = await inspectReplayEnvironment(project, source, '0'.repeat(head.length));
  expect(wrong.preflight.mode).toBe('stale');
  for (const file of [main, 'package.json', 'package-lock.json']) {
    const data = readFileSync(join(source, file), 'utf8');
    put(source, file, data + ' ');
    expect((await inspect()).preflight.mode).toBe('stale');
    put(source, file, data);
  }
  git(source, 'rm', '-q', '--cached', main);
  git(source, 'commit', '-qm', 'remove entry');
  const missing = await inspectReplayEnvironment(project, source, git(source, 'rev-parse', 'HEAD'));
  expect(missing.preflight).toMatchObject({ mode: 'manual', message: expect.stringMatching(/入口/) });
});
it('propagates caller cancellation, including mid-inspection', async () => {
  const { inspect } = fixture();
  const ac = new AbortController();
  const pending = inspect(ac.signal);
  const stop = Error('caller cancelled');
  ac.abort(stop);
  await expect(pending).rejects.toBe(stop);
  await expect(inspect(ac.signal)).rejects.toBe(stop);
});
it('gives a bounded safe manual reason for a missing dependency', async () => {
  const { project, inspect } = fixture();
  rmSync(join(project, child), { recursive: true });
  const { preflight } = await inspect();
  expect(preflight.mode).toBe('manual');
  expect(preflight.message).toMatch(/缺少.*format/);
  expect(preflight.message).not.toContain(project);
  expect(preflight.message.length).toBeLessThanOrEqual(600);
  expect(preflight.issues?.every((x) => x.length <= 240)).toBe(true);
});
it.each([
  'addon.node',
  'binding.gyp',
  'build.dll',
  'libsqlite.so',
  'install.sh',
  '.npmrc',
  '.env.local',
  'key.pem',
  'auth.json',
  'items.sqlite-wal',
  'debug.log',
  'private-key.json',
  'x.wasm',
])('rejects unsafe package file %s', async (file) => {
  const { project, inspect } = graph();
  put(project, child + '/' + file, 'not copied');
  await expect(inspect()).rejects.toMatchObject({ code: 'dependency' });
});
it.each([
  'name',
  'version',
  'link',
  'hasInstallScript',
  'optional',
  'peer',
  'dev',
  'inBundle',
  'resolved',
  'dependencies',
])('blocks conflicting or unsupported lock record %s', async (key) => {
  const { packages, inspect } = graph();
  packages[child][key] =
    key === 'dependencies'
      ? { unknown: '*' }
      : key === 'resolved'
        ? 'file:elsewhere'
        : key === 'name'
          ? 'another'
          : key === 'version'
            ? '1.1.1'
            : true;
  await expect(inspect()).rejects.toMatchObject({ code: 'dependency' });
});
it.each([
  { name: 'other' },
  { version: '1.1.1' },
  { main: '../other.js' },
  { main: 'C:\\tmp\\outside.js' },
  { main: 'missing' },
  { scripts: { postinstall: 'must not run' } },
  { peerDependencies: { foo: '*' } },
  { optionalDependencies: { foo: '*' } },
  { dependencies: { newer: '*' } },
])('refuses unverifiable installed metadata %o', async (patch) => {
  const { project, inspect } = graph();
  put(project, child + '/package.json', { name: 'format', version: '1.1.0', ...patch });
  await expect(inspect()).rejects.toMatchObject({ code: 'dependency' });
});
it('rejects links in packages and unexpected nearer dependencies', async () => {
  const { project, inspect } = graph();
  const file = join(project, child, 'linked.js');
  linkSync(join(project, primary, 'index.js'), file);
  await expect(inspect()).rejects.toThrow(/链接/);
  rmSync(file);
  if (process.platform !== 'win32') {
    symlinkSync(directory(), file);
    await expect(inspect()).rejects.toThrow(/链接/);
    rmSync(file);
  }
  put(project, primary + '/node_modules/middle/index.js', 'shadow');
  await expect(inspect()).rejects.toThrow(/位置/);
});
it('refuses mismatched root, transitive range, missing index, unbounded ranges and unsupported locks', async () => {
  const { lock, packages, pkg, inspect } = graph();
  lock.lockfileVersion = 2;
  await expect(inspect()).rejects.toThrow(/v3/);
  lock.lockfileVersion = 3;
  packages[''] = { dependencies: { format: '*' } };
  await expect(inspect()).rejects.toThrow(/声明/);
  packages[''] = pkg;
  for (const range of ['^3', 'file:foo', 'x'.repeat(100000)]) {
    pkg.dependencies.format = range;
    await expect(inspect()).rejects.toThrow(/版本/);
  }
  pkg.dependencies.format = '2.x';
  delete packages[child];
  await expect(inspect()).rejects.toThrow(/位置/);
});
it('rejects disguised binary data, private keys and oversized files', async () => {
  const { project, inspect } = graph();
  for (const bytes of [Buffer.from([255, 0, 50]), '-----BEGIN PRIVATE KEY-----', Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    put(project, child + '/payload.js', bytes);
    await expect(inspect()).rejects.toMatchObject({ code: 'dependency' });
  }
});

it('does not silently accept a changed non-entry file from an otherwise approved Git tree', async () => {
  const { project, source } = fixture();
  put(source, 'screen.html', '<p>before</p>');
  git(source, 'add', 'screen.html');
  git(source, 'commit', '-qm', 'screen');
  const head = git(source, 'rev-parse', 'HEAD');
  const installation = await distribution(project, source, head, signal);
  put(source, 'screen.html', '<p>after</p>');
  const result = trialCopy(source, signal, true, { installation, tracked: await trackedPaths(source, head, signal) });
  const copy = await result.catch(() => undefined);
  await copy?.release();
  await expect(result).rejects.toMatchObject({ code: 'stale' });
});
it.each(['../outside.js', './gone.js', { './feature': '../../other.js' }, { '.': { require: './missing.cjs' } }])(
  'rejects unverified package exports %o',
  async (exports) => {
    const { project, inspect } = graph();
    put(project, child + '/package.json', { name: 'format', version: '1.1.0', exports });
    await expect(inspect()).rejects.toMatchObject({ code: 'dependency' });
  },
);
it('checks the locked Electron declaration and rejects an unexpected package directory link', async () => {
  const { project, packages, pkg, inspect } = graph();
  packages[''] = { ...pkg, devDependencies: { electron: '^35' } };
  await expect(inspect()).rejects.toThrow(/Electron/);
  packages[''] = pkg;
  const dir = join(project, child);
  rmSync(dir, { recursive: true });
  symlinkSync(directory(), dir, process.platform === 'win32' ? 'junction' : 'dir');
  await expect(inspect()).rejects.toThrow(/链接/);
});
it('refuses too many nested directories', async () => {
  const { project, inspect } = graph();
  put(project, child + '/' + 'a/'.repeat(34) + 'index.js', 'demo');
  await expect(inspect()).rejects.toThrow(/32/);
});
it('rejects a dependency changed after inspection with no change to version, length or checksum in the lockfile', async () => {
  const { project, packages, inspect } = graph();
  packages[child].integrity = 'sha512-same-archive';
  const first = await inspect();
  const file = join(project, child, 'index.js');
  const text = readFileSync(file, 'utf8');
  put(project, child + '/index.js', text.replace('static', 'edited'));
  expect((await inspect()).fingerprint).not.toBe(first.fingerprint);
  const dest = directory();
  await expect(first.copy(dest)).rejects.toMatchObject({ code: 'stale' });
});

it.each([
  ['dependency', { phase: 'failed', logs: ['Cannot find module /private/fixture'] }],
  ['launch', { phase: 'exited' }],
  ['cancelled', { phase: 'stopped' }],
  ['window', { phase: 'running', window: 'manual' }],
  ['stale', { phase: 'failed', error: '试运行副本在确认期间发生变化，请重新发起复验。' }],
] as const)('returns a stable %s stage and releases exactly this trial', async (code, patch) => {
  const state: RuntimeStatus = {
    id: 'owned',
    kind: 'electron',
    web: false,
    ...patch,
    logs: 'logs' in patch ? [...patch.logs] : [],
  };
  const trials = { startDesktopReplay: () => state, status: () => state, stop: vi.fn(async (_id: string) => {}) };
  const unexpected = vi.fn((): never => {
    throw Error('should not start');
  });
  const checks = { start: unexpected, status: unexpected, control: unexpected };
  const run = startReplay(trials, checks, {
    dir: 'fixture',
    runId: 'candidate',
    steps: [{ action: 'window' }],
    capture: false,
    signal,
    validate: async () => {},
  });
  await expect(run).rejects.toMatchObject({ code, message: expect.not.stringContaining('/private/fixture') });
  expect(unexpected).not.toHaveBeenCalled();
  expect(trials.stop.mock.calls).toEqual([['owned']]);
});
