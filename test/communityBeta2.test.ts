import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { canonicalPath } from '../src/core/windowsPaths.js';
import { inspectIndex, removeIndex } from '../desktop/electron/community/indexCache.js';
import { stamp } from '../desktop/electron/editor/paths.js';
import { createCommunity } from '../desktop/electron/community/index.js';
import { EditorIndex } from '../desktop/electron/editor/background.js';
import { nameCache, writeNames } from '../desktop/electron/editor/cache.js';
import { PrivateStore } from '../desktop/electron/editor/privateStore.js';
import { ProjectFiles } from '../desktop/electron/editor/projectFiles.js';
import { projectKey } from '../src/core/projectIdentity.js';
import type { CommunityInfo, CommunityStorage } from '../desktop/src/shared/community.js';

const version = '1.0.0-beta.2';
const info = (): CommunityInfo => ({
  version, platform: 'darwin', arch: 'arm64', language: 'zh-CN', channel: 'beta', diagnostics: [],
});
let home: string, project: string, userData: string;
const indexGroup = (data: CommunityStorage) => data.groups.find((g) => g.group === 'index');
const service = (busy = () => false) => createCommunity({ userData, index: new EditorIndex(userData), busy, info });
const key = 'b'.repeat(64);
const name = key + '.names-v1.json';
const file = () => join(userData, 'workspace-index', name);
function cache() {
  writeNames(nameCache(userData, key), new Map([['', { stamp: 'a'.repeat(64), count: 1, dirs: [], files: ['demo.ts'] }]]));
  expect(existsSync(file())).toBe(true);
  return readFileSync(file());
}
beforeEach(() => {
  home = canonicalPath(tempDir('community-beta2-'));
  userData = join(home, '应用 Profile');
  project = join(home, '本机项目');
  mkdirSync(userData, { mode: 0o700 });
  mkdirSync(project);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

it('projects fresh diagnostic objects and never includes raw fields, dates or malformed versions', () => {
  const secret = 'C:/Users/MY_PRIVATE_NAME/.agent-hub/api-token';
  const source = {
    ...info(), session: secret,
    diagnostics: [
      { issue: 'renderer', phase: 'running', active: 1, code: -1, uptimeMinutes: 2, at: 1777777777777, path: secret },
      { issue: secret, active: 4 }, null,
    ],
  };
  const app = createCommunity({ userData, index: new EditorIndex(userData), busy: () => false, info: () => source as unknown as CommunityInfo });
  const report = app.diagnostics();
  expect(report).toEqual({ ...info(), diagnostics: [{ issue: 'renderer', phase: 'running', active: 1, code: -1, uptimeMinutes: 2 }] });
  source.version = version + '+' + secret;
  expect(JSON.stringify(app.diagnostics())).not.toContain(secret);
  expect(report.version).toBe(version);
});

it('removes a real, rebuildable editor index only after a matching native approval', async () => {
  writeFileSync(join(project, 'private-name.ts'), 'user text');
  const location = nameCache(userData, projectKey(project));
  const generate = async () => {
    const files = new ProjectFiles(project, 'auto', location, false);
    try { await files.list({ search: 'private-name' }, new AbortController().signal); }
    finally { files.dispose(); }
  };
  await generate();
  const index = join(location.dir, location.key + '.names-v1.json');
  const before = readFileSync(index);
  const drafts = new PrivateStore(userData);
  const id = key + '.' + randomUUID() + '.edit';
  drafts.write(id, Buffer.from('keep my draft'));
  const app = service();
  const preview = await app.storage();
  expect(JSON.stringify(preview)).not.toMatch(/private-name|user text|keep my draft|\.names-v1|Profile/);
  expect(indexGroup(preview)).toMatchObject({ count: 1, removableCount: 1, removableBytes: before.length });
  expect(preview.groups.find((g) => g.group === 'recovery')).toEqual({ group: 'recovery', count: 1, bytes: 13 });
  const confirm = vi.fn(async () => true);
  const token = indexGroup(preview)!.token!;
  const after = await app.clean(token, confirm);
  expect(confirm).toHaveBeenCalledWith(before.length, 1);
  expect(after.result).toEqual({ group: 'index', removed: 1, bytes: before.length, skipped: 0 });
  expect(existsSync(index)).toBe(false);
  expect(readFileSync(join(drafts.dir, id), 'utf8')).toBe('keep my draft');
  expect(readFileSync(join(project, 'private-name.ts'), 'utf8')).toBe('user text');
  await expect(app.clean(token, confirm)).rejects.toThrow();
  expect(confirm).toHaveBeenCalledTimes(1);
  await generate();
  expect(readFileSync(index)).toEqual(before);
});

it('does not delete on refusal or if the cache is replaced during confirmation', async () => {
  const before = cache();
  const app = service();
  const preview = await app.storage();
  const denied = await app.clean(indexGroup(preview)!.token!, async () => false);
  expect(denied.result).toBeUndefined();
  expect(readFileSync(file())).toEqual(before);
  const changed = await app.clean(indexGroup(denied)!.token!, async () => {
    writeFileSync(file(), 'not a cache');
    return true;
  });
  expect(changed.result).toMatchObject({ removed: 0, skipped: 1 });
  expect(readFileSync(file(), 'utf8')).toBe('not a cache');
  expect(indexGroup(changed)?.token).toBeUndefined();
});

it('hides unrecognized fields even in damaged persisted diagnostics and caps the event count', () => {
  const marker = 'DO_NOT_EXPORT';
  const app = createCommunity({
    userData, index: new EditorIndex(userData), busy: () => false,
    info: () => ({
      platform: marker, arch: marker, channel: marker, version: marker, language: marker,
      diagnostics: Array.from({ length: 30 }, (_, at) => ({
        issue: 'unexpected', active: -2, phase: marker, code: NaN, uptimeMinutes: 1_900_000_000_000,
        error: { stack: marker }, at, args: [marker], account: marker,
      })),
    }) as unknown as CommunityInfo,
  });
  const report = app.diagnostics();
  expect(report).toEqual({
    platform: 'other', arch: 'other', channel: 'stable', version: 'unknown', language: 'en',
    diagnostics: Array.from({ length: 12 }, () => ({ issue: 'unexpected', active: 0 })),
  });
});

it('leaves missing directories alone and does not trim an expired recovery copy on inspection or cleanup', async () => {
  const app = service();
  expect(await app.storage()).toEqual({ groups: [], incomplete: false, busy: false });
  expect(readdirSync(userData)).toEqual([]);
  const drafts = new PrivateStore(userData);
  const id = key + '.' + randomUUID() + '.edit';
  drafts.write(id, Buffer.from('draft'));
  const old = join(drafts.dir, id);
  utimesSync(old, new Date(0), new Date(0));
  cache();
  const result = await app.clean(indexGroup(await app.storage())!.token!, async () => true);
  expect(result.groups).toEqual([{ group: 'recovery', count: 1, bytes: 5 }]);
  expect(readFileSync(old, 'utf8')).toBe('draft');
});

it('protects incomplete writes, unrecognized data and malformed or extended rows even with matching digests', async () => {
  const before = cache();
  const dir = join(userData, 'workspace-index');
  const row = { stamp: 'b'.repeat(64), count: 1, dirs: [], files: ['safe.ts'] };
  const encoded = (value: unknown) => {
    const json = JSON.stringify(value);
    return createHash('sha256').update(json).digest('hex') + '\n' + json;
  };
  const keep = new Map([
    [randomUUID() + '.names-v1.part', 'in progress'],
    ['README.txt', 'mine'],
    ['c'.repeat(64) + '.names-v1.json', 'broken'],
    ['d'.repeat(64) + '.names-v1.json', encoded([['', { ...row, privateText: 'my document' }]])],
    ['e'.repeat(64) + '.names-v1.json', encoded([['', { ...row, files: ['../external'] }]])],
    ['f'.repeat(64) + '.names-v1.json', encoded([['', row], ['unknown', row]])],
    ['a'.repeat(64) + '.names-v1.json', encoded([['', row], [42, row]])],
  ]);
  for (const [name, value] of keep) writeFileSync(join(dir, name), value, { mode: 0o600 });
  const app = service();
  const preview = await app.storage();
  expect(indexGroup(preview)).toMatchObject({ count: 6, removableCount: 1, removableBytes: before.length });
  const after = await app.clean(indexGroup(preview)!.token!, async () => true);
  expect(after.result).toMatchObject({ removed: 1, skipped: 0, bytes: before.length });
  expect(indexGroup(after)?.token).toBeUndefined();
  for (const [name, value] of keep) expect(readFileSync(join(dir, name), 'utf8')).toBe(value);
});

it('rejects hard links, including links inserted between preview and approval', async () => {
  const before = cache();
  const app = service();
  const preview = await app.storage();
  const copy = join(project, 'user.ts');
  const result = await app.clean(indexGroup(preview)!.token!, async () => {
    linkSync(file(), copy);
    return true;
  });
  expect(result.result).toMatchObject({ removed: 0, bytes: 0, skipped: 1 });
  expect(indexGroup(result)?.token).toBeUndefined();
  expect(readFileSync(copy)).toEqual(before);
  expect(readFileSync(file())).toEqual(before);
});

it('does not follow a redirected cache, recovery directory, or userData ancestor', async () => {
  const content = cache();
  const root = join(userData, 'workspace-index');
  const backup = join(project, 'redirect');
  const app = service();
  const result = await app.clean(indexGroup(await app.storage())!.token!, async () => {
    renameSync(root, backup);
    symlinkSync(backup, root, 'junction');
    symlinkSync(backup, join(userData, 'editor-local-v1'), 'junction');
    return true;
  });
  expect(result.result).toMatchObject({ removed: 0, skipped: 1 });
  expect(result.incomplete).toBe(true);
  expect(result.groups).toEqual([]);
  expect(readFileSync(join(backup, name))).toEqual(content);
  const via = join(home, 'alias');
  symlinkSync(project, via, 'junction');
  const nested = join(via, 'profile');
  mkdirSync(nested);
  writeNames(nameCache(join(project, 'profile'), key), new Map([['', { stamp: key, count: 0, dirs: [], files: [] }]]));
  const redirected = createCommunity({ userData: nested, index: new EditorIndex(nested), busy: () => false, info });
  expect(await redirected.storage()).toMatchObject({ incomplete: true, groups: [] });
});

it.runIf(process.platform !== 'win32')('preserves symlink targets, public caches and read-only files', async () => {
  const before = cache();
  const target = join(project, 'document');
  renameSync(file(), target);
  symlinkSync(target, file());
  const app = service();
  expect(indexGroup(await app.storage())?.token).toBeUndefined();
  expect(readFileSync(target)).toEqual(before);
  rmSync(file());
  renameSync(target, file());
  chmodSync(file(), 0o400);
  expect(indexGroup(await app.storage())?.token).toBeUndefined();
  chmodSync(file(), 0o600);
  chmodSync(join(userData, 'workspace-index'), 0o755);
  expect(await app.storage()).toMatchObject({ incomplete: true, groups: [] });
});

it('does not ask for a forged, superseded, expired or cross-instance preview', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const before = cache();
  const app = service();
  const first = indexGroup(await app.storage())!.token!;
  const second = indexGroup(await app.storage())!.token!;
  const confirm = vi.fn(async () => true);
  expect(first).not.toBe(second);
  await expect(app.clean(first, confirm)).rejects.toThrow();
  await expect(app.clean(file(), confirm)).rejects.toThrow();
  await expect(service().clean(second, confirm)).rejects.toThrow();
  vi.setSystemTime(Date.now() + 120_001);
  await expect(app.clean(second, confirm)).rejects.toThrow();
  expect(confirm).not.toHaveBeenCalled();
  expect(readFileSync(file())).toEqual(before);
});

it('expires during the dialog and refuses a non-boolean or failed native approval', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const before = cache();
  const app = service();
  const token = async () => indexGroup(await app.storage())!.token!;
  const late = await app.clean(await token(), async () => {
    vi.setSystemTime(Date.now() + 121_000);
    return true;
  });
  expect(late.result?.removed).toBe(0);
  const refused = await app.clean(await token(), async () => 1 as unknown as boolean);
  expect(refused.result).toBeUndefined();
  const failed = await app.clean(await token(), async () => { throw Error(project); });
  expect(failed.result?.removed).toBe(0);
  expect(JSON.stringify(failed)).not.toContain(project);
  expect(readFileSync(file())).toEqual(before);
});

it('does not interrupt active jobs or index workers and checks again inside the lock', async () => {
  const before = cache();
  let busy = true;
  const index = { size: 0, async clearCache<T>(remove: () => T) { busy = true; return remove(); } };
  const app = createCommunity({ userData, index, busy: () => busy, info });
  expect((await app.storage()).busy).toBe(true);
  expect(indexGroup(await app.storage())?.token).toBeUndefined();
  busy = false;
  index.size = 1;
  expect(indexGroup(await app.storage())?.token).toBeUndefined();
  index.size = 0;
  const confirm = vi.fn(async () => true);
  const first = indexGroup(await app.storage())!.token!;
  busy = true;
  expect((await app.clean(first, confirm)).result).toMatchObject({ skipped: 1, removed: 0 });
  expect(confirm).not.toHaveBeenCalled();
  busy = false;
  const second = indexGroup(await app.storage())!.token!;
  expect((await app.clean(second, confirm)).result).toMatchObject({ skipped: 1, removed: 0 });
  expect(confirm).toHaveBeenCalledOnce();
  expect(readFileSync(file())).toEqual(before);
});

it('consumes a token before the native dialog and cannot double dispatch cleanup', async () => {
  cache();
  const app = service();
  const token = indexGroup(await app.storage())!.token!;
  let release!: (v: boolean) => void;
  const confirm = vi.fn(() => new Promise<boolean>((resolve) => { release = resolve; }));
  const pending = app.clean(token, confirm);
  await expect(app.clean(token, confirm)).rejects.toThrow();
  const during = await app.storage();
  expect(during.busy).toBe(true);
  expect(indexGroup(during)?.token).toBeUndefined();
  release(true);
  expect((await pending).result?.removed).toBe(1);
  expect(confirm).toHaveBeenCalledOnce();
});

it('checks the whole approved set before unlinking even the first item', async () => {
  const before = cache();
  const other = nameCache(userData, 'f'.repeat(64));
  writeNames(other, new Map([['', { stamp: key, count: 0, dirs: [], files: [] }]]));
  const next = join(other.dir, other.key + '.names-v1.json');
  const index = {
    size: 0,
    async clearCache<T>(remove: () => T) {
      const replacement = readFileSync(next);
      renameSync(next, next + '.saved');
      writeFileSync(next, replacement, { mode: 0o600 });
      return remove();
    },
  };
  const app = createCommunity({ userData, busy: () => false, index, info });
  const group = indexGroup(await app.storage())!;
  expect(group.removableCount).toBe(2);
  const result = await app.clean(group.token!, async () => true);
  expect(result.result).toMatchObject({ removed: 0, skipped: 2 });
  expect(readFileSync(file())).toEqual(before);
  expect(existsSync(next)).toBe(true);
});

it('rejects a same-size changed body even when the reported identity and revision still match', async () => {
  const bytes = cache();
  const report: CommunityStorage = { groups: [], busy: false, incomplete: false };
  const plan = await inspectIndex(userData, report, () => true);
  const changed = bytes.toString().replace('demo.ts', 'mine.ts');
  expect(Buffer.byteLength(changed)).toBe(bytes.length);
  writeFileSync(file(), changed);
  // Model a filesystem reporting no timestamp change. Keep the original
  // checksum and the cached header so only the full pre-unlink read detects it.
  plan!.files[0].revision = stamp(lstatSync(file(), { bigint: true }));
  plan!.revision = stamp(lstatSync(plan!.dir, { bigint: true }));
  const result = { group: 'index' as const, bytes: 0, removed: 0, skipped: 1 };
  removeIndex(userData, plan!, result);
  expect(result).toMatchObject({ removed: 0, skipped: 1 });
  expect(readFileSync(file(), 'utf8')).toBe(changed);
});

it('binds the latest concurrent preview and never exposes a captured exception', async () => {
  cache();
  const app = service();
  const [superseded, latest] = await Promise.all([app.storage(), app.storage()]);
  expect(indexGroup(superseded)?.token).toBeUndefined();
  expect(indexGroup(latest)?.token).toMatch(/^[a-f0-9-]{36}$/);
  const failed = createCommunity({
    userData, index: new EditorIndex(userData), busy: () => false,
    info: () => { throw Error(project); },
  });
  expect(() => failed.diagnostics()).toThrow('无法生成本机诊断。');
});

it('handles a large flat index and reads every chunk before deletion', async () => {
  const files = Array.from({ length: 20000 }, (_, i) => 'module-' + i + '.ts');
  writeNames(nameCache(userData, key), new Map([['', { stamp: key, count: files.length, dirs: [], files }]]));
  const bytes = readFileSync(file()).length;
  expect(bytes).toBeGreaterThan(65536);
  const app = service();
  const preview = await app.storage();
  expect((await app.clean(indexGroup(preview)!.token!, async () => true)).result)
    .toEqual({ group: 'index', removed: 1, bytes, skipped: 0 });
});
