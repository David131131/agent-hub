import { it, expect, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import distribution from '../desktop/node-runtime.json' with { type: 'json' };
import {
  prepareNode,
  verifyArchive,
  runtimeSetup,
  codexInstall,
  dshInstall,
  supportsDshNode,
  runtimeCommandPrefix,
} from '../desktop/electron/nodeRuntime.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { tempDir } from './helpers.js';

const roots: string[] = [];
const original = process.env.PATH;
function sandbox() {
  const root = tempDir('hub-node-');
  roots.push(root);
  const userData = join(root, "Jo's Agent Hub");
  const archive = join(root, 'node.tar.gz');
  const path = join(root, 'system');
  mkdirSync(path);
  const arch = 'arm64';
  const cache = join(userData, 'runtime', 'node-v' + distribution.version + '-' + arch);
  const opts = { path, userData, archive, arch };
  return { root, cache, opts };
}
afterEach(() => {
  process.env.PATH = original;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function program(dir: string, name: string, output: string) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, '#!/bin/sh\necho "' + output + '"\n');
  chmodSync(path, 0o755);
}
function cached(dir: string) {
  program(dir, 'node', 'v' + distribution.version);
  program(dir, 'npm', '11.0.0');
  program(dir, 'npx', '11.0.0');
}
it('reuses a working system Node and npm without opening or creating a runtime', async () => {
  const { opts } = sandbox();
  program(opts.path, 'node', 'v20.19.2');
  program(opts.path, 'npm', '10.8.2');
  const r = await prepareNode(opts);
  expect(r.info).toEqual({ source: 'system', node: '20.19.2', npm: '10.8.2' });
  expect(existsSync(opts.userData)).toBe(false);
  expect(r.path.split(':')[0]).toEqual(opts.path);
  expect(process.env.PATH).toEqual(original);
});
it('chooses private Node for DSH without changing the runtime used by existing agents', async () => {
  const { opts, cache } = sandbox();
  program(opts.path, 'node', 'v24.19.0');
  program(opts.path, 'npm', '11.1.0');
  cached(join(cache, 'bin'));
  const runtime = runtimeSetup(opts);
  const base = await runtime.ensure();
  const dsh = await runtime.forDsh(true);
  expect(dsh.info.source).toBe('managed');
  expect(dsh.path.split(':')[0]).toBe(join(cache, 'bin'));
  expect(dshInstall(dsh)).toContain('@deepseek-ai/dsh@');
  expect(process.env.PATH).toBe(base.path);
  expect(runtime.current?.info.source).toBe('system');
  expect(['24.22.2', '24.22.3', '24.24.0', '25.9.1', '26.13.0', '26.13.1', '27.0.0'].map(supportsDshNode)).toEqual([
    false,
    true,
    true,
    false,
    false,
    true,
    true,
  ]);
});

it.each(['missing node', 'old node', 'no npm', 'unusable npm'])(
  'uses a private cached installation when there is %s',
  async (problem) => {
    const { opts, cache } = sandbox();
    if (problem !== 'missing node') program(opts.path, 'node', problem === 'old node' ? 'v18.1.0' : 'v22.0.0');
    if (problem !== 'no npm') program(opts.path, 'npm', problem === 'unusable npm' ? 'error' : '9.1.0');
    cached(join(cache, 'bin'));
    const r = await prepareNode(opts);
    expect(r.info).toEqual({ source: 'managed', node: distribution.version, npm: '11.0.0' });
    expect(r.path.split(':')[0]).toEqual(join(cache, 'bin'));
    expect(execFileSync('node', ['--version'], { env: { PATH: r.path }, encoding: 'utf8' }).trim()).toBe(
      'v' + distribution.version,
    );
  },
);
it('rejects corrupt archives before extraction and rejects linked cache binaries', async () => {
  const { root, opts, cache } = sandbox();
  writeFileSync(opts.archive, 'not a tarball');
  await expect(verifyArchive(opts.archive, opts.arch)).rejects.toThrow('digest');
  await expect(verifyArchive(opts.archive, 'other')).rejects.toThrow();
  const bin = join(cache, 'bin');
  cached(bin);
  rmSync(join(bin, 'node'));
  program(root, 'node', 'v' + distribution.version);
  symlinkSync(join(root, 'node'), join(bin, 'node'));
  expect((await prepareNode(opts)).info.source).toBe('unavailable');
  expect(readFileSync(opts.archive, 'utf8')).toBe('not a tarball');
});
it('shares setup between callers and retries an unavailable installation without restarting', async () => {
  const { opts, cache } = sandbox();
  const setup = runtimeSetup(opts);
  const initial = setup.ensure();
  expect(setup.ensure()).toBe(initial);
  expect((await initial).info.source).toBe('unavailable');
  cached(join(cache, 'bin'));
  expect((await setup.ensure(true)).info.source).toBe('managed');
  expect(process.env.PATH).toBe(setup.current?.path);
});
it('safely quotes the private prefix and finds the new CLI without a shell profile', async () => {
  const { opts, cache } = sandbox();
  const bin = join(cache, 'bin');
  cached(bin);
  const r = await prepareNode(opts);
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  const command = runtimeCommandPrefix(r) + codexInstall(r);
  const args = execFileSync('/bin/sh', ['-c', command], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
    .trim()
    .split('\n');
  expect(args).toEqual(['install', '-g', '--prefix', r.tools, '@openai/codex']);
  program(join(r.tools, 'bin'), 'codex', 'ok');
  expect(execFileSync('codex', [], { env: { PATH: r.path }, encoding: 'utf8' }).trim()).toBe('ok');
});
it('never accepts installer options or arbitrary URLs from the renderer', () => {
  expect(() => validateIpc('hub:retryNode', [])).not.toThrow();
  for (const arg of [1, 'https://example.org/node.tgz', { userData: '/tmp' }, true])
    expect(() => validateIpc('hub:retryNode', [arg])).toThrow();
});

const archive = resolve('desktop/dist-runtime/node-v' + distribution.version + '-darwin-' + process.arch + '.tar.gz');
it('prevents installation when a slow probe finishes after quit', async () => {
  const { opts } = sandbox();
  const setup = runtimeSetup(opts);
  const current = setup.ensure();
  // No extraction has started. Do not hold the window open for a version check.
  expect(setup.close()).toBeUndefined();
  expect((await current).info).toMatchObject({ source: 'unavailable', issue: 'setup' });
  expect(existsSync(join(opts.userData, 'runtime'))).toBe(false);
});

// Packaging hosts have the pinned release archive. Other test hosts need no network.
it.runIf(process.platform === 'darwin' && existsSync(archive))(
  'finishes an active private Node installation before closing the profile',
  async () => {
    const { opts } = sandbox();
    program(opts.path, 'node', 'v20.19.2');
    program(opts.path, 'npm', '10.1.0');
    const setup = runtimeSetup({ ...opts, archive, arch: process.arch });
    expect((await setup.ensure()).info.source).toBe('system');
    const root = join(opts.userData, 'runtime');
    const request = setup.forDsh(true);
    await vi.waitFor(() => expect(readdirSync(root).some(n => n.startsWith('.install-'))).toBe(true),
      { timeout: 30000, interval: 10 });
    const pending = setup.close();
    expect(pending).toBeInstanceOf(Promise);
    expect(setup.close()).toBe(pending);
    await pending;
    expect(readdirSync(root)).toEqual(['node-v' + distribution.version + '-' + process.arch]);
    expect((await request).info.source).toBe('managed');
    expect(setup.close()).toBeUndefined();
  }, 60000,
);

it.runIf(process.platform === 'darwin' && existsSync(archive))(
  'installs the real offline archive and runs an npm-installed fixture with no system Node',
  async () => {
    const { root, opts } = sandbox();
    const options = { ...opts, path: '/usr/bin:/bin', arch: process.arch, archive };
    const installed = await prepareNode(options);
    expect(installed.info).toMatchObject({ source: 'managed', node: distribution.version });
    const env = {
      PATH: installed.path,
      HOME: root,
      npm_config_cache: join(root, 'npm-cache'),
      npm_config_update_notifier: 'false',
      npm_config_userconfig: '/dev/null',
    };
    const fixture = join(root, 'fixture');
    mkdirSync(fixture);
    writeFileSync(
      join(fixture, 'package.json'),
      JSON.stringify({ name: 'example-hub-cli', version: '1.0.0', bin: { 'example-hub-cli': 'bin.js' } }),
    );
    writeFileSync(join(fixture, 'bin.js'), '#!/usr/bin/env node\nconsole.log(process.versions.node)\n', {
      mode: 0o755,
    });
    const run = (cmd: string, args: string[]) =>
      execFileSync(cmd, args, { cwd: root, env, encoding: 'utf8', timeout: 20000 }).trim();
    expect(run('npx', ['--version'])).toMatch(/^\d+\./);
    run('npm', [
      'install',
      '-g',
      '--prefix',
      installed.tools,
      '--offline',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
      fixture,
    ]);
    expect(run('example-hub-cli', [])).toBe(distribution.version);
    const node = join(installed.bin!, 'node');
    const ino = statSync(node).ino;
    expect((await prepareNode({ ...options, archive: 'absent' })).info).toEqual(installed.info);
    expect(statSync(node).ino).toBe(ino);
    expect(run('example-hub-cli', [])).toBe(distribution.version);
    // Simulate a partial extraction and confirm that repair keeps existing CLI tools.
    rmSync(join(installed.bin!, 'npm'));
    expect((await prepareNode(options)).info).toEqual(installed.info);
    expect(statSync(node).ino).not.toBe(ino);
    expect(run('example-hub-cli', [])).toBe(distribution.version);
  },
  45000,
);
