import { it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { tempDir } from './helpers.js';
import { parseRelease, latestRelease, downloadRelease, newer, releases } from '../desktop/electron/release.js';
import * as mac from '../desktop/electron/macUpdate.js';
import { AppUpdates } from '../desktop/electron/updates.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { updateBlocker } from '../desktop/src/shared/updates.js';

const bytes = 'test archive';
const sum = createHash('sha256').update(bytes).digest('hex');
function manifest(version = '0.4.0', arch = 'arm64') {
  const name = 'Agent-Hub-' + version + '-mac-' + arch + '.zip';
  const asset = {
    name,
    size: bytes.length,
    state: 'uploaded',
    digest: 'sha256:' + sum,
    browser_download_url: releases + '/download/v' + version + '/' + name,
  };
  return { tag_name: 'v' + version, draft: false, prerelease: false, body: 'Test', assets: [asset] };
}
const asset = parseRelease(manifest(), 'arm64').asset!;
const signal = () => new AbortController().signal;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('compares canonical stable versions numerically and never downgrades local builds', () => {
  expect(newer('0.3.10', '0.3.9')).toBe(true);
  expect(newer('0.4.0', '0.4.0-beta.1')).toBe(true);
  expect(newer('0.3.8', '0.4.0-beta.1')).toBe(false);
  expect(newer('0.3.4', '0.3.4')).toBe(false);
  expect(newer('0.3.0', '0.3.4')).toBe(false);
  expect(newer('1.0.0', '0.98.76')).toBe(true);
  for (const v of ['0.3.5-beta', '0.3', '0.03.5', '../1', '0.3.5+test', '1.1.99999999999999999999'])
    expect(() => newer(v, '0.3.4')).toThrow();
  for (const flag of ['draft', 'prerelease'])
    expect(() => parseRelease({ ...manifest(), [flag]: true }, 'arm64')).toThrow();
});
it('matches the exact GitHub release path, CPU and GitHub SHA-256', () => {
  expect(asset.sha256).toBe(sum);
  expect(parseRelease(manifest(), 'x64').asset).toBeUndefined();
  const m = manifest();
  for (const patch of [
    { name: 'any.zip' },
    { state: 'bad' },
    { digest: null },
    { digest: 'sha256:abc' },
    { size: 0 },
    { size: 2 ** 32 },
    { browser_download_url: 'https://example.org/asset.zip' },
    { browser_download_url: m.assets[0].browser_download_url + '?a' },
  ]) {
    expect(parseRelease({ ...m, assets: [{ ...m.assets[0], ...patch }] }, 'arm64').asset).toBeUndefined();
  }
  expect(parseRelease({ ...m, assets: [...m.assets, ...m.assets] }, 'arm64').asset).toBeUndefined();
});
it('checks the public stable endpoint, limits response size and treats rate limits as errors', async () => {
  const get = vi.fn(async () => Response.json(manifest()));
  expect((await latestRelease('arm64', signal(), get)).asset).toEqual(asset);
  expect(get).toHaveBeenCalledWith(
    'https://api.github.com/repos/David131131/agent-hub/releases/latest',
    expect.objectContaining({ credentials: 'omit', redirect: 'manual' }),
  );
  await expect(latestRelease('arm64', signal(), async () => new Response('x'.repeat(1024 * 1024 + 1)))).rejects.toThrow(
    '大小',
  );
  await expect(latestRelease('arm64', signal(), async () => new Response(null, { status: 429 }))).rejects.toThrow(
    '限制',
  );
});
it('streams downloads after a GitHub CDN redirect and refuses unsafe redirects', async () => {
  const target = join(tempDir(), 'out');
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  const get = vi
    .fn()
    .mockResolvedValueOnce(redirect('https://release-assets.githubusercontent.com/file'))
    .mockResolvedValueOnce(new Response(bytes));
  const progress = vi.fn();
  await downloadRelease(asset, target, signal(), progress, get);
  expect(readFileSync(target, 'utf8')).toBe(bytes);
  expect(progress).toHaveBeenCalledWith(bytes.length);
  for (const bad of [
    'http://release-assets.githubusercontent.com/file',
    'https://github.com.evil.example/a',
    'file:///tmp/x',
    'https://user@objects.githubusercontent.com/',
  ]) {
    await expect(downloadRelease(asset, target, signal(), progress, async () => redirect(bad))).rejects.toThrow(
      '下载地址',
    );
  }
});
it('stops on corrupted, truncated or over-sized packages', async () => {
  for (const bad of [bytes.slice(1), 'x'.repeat(bytes.length), bytes + '!'])
    await expect(
      downloadRelease(asset, join(tempDir(), 'file'), signal(), vi.fn(), async () => new Response(bad)),
    ).rejects.toThrow();
});
it('only accepts expected archive paths and exposes no URL, branch or path arguments to IPC', () => {
  const good = 'Agent Hub.app/Contents/Info.plist\n__MACOSX/Agent Hub.app/Contents/._Info.plist\n';
  expect(() => mac.checkEntries(good)).not.toThrow();
  for (const bad of [
    '/tmp/other',
    'Other.app/',
    'Agent Hub.app/../a',
    'Agent Hub.app/sub/../../a',
    'Agent Hub.app/dir\\test',
  ])
    expect(() => mac.checkEntries(good + bad)).toThrow();
  for (const args of [[], ['install', 'foo'], ['download', 'https://example.org'], ['apply'], ['sudo'], [{}]])
    expect(() => validateIpc('hub:appUpdate', args)).toThrow();
  expect(() => validateIpc('hub:appUpdate', ['check'])).not.toThrow();
});
it('checks drafts, media and busy state across all projects before offering a restart', () => {
  expect(updateBlocker(false, { a: '' }, {}, false)).toBe('');
  expect(updateBlocker(false, { a: '', b: 'text' }, {}, false)).toContain('草稿');
  expect(updateBlocker(false, {}, { c: { files: [{}] } }, false)).toContain('附件');
  expect(updateBlocker(true, {}, {}, false)).toContain('运行');
  expect(updateBlocker(false, {}, {}, true)).toContain('保存');
});

function harness() {
  const dir = tempDir();
  const opts = {
    version: '0.3.4',
    packaged: true,
    rollback: false,
    assertIdle: vi.fn(),
    confirm: vi.fn(() => true),
    publish: vi.fn(),
    quit: vi.fn(),
  };
  vi.spyOn(mac, 'manualReason').mockReturnValue(undefined);
  vi.spyOn(mac, 'createStage').mockResolvedValue(dir);
  const prepare = vi.spyOn(mac, 'unpackUpdate').mockResolvedValue(undefined);
  const verify = vi.spyOn(mac, 'verifyBundle').mockResolvedValue(undefined);
  const install = vi.spyOn(mac, 'startInstaller').mockResolvedValue(undefined);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(manifest('0.4.0', process.arch)))
    .mockImplementation(async () => new Response(bytes));
  vi.stubGlobal('fetch', fetch);
  return { app: new AppUpdates(opts), opts, prepare, verify, install, fetch, dir };
}
it('requires deliberate download and restart, respects busy projects and confirms after verification', async () => {
  const { app, opts, fetch, install, prepare, verify } = harness();
  expect((await app.run('install')).phase).toBe('idle');
  expect((await app.run('check')).phase).toBe('available');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await app.run('install')).phase).toBe('available');
  expect((await app.run('download')).phase).toBe('ready');
  expect(prepare).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
  opts.assertIdle.mockImplementationOnce(() => {
    throw new Error('正在工作');
  });
  expect((await app.run('install')).error).toContain('正在工作');
  expect(opts.confirm).not.toHaveBeenCalled();
  opts.confirm.mockReturnValueOnce(false);
  expect((await app.run('install')).phase).toBe('ready');
  expect(install).not.toHaveBeenCalled();
  expect((await app.run('install')).phase).toBe('installing');
  expect(verify).toHaveBeenCalledOnce();
  expect(install).toHaveBeenCalledOnce();
  expect(opts.quit).toHaveBeenCalledOnce();
});
it('cancels an in-flight download, removes staging, and prevents overlapping checks', async () => {
  const { app, dir, fetch, prepare } = harness();
  await app.run('check');
  fetch.mockImplementationOnce(
    (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_ok, fail) => {
        if (signal.aborted) fail(signal.reason);
        else signal.addEventListener('abort', () => fail(signal.reason), { once: true });
      }),
  );
  const result = app.run('download');
  expect((await app.run('check')).phase).toBe('downloading');
  await app.run('cancel');
  expect((await result).phase).toBe('available');
  expect(prepare).not.toHaveBeenCalled();
  expect(existsSync(dir)).toBe(false);
});
it('rejects a changed bundle on the final check and never shuts down', async () => {
  const { app, dir, opts, verify, install } = harness();
  await app.run('check');
  await app.run('download');
  verify.mockRejectedValueOnce(new Error('签名不匹配'));
  expect((await app.run('install')).phase).toBe('failed');
  expect(install).not.toHaveBeenCalled();
  expect(opts.quit).not.toHaveBeenCalled();
  expect(existsSync(dir)).toBe(false);
});
it('does not download missing or unverified assets', async () => {
  const { app, fetch } = harness();
  const bad = manifest('0.4.0', process.arch);
  bad.assets[0].digest = '';
  fetch.mockReset().mockResolvedValueOnce(Response.json(bad));
  expect((await app.run('check')).manual).toBeTruthy();
  await app.run('download');
  expect(fetch).toHaveBeenCalledOnce();
});

it('lets users remove a prepared update and leaves their current app running', async () => {
  const { app, dir, opts, install } = harness();
  await app.run('check');
  await app.run('download');
  expect((await app.run('cancel')).phase).toBe('available');
  expect(existsSync(dir)).toBe(false);
  await app.run('install');
  expect(install).not.toHaveBeenCalled();
  expect(opts.quit).not.toHaveBeenCalled();
});
it('keeps the current app open if the native helper cannot start', async () => {
  const { app, opts, install } = harness();
  await app.run('check');
  await app.run('download');
  install.mockRejectedValueOnce(new Error('更新助手未就绪'));
  expect((await app.run('install')).error).toContain('更新助手');
  expect(opts.quit).not.toHaveBeenCalled();
});
