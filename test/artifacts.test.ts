import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { artifacts } from '../desktop/electron/artifacts/index.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { captureDirect } from '../src/core/directUndo.js';
import { snapshot } from '../src/core/verification.js';
import { ConfigSchema, executePlan, normalizePlan } from '../src/core/index.js';
import { decideReview } from '../src/core/review.js';
import { MockAdapter, makeRepo, tempDir } from './helpers.js';

let home: string;
beforeEach(() => {
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => vi.unstubAllEnvs());

const saved = async (dir: string, n: number, text: string, undo = true) => {
  const runId = '20260101-000000-' + String(n).padStart(4, '0');
  const logDir = join(home, 'runs', runId);
  mkdirSync(logDir, { recursive: true });
  const remember = await captureDirect(realpathSync(dir), snapshot(dir));
  writeFileSync(join(dir, 'page.md'), text);
  const undoKey = undo ? await remember(logDir, ['page.md']) : undefined;
  writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd: dir, projectKey: projectKey(dir) }));
  writeFileSync(join(logDir, 'result.json'), JSON.stringify({
    runId, logDir, mode: 'in-place', results: [], reviewRoot: realpathSync(dir),
    delivery: { undoKey, outcome: 'completed', published: true, verification: { status: 'passed', files: ['page.md'] } },
  }));
  return { dir, runId };
};

it('filters private files and links, bounds current reads and rejects stale refs', async () => {
  const dir = tempDir();
  for (const name of ['index.html', 'a.css', '.env', 'service-account.json', 'credentials.txt', 'secrets.json', 'old.log'])
    writeFileSync(join(dir, name), name === 'index.html' ? '<link href="a.css"><img src="../out.png">' : name);
  linkSync(join(dir, 'old.log'), join(dir, 'hard.txt'));
  symlinkSync(join(dir, 'a.css'), join(dir, 'link.css'));
  const current = await artifacts.list({ dir });
  expect(current.items.map((i) => i.name)).toEqual(['index.html', 'a.css']);
  const [page] = current.items;
  expect((await artifacts.read(page)).resources).toEqual({ 'a.css': 'a.css' });
  await expect(artifacts.bytes({ ...page, name: '../out.png' })).rejects.toThrow();
  writeFileSync(join(dir, 'index.html'), 'new');
  await expect(artifacts.bytes(page)).rejects.toThrow();
});

it('refuses unproven history, preserves before and after, pins and cleans shared bytes', async () => {
  const dir = tempDir();
  const old = await saved(dir, 1, 'old', false);
  expect((await artifacts.list(old)).items[0].availability).toBe('missing');
  const first = await saved(dir, 2, 'one');
  await artifacts.capture(first);
  const second = await saved(dir, 3, 'two');
  await artifacts.capture(second);
  writeFileSync(join(dir, 'page.md'), 'new');
  const before = (await artifacts.list(second)).items.find((r) => r.source === 'before')!;
  const after = (await artifacts.list(second)).items.find((r) => r.source === 'snapshot')!;
  expect((await artifacts.read(before)).body).toBe('one');
  expect((await artifacts.read(after)).body).toBe('two');
  expect((await artifacts.snapshots(dir)).reduce((n, r) => n + r.size, 0)).toBe(9);
  await artifacts.pinSnapshot(dir, first.runId, true);
  await expect(artifacts.clearSnapshots(dir, [first.runId])).rejects.toThrow();
  await artifacts.pinSnapshot(dir, first.runId, false);
  await artifacts.clearSnapshots(dir, [first.runId]);
  expect((await artifacts.read(before)).body).toBe('one');
  renameSync(dir, dir + '-original');
  mkdirSync(dir);
  await expect(artifacts.read(after)).rejects.toThrow();
});

it.each(['worktree', 'snapshot'] as const)('freezes both Git sides across acceptance for %s', async (isolation) => {
  const dir = makeRepo();
  const plan = normalizePlan({ tasks: [{ id: 'write', type: 'backend', title: 'write', instructions: 'write' }] }).plan!;
  const mock = new MockAdapter('codex', (_, opts) => {
    writeFileSync(join(opts.cwd, 'README.md'), 'candidate');
    return { text: 'done' };
  });
  const run = await executePlan(plan, {
    cwd: dir, manualReview: true, isolation,
    config: ConfigSchema.parse({ verification: { enabled: false } }),
    adapters: { codex: mock, claude: mock, gemini: mock }, available: new Set(['codex']),
  });
  expect(run.delivery?.outcome).toBe('pending');
  const query = { dir, runId: run.runId };
  await artifacts.capture(query);
  const items = (await artifacts.list(query)).items;
  expect((await artifacts.read(items.find((i) => i.source === 'candidate')!)).body).toBe('candidate');
  expect((await artifacts.read(items.find((i) => i.source === 'before')!)).body).toBe('# test\n');
  await decideReview(dir, run.runId, run.delivery!.comparison!.head, 'accept');
  writeFileSync(join(dir, 'README.md'), 'later');
  const published = (await artifacts.list(query)).items.find((i) => i.source === 'snapshot')!;
  expect((await artifacts.read(published)).body).toBe('candidate');
}, 30000);

it('exports only selected files, includes supplied bytes, and refuses overwrites and unsafe names', async () => {
  const dir = tempDir(), out = tempDir();
  writeFileSync(join(dir, 'one.txt'), 'hello');
  writeFileSync(join(dir, 'two.txt'), 'unselected');
  const entry = (await artifacts.list({ dir })).items.find((r) => r.name === 'one.txt')!;
  const target = join(out, 'result.zip');
  const generated = { name: '图.png', bytes: Buffer.from('generated-image') };
  await artifacts.exportTo([entry], 'zip', target, { dir }, [generated]);
  const data = readFileSync(target);
  expect(data.readUInt32LE()).toBe(0x04034b50);
  expect(data.readUInt16LE(data.length - 12)).toBe(2);
  expect(data.includes(generated.bytes)).toBe(true);
  expect(data.includes('unselected')).toBe(false);
  await expect(artifacts.exportTo([entry], 'file', target, { dir })).rejects.toThrow();
  await expect(artifacts.exportTo([], 'zip', target + '2', { dir }, [{ ...generated, name: '../x' }])).rejects.toThrow();
  await artifacts.exportTo([entry], 'report', target + '3', { dir });
  expect(readFileSync(target + '3', 'utf8')).toContain('one.txt');
});

it('does not expose restricted filenames, raw check output, private paths or a different conversation', async () => {
  const dir = tempDir();
  const query = await saved(dir, 8, 'one');
  const path = join(home, 'runs', query.runId, 'result.json');
  const result = JSON.parse(readFileSync(path, 'utf8'));
  result.delivery.verification.checks = [{ state: 'passed', name: 'test', detail: 'PRIVATE_OUTPUT' }];
  result.delivery.candidateDir = '/PRIVATE_PATH';
  writeFileSync(path, JSON.stringify(result));
  await artifacts.capture({ ...query, conversationId: 'room' });
  await expect(artifacts.list({ ...query, conversationId: 'other' })).rejects.toThrow();
  const list = await artifacts.list(query);
  expect(list.conversationId).toBe('room');
  expect(list.durationMs).toBeUndefined();
  expect(JSON.stringify(list)).not.toMatch(/PRIVATE_/);
  result.delivery.undoKey = '0'.repeat(64);
  writeFileSync(path, JSON.stringify(result));
  await expect(artifacts.list(query)).rejects.toThrow();
  const other = await saved(dir, 9, 'two', false);
  const record = join(home, 'runs', other.runId, 'result.json');
  const data = JSON.parse(readFileSync(record, 'utf8'));
  data.delivery.verification.files.push('secrets.env', 'private-key.txt');
  writeFileSync(record, JSON.stringify(data));
  expect(JSON.stringify(await artifacts.list(other))).not.toMatch(/secrets.env|private-key/);
  await expect(artifacts.list({ dir: tempDir(), runId: query.runId })).rejects.toThrow();
});

it('retains pinned runs in addition to the 20 most recent unpinned snapshots', async () => {
  const dir = tempDir();
  const pinned = await saved(dir, 1, 'one');
  await Promise.all([artifacts.capture(pinned), artifacts.capture(pinned)]);
  await artifacts.pinSnapshot(dir, pinned.runId, true);
  for (let n = 2; n <= 22; n++) await artifacts.capture(await saved(dir, n, 'revision ' + n));
  const items = await artifacts.snapshots(dir);
  expect(items).toHaveLength(21);
  expect(items.find((r) => r.runId === pinned.runId)).toMatchObject({ pinned: true });
  expect(items.some((r) => r.runId.endsWith('-0002'))).toBe(false);
  const old = (await artifacts.list(pinned)).items[0];
  expect((await artifacts.read(old)).body).toBe('one');
}, 30000);

it('rejects large files, stale export references, altered blobs and links inside private storage', async () => {
  const dir = tempDir(), out = tempDir();
  const path = join(dir, 'too-large.txt');
  writeFileSync(path, '');
  truncateSync(path, 51 * 1024 * 1024);
  const list = await artifacts.list({ dir });
  expect(list.items[0]).toMatchObject({ availability: 'limited' });
  await expect(artifacts.bytes(list.items[0])).rejects.toThrow();
  const query = await saved(dir, 1, 'one');
  await artifacts.capture(query);
  const item = (await artifacts.list(query)).items[0];
  const file = await artifacts.reveal(item);
  writeFileSync(file, 'two');
  await expect(artifacts.bytes(item)).rejects.toThrow();
  await expect(artifacts.exportTo([item], 'zip', join(out, 'fail.zip'), query)).rejects.toThrow();
  const dest = join(out, 'fail.zip');
  writeFileSync(dest, 'kept', { flag: 'wx' });
  renameSync(file, file + '-preserved');
  symlinkSync(dest, file);
  await expect(artifacts.read(item)).rejects.toThrow();
  expect(readFileSync(dest, 'utf8')).toBe('kept');
});

it('preserves both versions of a selected file as separate ZIP entries', async () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'page.md'), 'before');
  const query = await saved(dir, 1, 'after');
  await artifacts.capture(query);
  const { items } = await artifacts.list(query);
  const destination = join(tempDir(), 'archive.zip');
  await artifacts.exportTo(items, 'zip', destination, query);
  const zip = readFileSync(destination);
  let start = zip.readUInt32LE(zip.length - 6);
  const expected: Record<string, string> = { 'before/page.md': 'before', 'snapshot/page.md': 'after' };
  for (let i = 0; i < 2; i++) {
    expect(zip.readUInt32LE(start)).toBe(0x02014b50);
    const offset = zip.readUInt32LE(start + 42);
    expect(zip.readUInt32LE(offset)).toBe(0x04034b50);
    const length = zip.readUInt16LE(start + 28);
    const name = zip.toString('utf8', start + 46, start + 46 + length);
    const content = offset + 30 + length;
    expect(zip.toString('utf8', content, content + zip.readUInt32LE(start + 24))).toBe(expected[name]);
    delete expected[name];
    start += 46 + length;
  }
  expect(Object.keys(expected)).toHaveLength(0);
  expect(start).toBe(zip.length - 22);
});
