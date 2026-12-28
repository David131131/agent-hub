import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  realpathSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  linkSync,
  renameSync,
  readFileSync,
  readdirSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { Worker } from 'node:worker_threads';
import { createHash, randomUUID } from 'node:crypto';
import { projectKey } from '../src/core/projectIdentity.js';
import { ProjectFiles } from '../desktop/electron/editor/projectFiles.js';
import { EditorIndex } from '../desktop/electron/editor/background.js';
import { manageNames, nameCache } from '../desktop/electron/editor/cache.js';
import type { IndexRequest, IndexStart } from '../desktop/electron/editor/protocol.js';
import type { ContentQuery, ContentResults, EditorSource } from '../desktop/src/shared/editor.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { tempDir } from './helpers.js';

let root: string, home: string, source: EditorSource;
let active: ProjectFiles[] = [];
const files = (watch = false) => {
  const index = new ProjectFiles(root, 'auto', nameCache(home, source.projectKey), watch);
  active.push(index);
  return index;
};
const signal = () => new AbortController().signal;
const query: ContentQuery = { text: 'blue', matchCase: false, wholeWord: true };
const add = (name: string, text = 'blue') => writeFileSync(join(root, name), text);
const folder = (name: string) => mkdirSync(join(root, name), { recursive: true });
const cachePath = () => join(home, 'workspace-index', source.projectKey + '.names-v1.json');
beforeEach(() => {
  home = realpathSync(tempDir('index918-'));
  root = join(home, 'source');
  mkdirSync(root);
  source = { dir: root, projectKey: projectKey(root) };
});
afterEach(() => {
  active.forEach((e) => e.dispose());
  active = [];
  rmSync(home, { recursive: true, force: true });
});

it('inherits and negates ignore rules in a nested tree, hides build, dependency, credential and metadata paths', async () => {
  folder('tests/nested');
  folder('generated');
  folder('node_modules');
  folder('tests/dist');
  add('.gitignore', '*.ts\n/generated/\n!top.ts\n');
  add('tests/.gitignore', '!case.ts\n');
  for (const p of [
    'top.ts',
    'generated/debug.ts',
    'root.ts',
    'tests/case.ts',
    'tests/ignored.ts',
    'tests/nested/case.ts',
    'tests/dist/demo',
    'tests/.secret',
    'tests/.env',
    'node_modules/index.js',
    'password.txt',
  ])
    add(p);
  const app = files();
  const expected = ['top.ts', 'tests/case.ts', 'tests/nested/case.ts'];
  const results = await app.list({ search: '.TS' }, signal());
  expect(results.entries.map((e) => e.path)).toEqual(expected);
  expect((await app.list({ folder: 'tests' }, signal())).entries.map((e) => e.path)).toEqual([
    'tests/nested',
    'tests/case.ts',
  ]);
  expect((await app.search(query, signal())).matches.map((e) => e.path)).toEqual(expected);
  await expect(app.list({ folder: 'generated' }, signal())).rejects.toThrow('restricted');
});
it('loads only validated names from the private cache after restart and refreshes modified folders and ignore files', async () => {
  folder('nested');
  add('page.ts', 'const marker = "blue 823035"');
  add('nested/x.ts');
  add('.gitignore', 'missing-flag');
  await files().list({ search: 'page.ts' }, signal());
  const cache = cachePath();
  const data = readFileSync(cache, 'utf8');
  expect(data).toContain('page.ts');
  for (const secret of [root, '823035', 'missing-flag']) expect(data).not.toContain(secret);
  const next = files();
  expect((await next.search(query, signal())).matches).toHaveLength(2);
  expect(next.reused).toBe(2);
  add('nested/y.ts');
  const third = files();
  expect((await third.search(query, signal())).matches).toHaveLength(3);
  expect(third.reused).toBe(1);
  add('.gitignore', 'nested/**\n');
  expect((await files().search(query, signal())).matches).toHaveLength(1);
  writeFileSync(cache, '{');
  expect((await files().search(query, signal())).matches).toHaveLength(1);
});
it('ignores injected, missing and hidden cache names without disclosing private file contents', async () => {
  add('visible.md');
  add('.env');
  writeFileSync(join(home, 'outside.ts'), 'blue');
  await files().list({ search: 'visible' }, signal());
  const data = JSON.parse(readFileSync(cachePath(), 'utf8').slice(65));
  data[0][1].files.push('../outside.ts', '.env', 'unknown');
  data[0][1].count += 3;
  const payload = JSON.stringify(data);
  writeFileSync(cachePath(), createHash('sha256').update(payload).digest('hex') + '\n' + payload);
  const app = files();
  expect((await app.list({ search: 't' }, signal())).entries).toEqual([]);
  expect((await app.search(query, signal())).matches).toMatchObject([{ path: 'visible.md' }]);
});
it('bypasses corrupt and untrusted cache locations and clears only owned name indices', async () => {
  add('first.ts');
  await files().list({ search: 'ts' }, signal());
  const { dir } = nameCache(home, source.projectKey);
  writeFileSync(join(dir, 'keep.txt'), 'private');
  expect(manageNames(dir, 'inspect').projects).toBe(1);
  expect(manageNames(dir, 'clear')).toEqual({ projects: 0, bytes: 0 });
  expect(readdirSync(dir)).toEqual(['keep.txt']);
  expect(readFileSync(join(root, 'first.ts'), 'utf8')).toBe('blue');
  if (process.platform !== 'win32') {
    symlinkSync(join(dir, 'keep.txt'), cachePath());
    expect((await files().search(query, signal())).matches).toHaveLength(1);
    expect(manageNames(dir, 'clear').projects).toBe(0);
    expect(readFileSync(cachePath(), 'utf8')).toBe('private');
  }
});
it('streams early matches with positions, preserves Unicode boundaries, never returns partial last hits as complete', async () => {
  add('balance.ts', '\ufeffBLUE\r\nx蓝blue blue\r\nblue $blue blue3');
  const app = files(),
    events: ContentResults[] = [];
  const result = await app.search(query, signal(), (e) => events.push(e));
  expect(result.matches.map(({ line, column }) => [line, column])).toEqual([
    [1, 1],
    [2, 8],
    [3, 1],
  ]);
  expect(events[0]).toMatchObject({ files: 1, truncated: true });
  expect(result.truncated).toBe(false);
  add('hits.ts', 'blue '.repeat(301));
  const limited = await app.search(query, signal());
  expect(limited.matches).toHaveLength(300);
  expect(limited.truncated).toBe(true);
});
it('suppresses stale results when cancelled and permits the next request', async () => {
  folder('a');
  add('sample.ts');
  add('a/next.ts');
  const app = files(),
    controller = new AbortController();
  await expect(app.search(query, controller.signal, () => controller.abort())).rejects.toThrow('stale');
  expect((await app.search(query, signal())).matches).toHaveLength(2);
});
it('uses disk for every visible excerpt and invalidates a cached negative after a save', async () => {
  add('zero.ts', 'green');
  add('one.ts', 'blue');
  const app = files(true);
  expect((await app.search(query, signal())).matches).toHaveLength(1);
  add('one.ts', 'removed');
  add('zero.ts', 'BLUE');
  app.changed('zero.ts');
  expect((await app.search(query, signal())).matches.map((m) => m.path)).toEqual(['zero.ts']);
  add('three.ts', 'blue');
  expect((await app.search({ ...query, refresh: true }, signal())).matches).toHaveLength(2);
  app.dispose();
  expect(app.bytes).toBe(0);
});
it('excludes invalid UTF8, large files and key material and rejects root identity changes', async () => {
  add('real.ts');
  add('large.ts', 'blue'.repeat(262145));
  add('app.ts', 'blue\n-----BEGIN PRIVATE KEY-----');
  writeFileSync(join(root, 'binary.dat'), Buffer.from([0xc5, 0x1e, 0x62, 0x6c, 0x75, 0x65]));
  const app = files();
  expect((await app.search(query, signal())).matches.map((m) => m.path)).toEqual(['real.ts']);
  renameSync(root, root + '-previous');
  mkdirSync(root);
  add('replacement.ts');
  await expect(app.search(query, signal())).rejects.toThrow('stale');
});
it.skipIf(process.platform === 'win32')(
  'never follows aliases during index construction or a cached read',
  async () => {
    add('file.ts');
    add('two.ts');
    folder('src');
    add('src/demo.ts');
    symlinkSync(join(root, 'file.ts'), join(root, 'link.ts'));
    linkSync(join(root, 'two.ts'), join(root, 'copy.ts'));
    const app = files(true);
    expect((await app.list({ search: 'ts' }, signal())).entries.map((e) => e.path)).toEqual(['file.ts', 'src/demo.ts']);
    expect((await app.search(query, signal())).matches).toHaveLength(2);
    renameSync(join(root, 'src'), join(home, 'renamed'));
    symlinkSync(join(home, 'renamed'), join(root, 'src'));
    unlinkSync(join(root, 'file.ts'));
    symlinkSync(join(home, 'renamed/demo.ts'), join(root, 'file.ts'));
    const stale = await app.search(query, signal()).catch(() => undefined);
    expect(stale?.matches ?? []).toEqual([]);
  },
);
it('orders numeric pages and finds files past the former directory limit', async () => {
  for (let i = 0; i < 525; i++) {
    folder('folder-' + i);
    add('folder-' + i + '/test.ts', i === 524 ? 'blue' : 'green');
  }
  const app = files();
  const page = await app.list({ search: 'test.ts', offset: 500 }, signal());
  expect(page.entries).toHaveLength(25);
  expect(page.entries.at(-1)?.path).toBe('folder-524/test.ts');
  expect((await app.search(query, signal())).matches).toMatchObject([{ path: 'folder-524/test.ts' }]);
});

class Fake extends EventEmitter {
  terminated = false;
  messages: IndexRequest[] = [];
  postMessage(m: IndexRequest) {
    this.messages.push(m);
  }
  unref() {}
  terminate() {
    this.terminated = true;
    return Promise.resolve(0);
  }
}
function pool() {
  const slots: Fake[] = [],
    argumentsUsed: IndexStart[] = [];
  const index = new EditorIndex(home, 'auto', (args) => {
    const fake = new Fake();
    slots.push(fake);
    argumentsUsed.push(args);
    return fake as unknown as Worker;
  });
  const request = (ticket = randomUUID(), progress?: (r: ContentResults) => void, s = source) =>
    index.lookup(root, { type: 'search', source: s, query: { ...query, ticket } }, progress);
  return { slots, argumentsUsed, index, request };
}
it('cancels only the matching search and drops late progress; an unexpected worker exit is recoverable', async () => {
  const { slots, index, request } = pool(),
    fn = vi.fn();
  const one = request(randomUUID(), fn),
    ticket = randomUUID(),
    two = request(ticket);
  expect(await one).toMatchObject({ error: 'stale' });
  slots[0].emit('message', { id: 1, progress: {} });
  expect(fn).not.toHaveBeenCalled();
  index.cancel(ticket);
  expect(await two).toMatchObject({ error: 'stale' });
  const three = request();
  slots[0].emit('exit', 1);
  expect(await three).toMatchObject({ error: 'io' });
  expect(index.size).toBe(0);
  const four = request();
  slots[1].emit('message', {
    id: 4,
    result: { ok: true, content: { matches: [], files: 0, truncated: false } },
    bytes: 10,
  });
  expect((await four).ok).toBe(true);
  expect(index.bytes).toBe(10);
  index.dispose();
  expect(index.size).toBe(0);
});
it('keeps candidates isolated and volatile and expires workers on mode change', async () => {
  const { slots, argumentsUsed, index, request } = pool();
  const first = request(),
    other = request(randomUUID(), undefined, { ...source, candidate: { head: '1'.repeat(40), runId: 'sample' } });
  expect(argumentsUsed[0].cache?.key).toBe(source.projectKey);
  expect(argumentsUsed[1].cache).toBeUndefined();
  index.changeMode('economy');
  expect((await Promise.all([first, other])).every((r) => !r.ok)).toBe(true);
  expect(slots.every((s) => s.terminated)).toBe(true);
  const bad = await request(randomUUID(), undefined, { ...source, projectKey: '0'.repeat(64) });
  expect(bad.ok).toBe(false);
  expect(index.size).toBe(0);
});
it('bounds query ids to opaque tickets and rejects unrecognized fields on the IPC boundary', () => {
  const ticket = randomUUID(),
    valid = { type: 'search', source, query: { ...query, ticket, refresh: true } };
  expect(() => validateIpc('hub:editor', [valid])).not.toThrow();
  expect(() => validateIpc('hub:cancelEditorSearch', [ticket])).not.toThrow();
  expect(() => validateIpc('hub:cancelEditorSearch', ['../../'])).toThrow();
  expect(() => validateIpc('hub:editor', [{ ...valid, query: { ...valid.query, root: '/tmp' } }])).toThrow();
});

it('manual refresh bypasses stale in-memory and on-disk name hints even if their stamp still matches', async () => {
  add('visible.ts');
  await files().list({ search: 'visible' }, signal());
  const rows = JSON.parse(readFileSync(cachePath(), 'utf8').slice(65));
  rows[0][1].files = [];
  const payload = JSON.stringify(rows);
  writeFileSync(cachePath(), createHash('sha256').update(payload).digest('hex') + '\n' + payload);
  const app = files();
  expect((await app.list({ search: 'visible' }, signal())).entries).toEqual([]);
  expect((await app.search({ ...query, refresh: true }, signal())).matches).toMatchObject([{ path: 'visible.ts' }]);
  expect((await files().list({ search: 'visible' }, signal())).entries).toHaveLength(1);
});

it('reconciles file replacement, add/remove, directory moves and new ignore rules without leaking stale hits', async () => {
  folder('source');
  folder('side');
  add('source/same.ts', 'blue');
  add('side/check.ts', 'other');
  const app = files(true);
  const hits = async () => (await app.search(query, signal())).matches.map((m) => m.path);
  expect(await hits()).toEqual(['source/same.ts']);
  add('source/same.ts', 'orange');
  add('source/extra.ts', 'blue');
  app.changed('source/same.ts');
  app.changed('source/extra.ts');
  expect(await hits()).toEqual(['source/extra.ts']);
  unlinkSync(join(root, 'source', 'extra.ts'));
  app.changed('source/extra.ts');
  expect(await hits()).toEqual([]);
  renameSync(join(root, 'source'), join(root, 'moved'));
  app.changed('moved');
  app.changed('source');
  add('moved/same.ts', 'blue');
  expect(await hits()).toEqual(['moved/same.ts']);
  add('moved/.gitignore', '*.ts');
  app.changed('moved/.gitignore');
  expect(await hits()).toEqual([]);
});

it('can update a newly added folder while the last known tree is still fresh', async () => {
  folder('one');
  add('one/a.ts');
  const app = files(true);
  await app.search(query, signal());
  folder('one/sub');
  add('one/sub/b.ts');
  app.changed('one/sub');
  const hit = await app.list({ search: 'b.ts' }, signal());
  expect(hit.entries.map((e) => e.path)).toEqual(['one/sub/b.ts']);
});

it('tracks in-flight validation before a worker starts, without cancelling another source, search or directory', async () => {
  const { index, slots } = pool();
  const command = () => ({ type: 'list' as const, source, query: { search: 'new', ticket: randomUUID() } });
  const a = command(),
    b = command(),
    c = command();
  const first = index.prepare(a)!;
  const other = index.prepare({ ...c, source: { ...source, candidate: { head: '1'.repeat(40), runId: 'other' } } })!;
  const text = index.prepare({ type: 'search', source, query: { ...query, ticket: randomUUID() } })!;
  const second = index.prepare(b)!;
  expect(first.current()).toBe(false);
  first.finish();
  expect([other.current(), text.current(), second.current()]).toEqual([true, true, true]);
  index.cancel(c.query.ticket);
  expect(other.current()).toBe(false);
  expect(slots).toHaveLength(0);
  const job = index.lookup(root, b);
  expect(slots.length).toBe(1);
  index.cancel(b.query.ticket);
  expect(await job).toMatchObject({ ok: false, error: 'stale' });
  expect(slots[0].messages.at(-1)).toMatchObject({ type: 'cancel', id: 1 });
  expect(second.current()).toBe(false);
  const dirs = [command(), command()].map((q) => index.prepare({ ...q, query: { ticket: q.query.ticket } })!);
  expect(dirs.every((g) => g.current())).toBe(true);
  index.dispose();
  expect([...dirs, text].every((g) => !g.current())).toBe(true);
});

it('continues a wide folder across folders, files and filtered pages, without carrying a cursor to an unrelated search', async () => {
  for (let i = 0; i < 5; i++) folder('group-' + i);
  for (let i = 0; i < 330; i++) add('gen-' + i + '.ts');
  const index = files();
  const load = async (search: string, offset: number) =>
    (await index.list({ search, offset }, signal())).entries.map((f) => f.path);
  const names = Array.from({ length: 330 }, (_, i) => 'gen-' + i + '.ts');
  const whole = [...Array.from({ length: 5 }, (_, i) => 'group-' + i), ...names];
  expect(await load('', 0)).toEqual(whole.slice(0, 100));
  expect(await load('', 100)).toEqual(whole.slice(100, 200));
  expect(await load('gen-', 0)).toEqual(names.slice(0, 100));
  expect(await load('gen-', 100)).toEqual(names.slice(100, 200));
  expect(await load('gen-1', 100)).toEqual(names.filter((n) => n.startsWith('gen-1')).slice(100));
  expect(await load('gen-', 200)).toEqual(names.slice(200, 300));
  expect(await load('gen-', 300)).toEqual(names.slice(300));
  expect(await load('', 200)).toEqual(whole.slice(200, 300));
  expect(await load('', 300)).toEqual(whole.slice(300));
});
it('revalidates paths at page boundaries, notices a changed rule and does not re-use a removed directory', async () => {
  folder('src');
  add('first.ts');
  add('second.ts');
  for (let i = 0; i < 405; i++) add('src/doc-' + i + '.ts');
  const index = files();
  const page = (offset: number) =>
    index.list({ offset, search: '.ts' }, signal()).then((r) => r.entries.map((e) => e.path));
  expect((await page(0)).at(-1)).toBe('src/doc-97.ts');
  expect((await page(100))[0]).toBe('src/doc-98.ts');
  // Adding a hard link outside the scanned tree does not touch the parent directory's stamp.
  linkSync(join(root, 'src/doc-198.ts'), join(home, 'link-to-next'));
  expect((await page(200))[0]).toBe('src/doc-199.ts');
  add('src/.gitignore', 'doc-299.ts\n');
  expect((await page(300))[0]).toBe('src/doc-300.ts');
  renameSync(join(root, 'src'), join(home, 'oldsrc'));
  folder('src');
  add('src/a.ts');
  expect(await page(0)).toEqual(['first.ts', 'second.ts', 'src/a.ts']);
});
