import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projectKey } from '../src/core/projectIdentity.js';
import { pinChatFiles, referenceLibrary, resolveReferences, resolveSealedChatFiles, sealChatFiles } from '../desktop/electron/referenceLibrary/index.js';
import { Files, type FileInfo } from '../desktop/electron/referenceLibrary/files.js';
import { conversationArchive, saveWorkspace, storeAsset, workspacePaths } from '../desktop/electron/workspaces.js';
import type { ReferencePin } from '../desktop/src/shared/references.js';
import type { WorkspaceState } from '../desktop/src/shared/types.js';
import { tempDir } from './helpers.js';

let base: string, dir: string, key: string, library: string, index: string;
const inject = vi.hoisted(() => ({ afterFlush: undefined as undefined | (() => void) }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, fsyncSync(fd: number) { fs.fsyncSync(fd); inject.afterFlush?.(); } };
});

beforeEach(() => {
  base = tempDir('hub-library-safety-');
  dir = join(base, 'project');
  mkdirSync(dir);
  vi.stubEnv('AGENT_HUB_HOME', join(base, 'home'));
  key = projectKey(dir);
  library = join(workspacePaths(dir).media, 'references');
  index = join(library, 'index.json');
});
afterEach(() => {
  inject.afterFlush = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

const create = async (body = 'data') => (await referenceLibrary(dir, {
  type: 'add', projectKey: key, files: [{ name: 'note.md', bytes: Buffer.from(body) }],
})).items[0];
const read = (pin: ReferencePin) => referenceLibrary(dir, { projectKey: key, type: 'read', pin });
const remove = (pin: ReferencePin) => referenceLibrary(dir, { projectKey: key, type: 'remove', pin });
const list = (scope: 'project' | 'chat') => referenceLibrary(dir, { projectKey: key, type: 'list', scope });

function chatFile() {
  const state: WorkspaceState = {
    path: dir, conversationId: randomUUID(), messages: [], liveTasks: [], runWarnings: [], runId: null,
    runMode: null, meetingEnabled: false, totalCostUsd: 0, phase: '', revision: 1, activity: 'idle', permissionMode: 'ask',
  };
  const asset = storeAsset(state, Buffer.from('chat'), 'note.md', 'text');
  state.messages.push({ id: 'user', role: 'user', content: 'Title', files: [asset], timestamp: new Date().toISOString() });
  const folder = join(workspacePaths(dir).media, state.conversationId);
  return { state, asset, folder, path: join(folder, asset.id) };
}

it('rejects fabricated names, sizes, types, owners and handles, including a changed pin in a group', async () => {
  const trusted = await create();
  const before = readFileSync(index);
  for (const field of [
    { name: 'fake.md' }, { name: '../evil.md' }, { size: 40 }, { size: NaN }, { kind: 'image' },
    { id: '../index.json' }, { id: randomUUID() + '.md' }, { id: trusted.id + '/x' }, { revision: 'f'.repeat(64) },
    { scope: 'chat', conversationId: randomUUID() }, { conversationId: randomUUID() },
  ]) {
    const tampered = { ...trusted, ...field } as ReferencePin;
    await expect(resolveReferences(dir, key, [trusted, tampered])).rejects.toThrow();
    await expect(read(tampered)).rejects.toThrow();
    await expect(remove(tampered)).rejects.toThrow();
  }
  expect(readFileSync(index)).toEqual(before);
  expect((await read(trusted)).bytes?.toString()).toBe('data');
});

it.each(['rewrite', 'identical copy', 'move parent', 'hard link'] as const)(
  'invalidates a published pin after a %s and refuses to remove the new file', async kind => {
    const trusted = await create();
    const path = join(library, trusted.id);
    const before = readFileSync(index);
    if (kind === 'rewrite') writeFileSync(path, 'swap');
    if (kind === 'identical copy') {
      renameSync(path, join(base, 'old'));
      writeFileSync(path, 'data');
    }
    if (kind === 'move parent') {
      const former = join(base, 'previous');
      renameSync(library, former);
      mkdirSync(library);
      for (const name of readdirSync(former)) renameSync(join(former, name), join(library, name));
    }
    if (kind === 'hard link') linkSync(path, join(base, 'extra'));
    await expect(read(trusted)).rejects.toThrow();
    await expect(remove(trusted)).rejects.toThrow();
    await expect(create()).rejects.toThrow();
    expect(await list('project')).toMatchObject({ items: [], warning: expect.any(String) });
    expect(readFileSync(index)).toEqual(before);
    expect(readFileSync(path, 'utf8')).toBe(kind === 'rewrite' ? 'swap' : 'data');
  });

it.each(['workspaces', 'media', 'library'] as const)('rejects a symlinked %s before reading or publishing', async kind => {
  const pin = await create();
  const target = kind === 'workspaces' ? join(base, 'home', 'workspaces')
    : kind === 'media' ? workspacePaths(dir).media : library;
  const previous = join(base, 'detached');
  renameSync(target, previous);
  symlinkSync(previous, target, 'junction');
  const saved = readdirSync(library);
  await expect(create('something new')).rejects.toThrow();
  await expect(read(pin)).rejects.toThrow();
  await expect(remove(pin)).rejects.toThrow();
  expect(readdirSync(library)).toEqual(saved);
});

it('does not accept an alias of a conversation folder, even when it points at matching original bytes', async () => {
  const { state, asset, folder } = chatFile();
  saveWorkspace(dir, state);
  const old = await pinChatFiles(dir, key, state.conversationId, [asset]);
  const other = join(base, 'other');
  renameSync(folder, other);
  symlinkSync(other, folder, 'junction');
  await expect(resolveReferences(dir, key, old)).rejects.toThrow();
  await expect(sealChatFiles(dir, key, state.conversationId, [asset])).rejects.toThrow();
  expect((await list('chat')).items).toEqual([]);
  expect(readFileSync(join(other, asset.id), 'utf8')).toBe('chat');
});

it('does not accept links to an index, a chat attachment or the message transcript', async () => {
  const project = await create();
  linkSync(index, join(base, 'extra'));
  await expect(remove(project)).rejects.toThrow();
  await expect(create('unknown')).rejects.toThrow();
  const { state, asset, path } = chatFile();
  saveWorkspace(dir, state);
  const pins = await pinChatFiles(dir, key, state.conversationId, [asset]);
  linkSync(path, join(base, 'copy'));
  await expect(resolveReferences(dir, key, pins)).rejects.toThrow();
  await expect(sealChatFiles(dir, key, state.conversationId, [asset])).rejects.toThrow();
  linkSync(workspacePaths(dir).current, join(base, 'copy.json'));
  await expect(list('chat')).rejects.toThrow();
  expect(readFileSync(path, 'utf8')).toBe('chat');
});

it('refuses a corrupt or foreign library index and leaves it intact', async () => {
  const pin = await create();
  const original = JSON.parse(readFileSync(index, 'utf8'));
  for (const raw of ['{ "file": "secret"', JSON.stringify({ ...original, projectKey: 'x'.repeat(64) }),
    JSON.stringify({ ...original, items: [{ ...pin, id: '../original.txt' }] })]) {
    writeFileSync(index, raw);
    await expect(read(pin)).rejects.toThrow('索引');
    await expect(create('blocked')).rejects.toThrow('索引');
    expect(readFileSync(index, 'utf8')).toBe(raw);
    expect(readFileSync(join(library, pin.id), 'utf8')).toBe('data');
  }
});

it('rejects a malformed active ID instead of silently reviving an obsolete archive', async () => {
  const { state, asset } = chatFile();
  conversationArchive(dir).write(state);
  const pins = await pinChatFiles(dir, key, state.conversationId, [asset]);
  writeFileSync(workspacePaths(dir).current, JSON.stringify({ ...state, messages: [], conversationId: [state.conversationId] }));
  await expect(resolveReferences(dir, key, pins)).rejects.toThrow();
});

it('skips a mismatched or corrupt archive without hiding valid records or revealing raw parse errors', async () => {
  const { state, asset } = chatFile();
  conversationArchive(dir).write(state);
  const folder = workspacePaths(dir).archive;
  writeFileSync(join(folder, randomUUID() + '.json'), JSON.stringify(state));
  writeFileSync(join(folder, randomUUID() + '.json'), 'private parse contents');
  const result = await list('chat');
  expect(result.items.map(i => i.id)).toEqual([asset.id]);
  expect(result.warning).toBeTruthy();
  expect(JSON.stringify(result)).not.toContain('private parse contents');
});

it('rechecks every file after a later read, not just the final entry in a batch', async () => {
  const original = await create('one');
  const other = await create('two');
  const read = Files.prototype.read;
  vi.spyOn(Files.prototype, 'read').mockImplementation(async function (this: Files, info: FileInfo, size: number) {
    const bytes = await read.call(this, info, size);
    if (info.path.endsWith(other.id)) writeFileSync(join(library, original.id), 'new');
    return bytes;
  });
  await expect(resolveReferences(dir, key, [original, other])).rejects.toThrow();
});

it('does not save an uncommitted batch when the source chat is removed during publication', async () => {
  const { state, asset } = chatFile();
  saveWorkspace(dir, state);
  const [pin] = await pinChatFiles(dir, key, state.conversationId, [asset]);
  inject.afterFlush = () => {
    inject.afterFlush = undefined;
    saveWorkspace(dir, { ...state, messages: [] });
  };
  await expect(referenceLibrary(dir, { projectKey: key, type: 'keep', pin })).rejects.toThrow();
  expect(readdirSync(library)).toEqual([]);
  expect(existsSync(join(workspacePaths(dir).media, state.conversationId, asset.id))).toBe(true);
});

it('keeps an externally modified index and does not publish new files when a second writer intervenes', async () => {
  const first = await create('one');
  const raw = readFileSync(index, 'utf8') + ' ';
  inject.afterFlush = () => {
    inject.afterFlush = undefined;
    writeFileSync(index, raw);
  };
  await expect(create('two')).rejects.toThrow();
  expect(readFileSync(index, 'utf8')).toBe(raw);
  expect(readdirSync(library).sort()).toEqual([first.id, 'index.json'].sort());
});

it('rejects same-sized staged changes and preserves previous documents after a flush error', async () => {
  const first = await create();
  const before = readFileSync(index);
  inject.afterFlush = () => {
    const path = readdirSync(library).find(name => name.endsWith('.md') && name !== first.id)!;
    writeFileSync(join(library, path), 'swap');
  };
  await expect(create('next')).rejects.toThrow();
  inject.afterFlush = () => { throw new Error('private system error at ' + dir); };
  await expect(create('last')).rejects.toThrow('刷新');
  expect(readFileSync(index)).toEqual(before);
  expect(readdirSync(library).sort()).toEqual([first.id, 'index.json'].sort());
});

it('reads only the approved originals while workspace progress replaces the saved transcript', async () => {
  const { state, asset, path } = chatFile();
  const second = storeAsset(state, Buffer.from('more'), 'more.md', 'text');
  state.messages[0].files!.push(second);
  const pins = await sealChatFiles(dir, key, state.conversationId, [asset, second]);
  saveWorkspace(dir, state);
  const original = Files.prototype.read;
  let revision = 0;
  const reads = vi.spyOn(Files.prototype, 'read').mockImplementation(async function (this: Files, info, size) {
    const bytes = await original.call(this, info, size);
    if (info.path === path) saveWorkspace(dir, { ...state, runWarnings: ['progress ' + ++revision] });
    return bytes;
  });
  // The general library must keep requiring the exact active transcript.
  await expect(resolveReferences(dir, key, pins)).rejects.toThrow();
  reads.mockClear();
  const uploads = await resolveSealedChatFiles(dir, key, state.conversationId, pins);
  expect(revision).toBe(2);
  expect(uploads.map(f => f.bytes.toString())).toEqual(['chat', 'more']);
  expect(reads.mock.calls.map(([file]) => file.path)).toEqual([path, join(workspacePaths(dir).media, state.conversationId, second.id)]);
  saveWorkspace(dir, { ...state, messages: [] });
  await expect(read(pins[0])).rejects.toThrow();
  await expect(resolveReferences(dir, key, pins)).rejects.toThrow();
});

it('does not dispatch a project copy, cross-conversation group, wrong project or forged chat handle', async () => {
  const { state, asset } = chatFile();
  const foreign = chatFile();
  const [pin] = await sealChatFiles(dir, key, state.conversationId, [asset]);
  const [other] = await sealChatFiles(dir, key, foreign.state.conversationId, [foreign.asset]);
  const project = await create();
  const take = (refs: ReferencePin[]) => resolveSealedChatFiles(dir, key, state.conversationId, refs);
  for (const bad of [project, other, { ...other, conversationId: state.conversationId },
    { ...pin, revision: 'a'.repeat(64) }, { ...pin, id: '../' + pin.id }, { ...pin, name: 'fake.md' },
    { ...pin, size: 4.5 }, { ...pin, size: 45 }, { ...pin, kind: 'audio' as const }]) {
    await expect(take([pin, bad])).rejects.toThrow();
  }
  await expect(take(Array(6).fill(pin))).rejects.toThrow();
  await expect(resolveSealedChatFiles(dir, projectKey(base), state.conversationId, [pin])).rejects.toThrow();
  await expect(resolveSealedChatFiles(dir, key, '../', [])).rejects.toThrow();
});

it.each(['linked', 'replaced', 'rewritten'] as const)(
  'refuses %s originals even when dispatch is independent of transcript changes', async action => {
    const { state, asset, path } = chatFile();
    const pins = await sealChatFiles(dir, key, state.conversationId, [asset]);
    if (action === 'linked') linkSync(path, join(base, 'other'));
    if (action === 'replaced') {
      renameSync(path, join(base, 'old'));
      writeFileSync(path, 'chat');
    }
    if (action === 'rewritten') writeFileSync(path, 'swap');
    await expect(resolveSealedChatFiles(dir, key, state.conversationId, pins)).rejects.toThrow();
  });
