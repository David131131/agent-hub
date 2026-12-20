import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { tempDir } from './helpers.js';
import { electronProvider as provider } from '../desktop/electron/runtime/electron/index.js';

const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
const exe = mac ? 'Electron.app/Contents/MacOS/Electron' : win ? 'electron.exe' : 'electron';
const resources = mac ? 'Electron.app/Contents/Resources' : 'resources';
const base = 'node_modules/electron/';
const binary = base + 'dist/' + exe;
const archive = base + 'dist/' + resources + '/default_app.asar';
const magic = Buffer.from(mac ? 'cffaedfe' : win ? '4d5a0000' : '7f454c46', 'hex');
const main = 'dist/main.cjs';
const pkg = { name: 'demo', main: './' + main, devDependencies: { electron: '^36' } };

const temporary: string[] = [];
function directory() {
  const dir = realpathSync(tempDir());
  temporary.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project() {
  const root = directory();
  const home = directory();
  const ctx = { root, home, host: '127.0.0.1' as const, port: 50000, signal: new AbortController().signal };
  const put = (name: string, data: string | Buffer) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  const manifest = (meta: unknown) => put('package.json', JSON.stringify(meta));
  const install = () => {
    put(base + 'package.json', JSON.stringify({ name: 'electron', version: '36.1.0' }));
    put(base + 'path.txt', exe);
    put(base + 'dist/version', '36.1.0');
    put(binary, magic);
    chmodSync(join(root, binary), 0o755);
    put(archive, 'default');
    if (mac) {
      const dir = base + 'dist/Electron.app/Contents/Frameworks/Electron Framework.framework';
      put(dir + '/Versions/A/Electron Framework', magic);
      chmodSync(join(root, dir, 'Versions/A/Electron Framework'), 0o755);
      symlinkSync('Versions/A/Electron Framework', join(root, dir, 'Electron Framework'));
    }
  };
  const detect = async () => (await provider.inspect(root))[0];
  manifest(pkg);
  put(main, 'throw Error("must never be evaluated");');
  return { ctx, put, manifest, install, detect };
}

it('ignores unrelated projects and reports the missing local Electron dependency without running npm scripts', async () => {
  const p = project();
  p.manifest({ main: 'index.js', dependencies: { react: '19' } });
  expect(await provider.inspect(p.ctx.root)).toEqual([]);
  p.manifest(pkg);
  p.put('node_modules/.bin/electron', '#!/bin/sh\ntouch ran');
  const detection = await p.detect();
  expect(detection).toMatchObject({ kind: 'electron', web: false, entry: main });
  expect(detection.unavailable).toContain('Electron');
  await expect(provider.prepare(p.ctx, detection)).rejects.toThrow();
  expect(existsSync(join(p.ctx.root, 'ran'))).toBe(false);
});

it('prepares a direct launch with a private profile and no shell, application code, inherited secrets or IPC', async () => {
  const p = project();
  p.install();
  p.manifest({ ...pkg, scripts: { start: 'npm publish', postinstall: 'touch ran' } });
  const before = await p.detect();
  expect(before.unavailable).toBeUndefined();
  const plan = await provider.prepare(p.ctx, before);
  expect(plan).toMatchObject({
    executable: join(p.ctx.root, binary), cwd: p.ctx.root, ready: 'process', fingerprint: before.fingerprint,
  });
  const profile = plan.args.find((arg) => arg.startsWith('--user-data-dir='))!.split('=')[1];
  expect(dirname(profile)).toBe(p.ctx.home);
  expect(realpathSync(profile)).toBe(profile);
  expect(JSON.stringify(plan)).not.toMatch(/NODE_|AGENT_HUB_|ELECTRON_|npm|postinstall|--no-sandbox|--remote-debugging/);
  expect(existsSync(join(p.ctx.root, 'ran'))).toBe(false);
  expect((await p.detect()).fingerprint).toBe(before.fingerprint);
  expect(readFileSync(join(p.ctx.root, main), 'utf8')).toContain('never be evaluated');
});

it('supports a default index.js, prebuilt ESM and Electron Forge entry files', async () => {
  const p = project();
  p.install();
  for (const name of ['index.js', 'out/main.mjs', '.vite/build/main.js']) {
    p.manifest({ ...pkg, main: name === 'index.js' ? undefined : name });
    p.put(name, 'export {}');
    const detection = await p.detect();
    expect(detection.entry).toBe(name);
    expect(detection.unavailable).toBeUndefined();
  }
});

it.each(['../outside.cjs', '/tmp/outside.mjs', 'C:\\outside.js', 'nested/../main.js', 'x.js:stream', 'file:///test.js',
  'node_modules/other/main.js', 'main.ts', 'nonexistent.js', '--inspect', null,
])('refuses an unsupported main entry %j', async (entry) => {
  const p = project();
  p.install();
  p.manifest({ ...pkg, main: entry });
  if (entry === 'node_modules/other/main.js') p.put(entry, 'bad');
  expect((await p.detect()).unavailable).toBeTruthy();
});

it.each(['package.json', main, base + 'package.json', base + 'path.txt', base + 'dist/version', binary, archive])(
  'rejects a stale approval when %s changes', async (file) => {
    const p = project();
    p.install();
    const before = await p.detect();
    p.put(file, Buffer.concat([readFileSync(join(p.ctx.root, file)), Buffer.from(' ')]));
    expect((await p.detect()).fingerprint).not.toBe(before.fingerprint);
    await expect(provider.prepare(p.ctx, before)).rejects.toThrow();
  },
);

it.skipIf(win)('rejects links to an outside main file or external dependency tree', async () => {
  const p = project();
  p.install();
  const entry = join(p.ctx.root, main);
  const outside = join(directory(), 'original.cjs');
  renameSync(entry, outside);
  symlinkSync(outside, entry);
  expect((await p.detect()).unavailable).toBeTruthy();
  const q = project();
  q.install();
  const moved = join(directory(), 'dependency');
  renameSync(join(q.ctx.root, 'node_modules'), moved);
  symlinkSync(moved, join(q.ctx.root, 'node_modules'));
  expect((await q.detect()).unavailable).toBeTruthy();
  const r = project();
  r.install();
  linkSync(join(r.ctx.root, binary), join(directory(), 'unrelated'));
  expect((await r.detect()).unavailable).toBeTruthy();
});

it('refuses a substituted binary, app override, malformed profile name or redirection in path.txt', async () => {
  for (const mutate of [
    (p: ReturnType<typeof project>) => p.put(binary, '#!/bin/sh\nexit 0'),
    (p: ReturnType<typeof project>) => p.put(base + 'path.txt', '../bin/alternate'),
    (p: ReturnType<typeof project>) => p.put(base + 'dist/' + resources + '/app.asar', 'override'),
    (p: ReturnType<typeof project>) => p.manifest({ ...pkg, productName: '../../outside' }),
  ]) {
    const p = project();
    p.install();
    mutate(p);
    expect((await p.detect()).unavailable).toBeTruthy();
  }
});

it('refuses a pre-aborted launch, an alien kind or a forged available state', async () => {
  const p = project();
  const unavailable = await p.detect();
  await expect(provider.prepare(p.ctx, { ...unavailable, unavailable: undefined })).rejects.toThrow();
  p.install();
  const ready = await p.detect();
  await expect(provider.prepare(p.ctx, { ...ready, kind: 'node' })).rejects.toThrow();
  await expect(provider.prepare({ ...p.ctx, signal: AbortSignal.abort() }, ready)).rejects.toThrow();
});
