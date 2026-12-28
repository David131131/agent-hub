import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tempDir } from './helpers.js';
import { EditorContinuity, performanceCommand, recoveryCommand } from '../desktop/electron/editor/continuity.js';
import { EditorIndex } from '../desktop/electron/editor/background.js';
import { PrivateStore } from '../desktop/electron/editor/privateStore.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { FileBook } from '../desktop/src/components/code/book.js';
import { BufferRecovery } from '../desktop/src/components/code/bufferRecovery.js';
import { applyWorkspacePreferences } from '../desktop/src/workspaceMode.js';
import type { EditorCommand, EditorFile, EditorResult } from '../desktop/src/shared/editor.js';
import type { RecoveryDraft, RecoveryCommand, RecoverySource } from '../desktop/src/shared/scale.js';
const noop = () => {};
let home: string,
  dir: string,
  store: PrivateStore,
  session: EditorContinuity,
  source: RecoverySource,
  index: EditorIndex;
const reload = () =>
  new EditorContinuity(home, index, (folder) => {
    if (folder !== dir) throw Error('closed');
    return folder;
  });
const put = (opts: Partial<RecoveryDraft> = {}) => ({
  type: 'put' as const,
  source,
  id: randomUUID(),
  revision: '1'.repeat(64),
  path: 'src/main.ts',
  text: 'export const updated=true;',
  ...opts,
});
const list = () => session.recovery({ type: 'list', source });
const enable = () => session.handle({ type: 'update', value: { mode: 'economy', recovery: true } });
const check = (id: string) => session.recovery({ type: 'read', source, id });
const location = (id: string) => join(store.dir, source.projectKey + '.' + id + '.edit');

beforeEach(() => {
  home = realpathSync(tempDir('hub-continuity-'));
  dir = join(home, 'project');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'main.ts'), 'old');
  source = { dir, projectKey: projectKey(dir) };
  index = new EditorIndex(home);
  store = new PrivateStore(home);
  session = reload();
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
  applyWorkspacePreferences({ mode: 'auto', recovery: false });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  index.dispose();
  rmSync(home, { recursive: true, force: true });
});

it('keeps recovery opt-in and separate from all rebuildable indexes and file paths', async () => {
  const request = put();
  expect(session.settings).toEqual({ mode: 'auto', recovery: false });
  expect(session.recovery(request)).toEqual({ ok: false, reason: 'disabled' });
  expect(existsSync(store.dir)).toBe(false);
  const prefs = await enable();
  expect(prefs).toEqual({ mode: 'economy', recovery: true });
  expect(session.recovery(request)).toEqual({ ok: true });
  expect(list()).toEqual({ ok: true, items: [] });
  expect(check(request.id)).toEqual({ ok: false, reason: 'stale' });
  const cache = join(home, 'workspace-index');
  mkdirSync(cache, { mode: 0o700 });
  writeFileSync(join(cache, source.projectKey + '.names-v1.json'), 'names');
  writeFileSync(join(cache, 'manual.txt'), 'preserve');
  if (process.platform !== 'win32') {
    expect(statSync(store.dir).mode & 0o077).toBe(0);
    expect(statSync(location(request.id)).mode & 0o077).toBe(0);
  }
  expect(readFileSync(location(request.id), 'utf8')).not.toContain(dir);
  session = reload();
  expect(session.settings).toEqual(prefs);
  expect(await session.handle({ type: 'storage' })).toMatchObject({ storage: { drafts: 1, bytes: 5 } });
  expect(await session.handle({ type: 'clearIndex' })).toMatchObject({ storage: { drafts: 1, bytes: 0 } });
  expect(readdirSync(cache)).toEqual(['manual.txt']);
  expect(list()).toEqual({ ok: true, items: [{ id: request.id, at: expect.any(Number), path: request.path }] });
  expect(check(request.id)).toMatchObject({ ok: true, draft: { text: request.text, revision: request.revision } });
  expect(readFileSync(join(dir, 'src', 'main.ts'), 'utf8')).toBe('old');
  expect(session.recovery({ type: 'forget', source, id: request.id })).toMatchObject({ ok: true });
  expect(list()).toEqual({ ok: true, items: [] });
});

it('on crash keeps copies but manual discard removes only the buffers of this renderer', async () => {
  await enable();
  const previous = put(),
    next = put({ path: 'src/next.ts', revision: null });
  session.recovery(previous);
  session.detach();
  session.recovery(next);
  session.detach(true);
  expect(check(previous.id)).toMatchObject({ ok: true });
  expect(check(next.id)).toMatchObject({ ok: false });
  expect(existsSync(join(dir, next.path))).toBe(false);
  await session.handle({ type: 'update', value: { mode: 'auto', recovery: false } });
  expect(session.recovery(previous)).toEqual({ ok: false, reason: 'disabled' });
  expect(check(previous.id)).toMatchObject({ ok: true });
});

it('does not accept another directory identity, even after replacing the same directory', async () => {
  await enable();
  const req = put();
  expect(session.recovery(req)).toEqual({ ok: true });
  session.detach();
  expect(session.recovery({ ...req, path: 'src/wrong.ts' })).toMatchObject({ ok: false, reason: 'stale' });
  renameSync(dir, dir + '-moved');
  mkdirSync(join(dir, 'src'), { recursive: true });
  expect(check(req.id)).toEqual({ ok: false, reason: 'stale' });
  source = { dir, projectKey: projectKey(dir) };
  expect(list()).toEqual({ ok: true, items: [] });
  expect(session.recovery({ type: 'list', source: { ...source, dir: home } })).toEqual({ ok: false, reason: 'stale' });
});

it('validates the IPC envelopes and fails closed for candidates, opaque links and bogus modes', () => {
  expect(recoveryCommand.safeParse(put()).success).toBe(true);
  for (const bad of [
    { source: { ...source, candidate: { runId: 'a' } } },
    { id: '../../owner' },
    { revision: 'main' },
    { text: 'a'.repeat(1024 * 1024 + 1) },
    { raw: true },
  ]) {
    expect(recoveryCommand.safeParse({ ...put(), ...bad }).success).toBe(false);
  }
  for (const bad of [
    { type: 'update', value: { mode: 'none', recovery: true } },
    { type: 'clearIndex', path: dir },
    { type: 'update', value: { mode: 'auto', recovery: 'true' } },
  ])
    expect(performanceCommand.safeParse(bad).success).toBe(false);
});

it('excludes ignored files, private paths, credentials and oversized UTF-8 copies on write and on restore', async () => {
  await enable();
  writeFileSync(join(dir, 'src', '.gitignore'), 'ignored.ts\n');
  for (const req of [
    put({ path: '../top.ts' }),
    put({ path: 'src/ignored.ts' }),
    put({ path: 'src/.env' }),
    put({ path: 'node_modules/junk.js' }),
    put({ text: 'api_key = "abcd1234567890abc"' }),
    put({ text: '-----BEGIN OPENSSH PRIVATE KEY-----' }),
  ])
    expect(session.recovery(req), req.path).toEqual({ ok: false, reason: 'restricted' });
  expect(session.recovery(put({ text: '测'.repeat(200000) }))).toMatchObject({ ok: false, reason: 'limit' });
  const saved = put();
  session.recovery(saved);
  session.detach();
  writeFileSync(join(dir, '.gitignore'), 'src/\n');
  expect(check(saved.id)).toMatchObject({ ok: false, reason: 'restricted' });
  expect(list()).toEqual({ ok: true, items: [] });
});

it('never follows symlinks or hard links in the draft store, and skips damaged records', async () => {
  await enable();
  const req = put();
  const path = location(req.id);
  const outside = join(home, 'other');
  writeFileSync(outside, 'unrelated');
  linkSync(outside, path);
  expect(session.recovery(req)).toMatchObject({ ok: false });
  expect(session.recovery({ type: 'forget', source, id: req.id })).toMatchObject({ ok: false });
  rmSync(path);
  if (process.platform !== 'win32') {
    symlinkSync(outside, path);
    expect(session.recovery(req)).toMatchObject({ ok: false });
    rmSync(path);
  }
  expect(readFileSync(outside, 'utf8')).toBe('unrelated');
  writeFileSync(path, 'truncated', { mode: 0o600 });
  const good = put();
  expect(session.recovery(good)).toMatchObject({ ok: true });
  session.detach();
  expect(list()).toMatchObject({ items: [{ id: good.id }] });
  writeFileSync(join(store.dir, 'preferences.json'), 'invalid settings');
  expect(reload().settings).toEqual({ mode: 'auto', recovery: false });
});
it.skipIf(process.platform === 'win32')(
  'does not write to an unsafe store and never enables recovery from it',
  async () => {
    await enable();
    chmodSync(store.dir, 0o755);
    expect(reload().settings.recovery).toBe(false);
    expect(session.recovery(put())).toMatchObject({ ok: false });
    renameSync(store.dir, store.dir + '-old');
    symlinkSync(store.dir + '-old', store.dir);
    expect(reload().settings.recovery).toBe(false);
    await expect(enable()).rejects.toThrow();
  },
);
it('expires only obsolete records and failed local writes, keeps active and unrelated items', async () => {
  await enable();
  const live = put(),
    old = put();
  session.recovery(old);
  session.detach();
  session.recovery(live);
  const other = join(store.dir, 'readme.md'),
    part = join(store.dir, randomUUID() + '.partial');
  for (const p of [other, part]) writeFileSync(p, 'unknown', { mode: 0o600 });
  for (const p of [other, part, location(live.id), location(old.id)]) utimesSync(p, 1, 1);
  session.trim();
  expect([other, part, location(live.id), location(old.id)].map((p) => existsSync(p))).toEqual([
    true,
    false,
    true,
    false,
  ]);
});
it('does not evict anyone else’s unsaved draft to make space at the copy limit', async () => {
  await enable();
  const first = put();
  session.recovery(first);
  for (let i = 1; i < 40; i++) expect(session.recovery(put())).toEqual({ ok: true });
  expect(session.recovery(put())).toEqual({ ok: false, reason: 'limit' });
  expect(session.recovery({ ...first, text: 'new edit' })).toEqual({ ok: true });
  session.detach();
  expect(check(first.id)).toMatchObject({ draft: { text: 'new edit' } });
});

const file = (text = 'disk', revision = '1'.repeat(64)): EditorFile => ({
  path: 'src/main.ts',
  revision,
  text,
  bom: false,
  eol: 'lf',
});
function local(invoke: (cmd: EditorCommand) => Promise<EditorResult> = async () => ({ ok: true, file: file() })) {
  const book = new FileBook(source, invoke, noop, noop);
  const writes: RecoveryCommand[] = [];
  book.recovery = new BufferRecovery(
    source,
    async (c) => {
      writes.push(c);
      return { ok: true };
    },
    noop,
  );
  return { book, writes };
}
function start() {
  vi.useFakeTimers();
  applyWorkspacePreferences({ mode: 'auto', recovery: true });
}
it('backs up only eligible buffers, debounces typing and bounds the delay under continuous input', async () => {
  start();
  const { book, writes } = local();
  const tab = (await book.open('src/main.ts'))!;
  const readOnly = (await book.open('src/main.ts', { candidate: { runId: 'c', head: 'h' } }))!;
  book.edit(readOnly, 'ignored');
  book.edit(tab, 'one');
  for (let i = 0; i < 8; i++) {
    vi.advanceTimersByTime(490);
    book.edit(tab, 'edit' + i);
  }
  expect(writes).toHaveLength(0);
  vi.advanceTimersByTime(80);
  expect(writes).toEqual([
    expect.objectContaining({ type: 'put', text: 'edit7', path: tab.path, revision: tab.disk!.revision }),
  ]);
  book.edit(tab, 'new');
  vi.advanceTimersByTime(749);
  expect(writes).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(writes[1]).toMatchObject({ type: 'put', text: 'new' });
  book.edit(tab, 'disk');
  expect(writes[2]).toMatchObject({ type: 'forget' });
});

it('cancels queued writes when paused or closed, even if an old error arrives later', async () => {
  start();
  const { book, writes } = local();
  const tab = (await book.open('src/main.ts'))!;
  book.edit(tab, 'newest');
  applyWorkspacePreferences({ mode: 'auto', recovery: false });
  book.recovery!.sync(book.tabs);
  vi.advanceTimersByTime(5000);
  expect(writes).toEqual([]);
  applyWorkspacePreferences({ mode: 'performance', recovery: true });
  book.recovery!.sync(book.tabs);
  book.close(tab.id, () => true);
  vi.advanceTimersByTime(5000);
  expect(writes.filter((m) => m.type === 'put')).toEqual([]);
});
it('does not accept a stale recovery read or replace another dirty tab', async () => {
  start();
  const { book } = local();
  const tab = (await book.open('src/main.ts'))!;
  const draft = put();
  const pending = book.restore({ ...draft, at: 1 });
  book.edit(tab, 'latest');
  await expect(pending).rejects.toThrow();
  expect(book.active?.text).toBe('latest');
  await expect(book.restore({ ...draft, at: 1 })).rejects.toThrow();
});
it('retains the original base if a restored file changed, even across a second restart', async () => {
  start();
  let saves = 0;
  const { book, writes } = local(async (cmd) => {
    if (cmd.type === 'save') saves++;
    return { ok: true, file: file('external', '2'.repeat(64)) };
  });
  const input = put();
  await book.restore({ ...input, at: 1 });
  expect(book.active?.conflict).toBe('conflict');
  await book.check(book.active!);
  await book.save(book.active!);
  expect(saves).toBe(0);
  vi.advanceTimersByTime(1);
  expect(writes.at(-1)).toMatchObject({ type: 'put', revision: input.revision, text: input.text });
  expect(book.recovery?.active(input.id)).toBe(true);
  await book.reload(book.active!, () => true);
  expect(book.active?.text).toBe('external');
  expect(writes.at(-1)).toMatchObject({ type: 'forget', id: input.id });
});
it('leaves the recovered copy in memory when backup is now off and never saves a file automatically', async () => {
  const { book, writes } = local();
  const input = put();
  await book.restore({ ...input, at: 1 });
  expect(writes).toEqual([]);
  expect(book.dirty).toBe(true);
  expect(book.recovery?.active(input.id)).toBe(true);
  book.close(book.active!.id, () => true);
  expect(writes).toEqual([{ type: 'forget', id: input.id, source }]);
});
