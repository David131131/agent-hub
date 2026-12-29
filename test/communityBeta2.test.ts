import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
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
  home = realpathSync(tempDir('community-beta2-'));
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
