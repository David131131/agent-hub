import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Files } from '../desktop/electron/referenceLibrary/files.js';
import { pinChatFiles, referenceLibrary, resolveReferences, sealChatFiles } from '../desktop/electron/referenceLibrary/index.js';
import { conversationArchive, saveWorkspace, storeAsset, workspacePaths } from '../desktop/electron/workspaces.js';
import type { ReferenceCommand } from '../desktop/src/shared/references.js';
import type { WorkspaceState } from '../desktop/src/shared/types.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { Hub } from '../src/core/index.js';
import { MockAdapter, tempDir } from './helpers.js';

let root: string, dir: string, key: string;
beforeEach(() => {
  root = tempDir('hub-library-');
  dir = join(root, 'project');
  mkdirSync(dir);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'home'));
  key = projectKey(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

type WithoutKey<T> = T extends unknown ? Omit<T, 'projectKey'> : never;
const send = (input: WithoutKey<ReferenceCommand>) => referenceLibrary(dir, { projectKey: key, ...input });
const text = (name: string, body: string) => ({ name, bytes: Buffer.from(body) });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function conversation(title = '第一版方案'): WorkspaceState {
  return {
    path: dir, conversationId: randomUUID(), conversationTitle: title, messages: [], liveTasks: [],
    runId: null, runMode: null, runWarnings: [], meetingEnabled: false, totalCostUsd: 0, phase: '',
    revision: 1, activity: 'idle', permissionMode: 'ask',
  };
}
function attached(chat: WorkspaceState, name = 'Notes.md', original = 'only for this project') {
  const asset = storeAsset(chat, Buffer.from(original), name, 'text');
  chat.messages.push({ id: randomUUID(), role: 'user', content: 'private user message', files: [asset],
    timestamp: '2026-08-01T00:00:00Z' });
  return asset;
}

it('lists an untouched project without creating data or exposing bytes in the index', async () => {
  expect(await send({ type: 'list', scope: 'project' })).toEqual({ items: [] });
  expect(await send({ type: 'list', scope: 'chat' })).toEqual({ items: [] });
  expect(existsSync(join(root, 'home'))).toBe(false);
  expect(await resolveReferences(dir, key, [])).toEqual([]);
});

it('adds a private copy, reuses matching bytes and format, retains distinct versions and removes only one copy', async () => {
  const source = join(dir, 'Note.md');
  writeFileSync(source, 'one');
  const [one, two] = (await send({ type: 'add', files: [
    { name: 'Note.MD', bytes: readFileSync(source) }, text('Copy.md', 'one'), text('Note.MD', 'two'),
  ] })).items;
  expect(one).toMatchObject({ scope: 'project', name: 'Note.MD', kind: 'text', size: 3 });
  expect(one.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(two.id).not.toBe(one.id);
  expect((await send({ type: 'add', files: [text('again.md', 'one')] })).items).toEqual([one]);
  const results = await send({ type: 'list', scope: 'project', query: 'NOTE' });
  expect(results.items).toHaveLength(2);
  expect(JSON.stringify(results)).not.toContain('bytes');
  expect(JSON.stringify(results)).not.toContain(root);
  expect((await resolveReferences(dir, key, [two, one])).map(f => f.bytes.toString())).toEqual(['two', 'one']);
  const path = join(workspacePaths(dir).media, 'references', one.id);
  if (process.platform !== 'win32') {
    expect(statSync(path).mode & 0o077).toBe(0);
    expect(statSync(join(workspacePaths(dir).media, 'references')).mode & 0o077).toBe(0);
  }
  await send({ type: 'remove', pin: one });
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(source, 'utf8')).toBe('one');
  expect((await send({ type: 'list', scope: 'project' })).items).toEqual([two]);
  await expect(resolveReferences(dir, key, [one])).rejects.toThrow();
  const [again] = (await send({ type: 'add', files: [text('Note.MD', 'one')] })).items;
  expect(again.id).not.toBe(one.id);
  await expect(resolveReferences(dir, key, [one])).rejects.toThrow();
});

it('preserves original photo and conversation when a saved project reference is removed', async () => {
  const chat = conversation();
  const artifact = storeAsset(chat, png, '设计稿.png', 'image', 'local test');
  chat.messages.push({ id: randomUUID(), role: 'lead', content: 'done', artifact, timestamp: '2026-08-01T00:00:00Z' });
  saveWorkspace(dir, chat);
  const before = readFileSync(workspacePaths(dir).current);
  const [photo] = (await send({ type: 'list', scope: 'chat' })).items;
  const [copy] = (await send({ type: 'keep', pin: photo })).items;
  expect(copy.id).not.toBe(artifact.id);
  expect(copy.scope).toBe('project');
  expect(copy.conversationId).toBeUndefined();
  expect((await send({ type: 'keep', pin: photo })).items).toEqual([copy]);
  expect((await send({ type: 'read', pin: copy })).bytes).toEqual(png);
  await expect(send({ type: 'remove', pin: photo })).rejects.toThrow();
  await expect(send({ type: 'keep', pin: copy })).rejects.toThrow();
  await send({ type: 'remove', pin: copy });
  expect((await send({ type: 'read', pin: photo })).bytes).toEqual(png);
  expect(readFileSync(workspacePaths(dir).current)).toEqual(before);
});

it('can seal just-created files, but pins require a persisted matching message to access them', async () => {
  const chat = conversation(), asset = attached(chat);
  const rawPins = await sealChatFiles(dir, key, chat.conversationId, [asset]);
  await expect(pinChatFiles(dir, key, chat.conversationId, [asset])).rejects.toThrow();
  await expect(resolveReferences(dir, key, rawPins)).rejects.toThrow();
  saveWorkspace(dir, chat);
  const pins = await pinChatFiles(dir, key, chat.conversationId, [asset]);
  expect(pins).toEqual(rawPins);
  expect((await resolveReferences(dir, key, pins))[0].bytes.toString()).toBe('only for this project');
  await expect(pinChatFiles(dir, key, chat.conversationId, [{ ...asset, name: 'other.md' }])).rejects.toThrow();
  await expect(pinChatFiles(dir, key, randomUUID(), [asset])).rejects.toThrow();
  saveWorkspace(dir, { ...chat, messages: [] });
  await expect(resolveReferences(dir, key, pins)).rejects.toThrow();
});

it('supports archived attachments across conversations, title changes, search and independent retention', async () => {
  const old = conversation('工作计划 A'), asset = attached(old);
  saveWorkspace(dir, old);
  const [pin] = await pinChatFiles(dir, key, old.conversationId, [asset]);
  conversationArchive(dir).write({ ...old, conversationTitle: '归档 Plan A' });
  const current = conversation('Plan B');
  const now = attached(current, '新版本.txt', 'new');
  saveWorkspace(dir, current);
  const hits = await send({ type: 'list', scope: 'chat', query: 'plan a' });
  expect(hits.items).toMatchObject([{ ...pin, conversation: '归档 Plan A' }]);
  expect(JSON.stringify(hits)).not.toContain('private user message');
  expect(JSON.stringify(hits)).not.toContain('only for this project');
  const [other] = (await send({ type: 'list', scope: 'chat', query: '新版本' })).items;
  expect(other.id).toBe(now.id);
  expect((await resolveReferences(dir, key, [other, pin])).map(f => f.bytes.toString()))
    .toEqual(['new', 'only for this project']);
  const [copy] = (await send({ type: 'keep', pin })).items;
  conversationArchive(dir).write({ ...old, messages: [] });
  await expect(resolveReferences(dir, key, [pin])).rejects.toThrow();
  expect((await resolveReferences(dir, key, [copy]))[0].bytes.toString()).toBe('only for this project');
});

it('never revives an obsolete archive of the currently active conversation', async () => {
  const chat = conversation(), source = attached(chat);
  conversationArchive(dir).write(chat);
  const [pin] = await pinChatFiles(dir, key, chat.conversationId, [source]);
  saveWorkspace(dir, { ...chat, messages: [] });
  expect((await send({ type: 'list', scope: 'chat' })).items).toEqual([]);
  await expect(resolveReferences(dir, key, [pin])).rejects.toThrow();
  await expect(send({ type: 'keep', pin })).rejects.toThrow();
});

it('rejects project replacement and cross-project handles without touching either project', async () => {
  const [item] = (await send({ type: 'add', files: [text('data.txt', 'before')] })).items;
  renameSync(dir, join(root, 'previous'));
  mkdirSync(dir);
  await expect(send({ type: 'read', pin: item })).rejects.toThrow();
  await expect(send({ type: 'remove', pin: item })).rejects.toThrow();
  await expect(send({ type: 'add', files: [text('data.txt', 'after')] })).rejects.toThrow();
  expect(await referenceLibrary(dir, { type: 'list', scope: 'project', projectKey: projectKey(dir) })).toEqual({ items: [] });
  await expect(resolveReferences(dir, projectKey(dir), [item])).rejects.toThrow();
  expect(readdirSync(dir)).toEqual([]);
  renameSync(dir, join(root, 'new'));
  renameSync(join(root, 'previous'), dir);
  expect((await send({ type: 'read', pin: item })).bytes?.toString()).toBe('before');
});

it('serializes overlapping mutations and keeps display names separate from file IDs', async () => {
  const batches = await Promise.all(['one', 'two', 'one', 'three'].map(value =>
    send({ type: 'add', files: [text('same.md', value)] })));
  expect(batches[0]).toEqual(batches[2]);
  expect((await send({ type: 'list', scope: 'project' })).items).toHaveLength(3);
  const pin = batches[0].items[0];
  const results = await Promise.allSettled([send({ type: 'remove', pin }), send({ type: 'remove', pin })]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect((await send({ type: 'list', scope: 'project' })).items).toHaveLength(2);
});

it('browses project copies from metadata and reopens the original payload for every read and dispatch', async () => {
  const [pin] = (await send({ type: 'add', files: [text('report.md', 'v1')] })).items;
  const reads = vi.spyOn(Files.prototype, 'read');
  expect((await send({ type: 'list', scope: 'project' })).items).toEqual([pin]);
  expect(reads.mock.calls.map(([file]) => file.path)).toEqual([join(workspacePaths(dir).media, 'references/index.json')]);
  await send({ type: 'read', pin });
  await resolveReferences(dir, key, [pin]);
  expect(reads.mock.calls.filter(([file]) => file.path.endsWith(pin.id))).toHaveLength(2);
});

it('resolves one archived pin without opening unrelated archives or sibling attachments', async () => {
  const old = conversation();
  const wanted = attached(old);
  attached(old, 'sibling.txt');
  conversationArchive(dir).write(old);
  for (let i = 0; i < 5; i++) {
    const another = conversation();
    attached(another);
    conversationArchive(dir).write(another);
  }
  saveWorkspace(dir, conversation('Current'));
  const [pin] = await pinChatFiles(dir, key, old.conversationId, [wanted]);
  const reads = vi.spyOn(Files.prototype, 'read');
  await resolveReferences(dir, key, [pin]);
  const paths = workspacePaths(dir);
  expect(reads.mock.calls.map(([file]) => file.path)).toEqual([
    paths.current, join(paths.archive, old.conversationId + '.json'), join(paths.media, old.conversationId, wanted.id),
  ]);
});

it('uses a stable offset for pages, applies search before paging and rejects unbounded searches', async () => {
  const chat = conversation();
  const assets = Array.from({ length: 43 }, (_, index) => attached(chat, 'article-' + index + '.md'));
  saveWorkspace(dir, chat);
  const first = await send({ type: 'list', scope: 'chat' });
  const second = await send({ type: 'list', scope: 'chat', offset: first.next });
  expect(first.items).toHaveLength(40);
  expect(first.next).toBe(40);
  expect(second.items).toHaveLength(3);
  expect(second.next).toBeUndefined();
  expect(new Set([...first.items, ...second.items].map(i => i.id))).toEqual(new Set(assets.map(a => a.id)));
  expect((await send({ type: 'list', scope: 'chat', query: 'ARTICLE-42' })).items.map(a => a.id)).toEqual([assets[42].id]);
  await expect(send({ type: 'list', scope: 'chat', query: 'a'.repeat(201) })).rejects.toThrow();
  await expect(send({ type: 'list', scope: 'project', offset: -1 })).rejects.toThrow();
});

it('skips unsupported generated OBJ, invalid media and oversized text without hiding eligible files', async () => {
  const chat = conversation();
  const asset = attached(chat);
  const model = storeAsset(chat, Buffer.from('v 1 2 3'), 'mesh.obj', 'model');
  const fake = storeAsset(chat, Buffer.from('this is not a png'), 'photo.png', 'image');
  const large = storeAsset(chat, Buffer.alloc(48 * 1024 + 1, 'x'), 'large.txt', 'text');
  chat.messages.push({ id: 'failed', role: 'lead', content: 'bad', timestamp: new Date().toISOString(),
    files: [fake, large], artifact: model });
  saveWorkspace(dir, chat);
  const results = await send({ type: 'list', scope: 'chat' });
  expect(results.items.map(a => a.id)).toEqual([asset.id]);
  expect(results.warning).toBeTruthy();
  for (const bad of [model, fake, large]) {
    await expect(sealChatFiles(dir, key, chat.conversationId, [bad])).rejects.toThrow();
    expect(existsSync(join(workspacePaths(dir).media, chat.conversationId, bad.id))).toBe(true);
  }
});

it('honors the chat attachment limits before loading a group, even across multiple writes', async () => {
  const [first] = (await send({ type: 'add', files: [text('first.md', 'a'.repeat(32 * 1024))] })).items;
  const [second] = (await send({ type: 'add', files: [text('second.md', 'b'.repeat(24 * 1024))] })).items;
  const reads = vi.spyOn(Files.prototype, 'read');
  await expect(resolveReferences(dir, key, [first, second])).rejects.toThrow('48 KB');
  await expect(resolveReferences(dir, key, Array(6).fill(first))).rejects.toThrow();
  expect(reads).not.toHaveBeenCalled();
});

it('checks original bytes against the extension, rejects invalid text and never partially imports a batch', async () => {
  for (const invalid of [
    text('invalid.png', 'payload'), text('invalid.mp4', 'video'), text('bad.pdf', 'document'),
    text('invalid.wav', 'audio'), text('../private.md', 'text'), text('.hidden.json', '{}'),
    text('unsupported.svg', '<svg/>'), text('empty.txt', ''), text('too-big.md', 'x'.repeat(48 * 1024 + 1)),
    { name: 'bad.txt', bytes: Buffer.from([0xf0, 0x28, 0x8c, 0x28]) },
  ]) {
    await expect(send({ type: 'add', files: [text('fine.md', 'keep'), invalid] })).rejects.toThrow();
  }
  expect((await send({ type: 'list', scope: 'project' })).items).toEqual([]);
});

it('round trips binary media as bytes, including uppercase extensions', async () => {
  const files = [
    { name: 'pic.PNG', bytes: png }, text('manual.PDF', '%PDF-1.7\n'),
    text('track.WAV', 'RIFF1234WAVEdata'), text('clip.mp4', '1234ftypisom'), text('table.csv', '产品,价格'),
  ];
  const result = await send({ type: 'add', files });
  expect(result.items.map(item => item.kind)).toEqual(['image', 'document', 'audio', 'video', 'text']);
  expect(await resolveReferences(dir, key, result.items)).toEqual(files);
});

it('groups JPEG extension aliases but preserves distinct interpretations of the same bytes', async () => {
  const jpg = Buffer.from('ffd8ff00010203040506070809', 'hex');
  const { items } = await send({ type: 'add', files: [{ name: 'one.jpg', bytes: jpg }, { name: 'two.JPEG', bytes: jpg },
    text('notes.txt', 'hello'), text('notes.html', 'hello')] });
  expect(items.map(a => a.name)).toEqual(['one.jpg', 'notes.txt', 'notes.html']);
});

it('retains original bytes across real workspace changes and a cold reopen without additional model calls', async () => {
  const adapter = new MockAdapter('claude', () => ({ structured: { reply: 'OK', plan: null } }));
  const start = () => new ProjectSessions(() => {}, path => Hub.open(path, { adapters: { claude: adapter } }));
  const original = start();
  const { workspace } = await original.open(dir);
  const cid = workspace.state.conversationId;
  await original.chat(dir, 'Check the draft', undefined, cid, {
    mode: 'chat', files: [{ name: 'intro.png', bytes: png }, text('plan.md', 'step 1')],
  });
  expect(adapter.calls).toHaveLength(1);
  const files = workspace.state.messages[0].files!;
  const pins = await pinChatFiles(dir, key, cid, files);
  original.action(dir, { type: 'reset', from: cid });
  const current = workspace.state.conversationId;
  expect(current).not.toBe(cid);
  expect(() => original.asset(dir, current, files[0].id)).toThrow();
  const { items } = await send({ type: 'list', scope: 'chat' });
  expect(new Set(items.map(item => item.id))).toEqual(new Set(files.map(asset => asset.id)));
  const restarted = start();
  await restarted.open(dir);
  const [copy] = (await send({ type: 'keep', pin: pins[0] })).items;
  expect((await resolveReferences(dir, key, [copy, pins[1]])).map(f => f.bytes)).toEqual([png, Buffer.from('step 1')]);
  await send({ type: 'remove', pin: copy });
  restarted.action(dir, { type: 'switch-conversation', from: current, id: cid });
  expect((await resolveReferences(dir, key, pins))[0].bytes).toEqual(png);
  expect(adapter.calls).toHaveLength(1);
});
