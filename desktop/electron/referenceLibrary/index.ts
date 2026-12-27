import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { checkFiles } from '../../../src/core/attachments.js';
import { inputKind, validateSelection, type Asset, type Upload } from '../../../src/core/mediaTypes.js';
import type { ReferenceCommand, ReferenceItem, ReferencePin, ReferenceResult } from '../../src/shared/references.js';
import {
  assetOf, byteLimit, catalog, conversations, digest, extension, indexLimit, mib, projectLimit, uuid,
  type Entry, type Stored,
} from './catalog.js';
import { changed, Files, hash, ReferenceError, type FileInfo } from './files.js';

const maxPage = 40;
const pageBudget = 64 * mib;
const skipped = '部分素材无法核对、超过附件限制或暂不支持，已跳过。未修改原文件。';

async function guarded<T>(dir: string, key: string, run: (files: Files) => Promise<T>) {
  try {
    const files = new Files(dir, key);
    const result = await run(files);
    files.check();
    return result;
  } catch (error) {
    // Never forward paths, transcript parse errors or raw system errors to the renderer.
    if (error instanceof ReferenceError) throw error;
    throw changed();
  }
}

function pinOf(raw: ReferencePin): ReferencePin {
  const asset = assetOf(raw);
  if (typeof raw.revision !== 'string' || !digest.test(raw.revision)) throw changed();
  if (raw.scope === 'project' && raw.conversationId === undefined)
    return { ...asset, scope: 'project', revision: raw.revision };
  if (raw.scope !== 'chat' || typeof raw.conversationId !== 'string' || !uuid.test(raw.conversationId))
    throw changed();
  return { ...asset, scope: 'chat', revision: raw.revision, conversationId: raw.conversationId };
}

function checkSelection(assets: Asset[]) {
  try {
    validateSelection(assets, 'chat');
  } catch {
    throw new ReferenceError('每次最多选 5 份素材，单份不超过 20 MB，合计不超过 32 MB，文本合计不超过 48 KB。');
  }
}

type Source = Entry | Omit<Stored, 'revision' | 'digest'>;

function locate(files: Files, entry: Source) {
  const folder = entry.scope === 'project' ? files.library : join(files.paths.media, entry.conversationId);
  const asset = assetOf(entry);
  const file = files.info(join(folder, asset.id));
  if (!file || file.size !== asset.size) throw changed();
  return file;
}

// Bind both identity and content. A chat title change or archiving the chat
// leaves this revision stable. A same-sized rewrite or identical replacement does not.
function describe(files: Files, entry: Source, file: FileInfo, content: string) {
  const asset = assetOf(entry);
  const revision = hash(JSON.stringify([files.key, entry.scope, entry.conversationId, asset,
    file.parent, file.stamp, content]));
  if ('revision' in entry && (entry.revision !== revision || entry.digest !== content)) throw changed();
  const pin: ReferencePin = { ...asset, scope: entry.scope, revision };
  if (entry.scope === 'chat') pin.conversationId = entry.conversationId;
  const item: ReferenceItem = { ...pin, created: entry.created || file.created };
  if (entry.conversation) item.conversation = entry.conversation;
  return { item, pin };
}

async function load(files: Files, entry: Source) {
  const file = locate(files, entry);
  const bytes = await files.read(file, 20 * mib);
  checkFiles([{ name: entry.name, bytes }], 'chat');
  const content = hash(bytes);
  return { file, bytes, content, ...describe(files, entry, file, content) };
}

type Loaded = Awaited<ReturnType<typeof load>>;

function fromEntry(entry: Entry, pin: Asset) {
  if (entry.id !== pin.id || entry.name !== pin.name || entry.size !== pin.size || entry.kind !== pin.kind)
    throw changed();
}

function checkContents(files: Files, loaded: Loaded[]) {
  files.check();
  for (const { file } of loaded) files.verify(file.path, file);
}

async function lookup(files: Files, refs: ReferencePin[]) {
  if (!Array.isArray(refs) || refs.length > 5) throw changed();
  const pins = refs.map(pinOf);
  checkSelection(pins);
  const selected = pins.flatMap(p => p.scope === 'chat' ? [{ conversationId: p.conversationId!, id: p.id }] : []);
  const chats = selected.length ? await conversations(files, selected) : undefined;
  const project = pins.some(p => p.scope === 'project') ? await catalog(files) : undefined;
  const records = new Set<FileInfo>();
  const loaded: Loaded[] = [];
  for (const pin of pins) {
    const entry = pin.scope === 'chat'
      ? chats?.items.find(a => a.conversationId === pin.conversationId && a.id === pin.id)
      : project?.items.find(a => a.id === pin.id);
    if (!entry) throw changed();
    fromEntry(entry, pin);
    if (entry.scope === 'chat' && entry.record) records.add(entry.record);
    const data = await load(files, entry);
    if (data.pin.revision !== pin.revision) throw changed();
    loaded.push(data);
  }
  const validate = () => {
    checkContents(files, loaded);
    if (project) files.verify(files.index, project.index);
    if (chats) files.verify(files.paths.current, chats.active);
    for (const record of records) files.verify(record.path, record);
  };
  validate();
  return { loaded, validate, project };
}

export function resolveReferences(dir: string, projectKey: string, refs: ReferencePin[]): Promise<Upload[]> {
  return guarded(dir, projectKey, async files =>
    (await lookup(files, refs)).loaded.map(({ pin, bytes }) => ({ name: pin.name, bytes })));
}

async function readChatFiles(files: Files, cid: string, raw: Asset[], persisted: boolean) {
  if (typeof cid !== 'string' || !uuid.test(cid) || !Array.isArray(raw) || raw.length > 5) throw changed();
  if (!raw.length) return [];
  const assets = raw.map(assetOf);
  checkSelection(assets);
  const chats = persisted ? await conversations(files, assets.map(({ id }) => ({ conversationId: cid, id }))) : undefined;
  const loaded: Loaded[] = [];
  const records = new Set<FileInfo>();
  for (const asset of assets) {
    if (chats) {
      const entry = chats.items.find(a => a.conversationId === cid && a.id === asset.id);
      if (!entry) throw changed();
      fromEntry(entry, asset);
      if (entry.record) records.add(entry.record);
    }
    loaded.push(await load(files, { ...asset, scope: 'chat', conversationId: cid, created: 0 }));
  }
  checkContents(files, loaded);
  if (chats) files.verify(files.paths.current, chats.active);
  for (const record of records) files.verify(record.path, record);
  return loaded;
}

export function pinChatFiles(dir: string, projectKey: string, conversationId: string, assets: Asset[]) {
  return guarded(dir, projectKey, async files =>
    (await readChatFiles(files, conversationId, assets, true)).map(data => data.pin));
}

/** Main-process only, immediately after storeAsset, before the originating user message
 * is persisted. Normal library reads still require a matching saved message. */
export function sealChatFiles(dir: string, projectKey: string, conversationId: string, assets: Asset[]) {
  return guarded(dir, projectKey, async files =>
    (await readChatFiles(files, conversationId, assets, false)).map(data => data.pin));
}

/** Main-process dispatch only. The host must match the approved message, its
 * original assets and project/channel before calling this. Never expose via IPC.
 * Progress updates may replace the transcript while the approved files are read. */
export function resolveSealedChatFiles(
  dir: string, projectKey: string, cid: string, pins: ReferencePin[],
): Promise<Upload[]> {
  return guarded(dir, projectKey, async files => {
    if (!Array.isArray(pins) || pins.length > 5) throw changed();
    const expected = pins.map(pinOf);
    if (expected.some(pin => pin.scope !== 'chat' || pin.conversationId !== cid)) throw changed();
    const loaded = await readChatFiles(files, cid, expected, false);
    if (loaded.some(({ pin }, index) => pin.revision !== expected[index].revision)) throw changed();
    return loaded.map(({ pin, bytes }) => ({ name: pin.name, bytes }));
  });
}

async function list(files: Files, command: Extract<ReferenceCommand, { type: 'list' }>): Promise<ReferenceResult> {
  const { query = '', offset = 0, scope } = command;
  if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(offset) || offset < 0 ||
      (scope !== 'project' && scope !== 'chat')) throw changed();
  const normalize = (s: string) => s.normalize('NFC').toLowerCase();
  const needle = normalize(query.trim());
  const result = scope === 'chat' ? await conversations(files) : await catalog(files);
  const rows: Entry[] = result.items.filter(row => !needle || normalize(row.name).includes(needle) ||
    (row.conversation && normalize(row.conversation).includes(needle)));
  rows.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  const items: ReferenceItem[] = [];
  let partial = 'incomplete' in result && result.incomplete;
  let budget = pageBudget;
  let i = offset;
  for (; i < rows.length && i - offset < maxPage * 4 && items.length < maxPage; i++) {
    const row = rows[i];
    try {
      // A private copy was already checked and sealed when it was added. For
      // browsing use its saved digest only if the file and directory still
      // match. Every read, dispatch, removal and duplicate check uses load().
      if (row.scope === 'project') {
        items.push(describe(files, row, locate(files, row), row.digest).item);
      } else {
        if (row.size > budget) break;
        budget -= row.size;
        const { item } = await load(files, row);
        if (row.record) files.verify(row.record.path, row.record);
        items.push(item);
      }
    } catch {
      partial = true;
    }
  }
  if ('index' in result) files.verify(files.index, result.index);
  else files.verify(files.paths.current, result.active);
  return { items, ...(partial ? { warning: skipped } : {}), ...(i < rows.length ? { next: i } : {}) };
}

function serialized(files: Files, items: Stored[]) {
  const bytes = Buffer.from(JSON.stringify({ version: 1, projectKey: files.key, items }) + '\n');
  if (bytes.length > indexLimit) throw new ReferenceError('项目素材索引已满，请先移除不再使用的项目素材。');
  return bytes;
}

function uploads(raw: Upload[]) {
  try {
    if (!Array.isArray(raw) || !raw.length || raw.length > 5) throw changed();
    checkFiles(raw, 'chat');
    return raw.map(({ name, bytes }) => ({ name, bytes: Buffer.from(bytes) }));
  } catch {
    throw new ReferenceError('请检查素材名称、格式和大小。每次最多添加 5 份，单份 20 MB，合计 32 MB，文本合计 48 KB。');
  }
}

const format = (extension: string) => extension === '.jpeg' ? '.jpg' : extension;

async function add(files: Files, input: Upload[], validate?: () => void): Promise<ReferenceResult> {
  const { index, items } = await catalog(files);
  const fresh: FileInfo[] = [];
  const saved: ReferenceItem[] = [];
  const checked: FileInfo[] = [];
  let total = items.reduce((n, row) => n + row.size, 0);
  try {
    for (const { name, bytes } of input) {
      const digest = hash(bytes);
      const ext = extension(name);
      // Preserve the original format even when two formats accept the same bytes.
      const old = items.find(row => row.digest === digest && format(extension(row.name)) === format(ext));
      if (old && saved.some(row => row.id === old.id)) continue;
      if (old) {
        const found = await load(files, old);
        if (!found.bytes.equals(bytes)) throw changed();
        checked.push(found.file);
        saved.push(found.item);
        continue;
      }
      total += bytes.length;
      if (items.length >= projectLimit || total > byteLimit)
        throw new ReferenceError('项目素材已达上限（512 份或 512 MB），请先移除不再使用的项目素材。');
      const asset = assetOf({ name, id: randomUUID() + ext, kind: inputKind(name), size: bytes.length });
      files.check();
      files.directory(files.library, true);
      const file = files.create(join(files.library, asset.id), bytes);
      fresh.push(file);
      const entry = { ...asset, scope: 'project' as const, created: Date.now() };
      const result = await load(files, entry);
      if (result.content !== digest || result.file.stamp !== file.stamp) throw changed();
      items.push({ ...entry, digest, revision: result.pin.revision });
      saved.push(result.item);
      checked.push(file);
    }
    const verify = () => {
      validate?.();
      for (const file of checked) files.verify(file.path, file);
    };
    if (fresh.length) await files.publish(index, serialized(files, items), verify);
    else {
      verify();
      files.verify(files.index, index);
    }
    return { items: saved };
  } catch (error) {
    for (const file of fresh) {
      try { files.remove(file); } catch { /* Never delete a replacement or an unverified path. */ }
    }
    throw error;
  }
}

// Serialize mutations only within this project. Once the source has been read,
// revalidate it at the actual publication point as well.
const writing = new Map<string, Promise<void>>();
async function mutate<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = writing.get(key);
  const next = previous ? previous.then(action) : action();
  const end = next.then(() => {}, () => {});
  writing.set(key, end);
  try {
    return await next;
  } finally {
    if (writing.get(key) === end) writing.delete(key);
  }
}

export function referenceLibrary(dir: string, command: ReferenceCommand): Promise<ReferenceResult> {
  return guarded(dir, command?.projectKey, async files => {
    switch (command.type) {
      case 'list':
        return list(files, command);
      case 'read': {
        const { loaded: [data] } = await lookup(files, [command.pin]);
        return { items: [data.item], bytes: data.bytes };
      }
      case 'add': {
        const selected = uploads(command.files);
        return mutate(files.key, () => add(files, selected));
      }
      case 'keep':
      case 'remove': {
        const keep = command.type === 'keep';
        const pin = pinOf(command.pin);
        if (pin.scope !== (keep ? 'chat' : 'project')) throw changed();
        return mutate(files.key, async () => {
          const { loaded: [data], validate, project } = await lookup(files, [pin]);
          if (keep) return add(files, [{ name: data.item.name, bytes: data.bytes }], validate);
          if (!project?.index) throw changed();
          const remaining = project.items.filter(row => row.id !== pin.id);
          await files.publish(project.index, serialized(files, remaining), validate);
          try {
            files.remove(data.file);
          } catch {
            return { items: [], warning: '已移出项目素材列表，但独立副本未能清理。原件未受影响。' };
          }
          return { items: [] };
        });
      }
      default: throw changed();
    }
  });
}
