import { projectKey } from '../src/core/projectIdentity.js';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  symlinkSync,
  linkSync,
  renameSync,
  readFileSync,
  writeFileSync,
  utimesSync,
} from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { tempDir } from './helpers.js';
import { cleanStorage, projectStorage } from '../desktop/electron/storage.js';
import { prepareMemoryTrash, workspacePaths } from '../desktop/electron/workspaces.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { usageFolder } from '../src/core/usageStore.js';
import { updateMemory, memoryFile } from '../src/core/memoryStore.js';

let home: string, dir: string;
const old = new Date(Date.now() - 45 * 86400000);
beforeEach(() => {
  home = tempDir();
  dir = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
function file(path: string, contents = 'old file', stale = true) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  if (stale) utimesSync(path, old, old);
  return path;
}
function testRun(
  cwd: string,
  suffix = 'a001',
  outcome = 'completed',
  result: unknown = { ok: true, task: { id: 'docs' }, agent: 'claude' },
) {
  const runId = '20260101-100000-' + suffix;
  const logDir = join(home, 'runs', runId);
  file(join(logDir, 'plan.json'), JSON.stringify({ cwd, projectKey: projectKey(cwd), plan: { tasks: [{ id: 'docs' }] } }));
  if (outcome !== 'active')
    file(
      join(logDir, 'result.json'),
      JSON.stringify({ runId, logDir, delivery: { outcome, published: outcome === 'completed' }, results: [result] }),
    );
  return file(join(logDir, 'docs-claude.log'));
}
const chat = (conversationId: string, messages: object[]) =>
  JSON.stringify({
    conversationId,
    messages: messages.map((m) => ({ id: randomUUID(), content: 'hello', timestamp: new Date().toISOString(), ...m })),
    liveTasks: [],
    runWarnings: [],
  });
const confirm = async () => true;

it('counts private records but offers only eligible logs for the requested project and retention', async () => {
  const log = testRun(dir);
  testRun(tempDir(), 'a002');
  testRun(dir, 'a003', 'active');
  testRun(dir, 'a004', 'pending');
  testRun(dir, 'a005', 'failed');
  testRun(dir, 'a006', 'completed', { ok: true });
  testRun(dir, 'a007', 'completed', { ok: false, task: { id: 'docs' }, agent: 'claude' });
  testRun(dir, 'a008', 'completed', { ok: true, task: { id: 'docs' }, agent: 'claude', keptWorktree: 'saved' });
  file(testRun(dir, 'a009'), 'recent', false);
  file(join(dirname(log), 'manual.log'));
  file(join(usageFolder(dir), 'records.json'));
  updateMemory(dir, {
    revision: 0,
    action: { type: 'save', value: { category: 'fact', enabled: true, text: 'project fact', pinned: false } },
  });
  const report = await projectStorage(dir, 30);
  expect(report.totals.records).toBeGreaterThan(readFileSync(memoryFile(dir)).length);
  expect(report.candidates).toMatchObject([{ group: 'logs', size: 8 }]);
  expect(report.candidates[0].name).toContain('a001');
  expect(JSON.stringify(report)).not.toContain(home);
  expect((await projectStorage(dir, 90)).candidates).toEqual([]);
  const ids = report.candidates.map((c) => c.id);
  const trash = vi.fn(async () => {});
  for (const forged of [[], ['../secret'], [ids[0], ids[0]], ['0'.repeat(64)]])
    await expect(cleanStorage(dir, 30, forged, confirm, trash)).rejects.toThrow();
  await expect(cleanStorage(tempDir(), 30, ids, confirm, trash)).rejects.toThrow();
  await expect(cleanStorage(dir, 7, ids, confirm, trash)).rejects.toThrow();
  expect(trash).not.toHaveBeenCalled();
});

it('keeps both current and archived attachments, generated art, unknown files and unrecognized transcripts', async () => {
  const p = workspacePaths(dir);
  const current = randomUUID(),
    archive = randomUUID();
  const makeAsset = (cid: string) => file(join(p.media, cid, randomUUID() + '.png'));
  const orphan = makeAsset(current),
    used = makeAsset(current),
    art = makeAsset(archive);
  makeAsset(randomUUID());
  file(join(p.media, current, 'unrelated.txt'));
  file(p.current, chat(current, [{ files: [{ id: basename(used) }] }]));
  file(join(p.archive, archive + '.json'), chat(archive, [{ artifact: { id: basename(art) } }]));
  const report = await projectStorage(dir, 30);
  expect(report.incomplete).toBe(false);
  expect(report.totals.media).toBe(40);
  expect(report.candidates).toMatchObject([{ group: 'media', name: basename(orphan) }]);
  const trash = vi.fn(async () => {});
  await expect(
    cleanStorage(
      dir,
      30,
      [report.candidates[0].id],
      async () => {
        file(p.current, chat(current, [{ files: [{ id: basename(orphan) }, { id: basename(used) }] }]));
        return true;
      },
      trash,
    ),
  ).rejects.toThrow('已变化');
  expect(trash).not.toHaveBeenCalled();
  file(p.current, chat(current, []));
  file(join(p.archive, archive + '.json'), 'corrupt');
  expect(await projectStorage(dir, 30)).toMatchObject({ incomplete: true, candidates: [] });
});

it('rechecks contents after confirmation, never falls back to unlink, reports partial trash failure', async () => {
  const log = testRun(dir),
    trash = vi.fn(async () => {});
  const ids = (await projectStorage(dir, 30)).candidates.map((c) => c.id);
  expect(await cleanStorage(dir, 30, ids, async () => false, trash)).toEqual({ moved: 0, bytes: 0, failed: 0 });
  await expect(
    cleanStorage(
      dir,
      30,
      ids,
      async () => {
        file(log, 'different');
        return true;
      },
      trash,
    ),
  ).rejects.toThrow('已变化');
  expect(trash).not.toHaveBeenCalled();
  const failed = testRun(dir, 'ba01');
  const bin = tempDir();
  const targets = (await projectStorage(dir, 30)).candidates.map((c) => c.id);
  const result = await cleanStorage(dir, 30, targets, confirm, async (path) => {
    if (path === failed) throw Error('no trash');
    renameSync(path, join(bin, basename(path)));
  });
  expect(result).toEqual({ moved: 1, bytes: 9, failed: 1 });
  expect(existsSync(log)).toBe(false);
  expect(existsSync(failed)).toBe(true);
  expect(existsSync(join(dirname(log), 'result.json'))).toBe(true);
});

it('does not traverse redirected folders, trash a hard link or allow project overlap', async () => {
  const log = testRun(dir);
  linkSync(log, join(dir, 'link.log'));
  const other = tempDir();
  const cid = randomUUID(),
    p = workspacePaths(dir);
  file(p.current, chat(cid, []));
  file(join(other, cid, randomUUID() + '.txt'));
  symlinkSync(other, p.media, process.platform === 'win32' ? 'junction' : 'dir');
  const report = await projectStorage(dir, 7);
  expect(report.incomplete).toBe(true);
  expect(report.candidates).toEqual([]);
  const overlap = join(home, 'demo');
  mkdirSync(overlap);
  testRun(overlap, 'cafe');
  expect((await projectStorage(overlap, 7)).candidates).toEqual([]);
});

it('rejects path injection, unknown retention and oversized IPC requests', () => {
  const id = 'a'.repeat(64);
  validateIpc('hub:getStorage', [dir, 30]);
  validateIpc('hub:cleanStorage', [dir, 7, [id]]);
  for (const args of [
    [dir, 1, [id]],
    [dir, 30, ['/tmp/log']],
    [dir, 7, []],
    [dir, 90, Array(501).fill(id)],
    [dir, 7, [id], 'extra'],
  ]) {
    expect(() => validateIpc('hub:cleanStorage', args)).toThrow();
  }
});

it('locks overlapping projects only while a cleanup is pending and releases on error', async () => {
  const sessions = new ProjectSessions(() => {});
  const child = join(dir, 'nested');
  mkdirSync(child);
  await expect(
    sessions.withIdleProject(dir, async () => {
      expect(() => sessions.assertFree(dir)).toThrow();
      expect(() => sessions.assertFree(child)).toThrow();
      expect(() => sessions.assertFree(tempDir())).not.toThrow();
      throw Error('stop');
    }),
  ).rejects.toThrow('stop');
  expect(() => sessions.assertFree(child)).not.toThrow();
});
it('can recover the book alongside a trashed project but will not trash a modified book', async () => {
  const bin = tempDir();
  const discard = async (path: string) => renameSync(path, join(bin, basename(path)));
  updateMemory(dir, {
    revision: 0,
    action: { type: 'save', value: { category: 'fact', enabled: true, text: 'notes', pinned: false } },
  });
  const first = prepareMemoryTrash(dir)!;
  updateMemory(dir, { revision: 1, action: { type: 'toggle', enabled: false } });
  await expect(first(discard)).rejects.toThrow('保留');
  const second = prepareMemoryTrash(dir)!;
  const book = memoryFile(dir);
  await discard(dir);
  await second(discard);
  expect(existsSync(book)).toBe(false);
  expect(readFileSync(join(bin, basename(book)), 'utf8')).toContain('notes');
});
