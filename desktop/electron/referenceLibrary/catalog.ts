import { opendir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { inputKind, validateSelection, type Asset } from '../../../src/core/mediaTypes.js';
import { conversationTitle } from '../../src/shared/conversations.js';
import type { ReferenceItem } from '../../src/shared/references.js';
import { parseConversation } from '../workspaces.js';
import { changed, type FileInfo, type Files, ReferenceError } from './files.js';

export const mib = 1024 * 1024;
export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const digest = /^[a-f0-9]{64}$/;
const maxConversations = 512;
const maxItems = 5000;
const maxTranscript = 16 * mib;
const totalTranscripts = 64 * mib;
export const indexLimit = mib;
export const projectLimit = 512;
export const byteLimit = 512 * mib;

export function extension(name: string) {
  if (typeof name !== 'string' || name.length > 255 || /[\x7f\u202a-\u202e\u2066-\u2069]/.test(name) ||
      Buffer.from(name).toString() !== name) throw changed();
  return extname(name).toLowerCase();
}

// Asset display names and sources never become filesystem paths. Emit only
// fields needed for selection, not arbitrary metadata from a transcript.
export function assetOf(a: Asset): Asset {
  if (!a || typeof a.id !== 'string' || a.id.length > 45 || !uuid.test(a.id.slice(0, 36)) ||
      a.id.slice(36) !== extension(a.name) || !Number.isSafeInteger(a.size)) throw changed();
  if (a.kind !== inputKind(a.name)) throw changed();
  validateSelection([a], 'chat');
  return { id: a.id, name: a.name, kind: a.kind, size: a.size };
}

export interface Stored extends ReferenceItem {
  scope: 'project';
  digest: string;
}

export interface ChatItem extends Omit<ReferenceItem, 'revision'> {
  scope: 'chat';
  conversationId: string;
  record?: FileInfo;
}

export type Entry = Stored | ChatItem;

function parseIndex(raw: Buffer, key: string): Stored[] {
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (data?.version !== 1 || data.projectKey !== key || !Array.isArray(data.items) ||
        data.items.length > projectLimit) throw changed();
    const ids = new Set<string>();
    let bytes = 0;
    return data.items.map((item: Stored) => {
      const asset = assetOf(item);
      bytes += asset.size;
      if (ids.has(asset.id) || item.scope !== 'project' || item.conversationId !== undefined ||
          typeof item.digest !== 'string' || !digest.test(item.digest) ||
          typeof item.revision !== 'string' || !digest.test(item.revision) ||
          !Number.isSafeInteger(item.created) || item.created < 0 || bytes > byteLimit) throw changed();
      ids.add(asset.id);
      return { ...asset, scope: 'project', created: item.created, revision: item.revision, digest: item.digest };
    });
  } catch {
    throw new ReferenceError('项目素材索引损坏，已保留原文件。');
  }
}

export async function catalog(files: Files) {
  const index = files.info(files.index);
  const items = index ? parseIndex(await files.read(index, indexLimit), files.key) : [];
  return { index, items };
}

async function historyIds(files: Files, warn: () => void) {
  const folder = files.directory(files.paths.archive);
  if (!folder) return [];
  const ids: string[] = [];
  let scanned = 0;
  for await (const entry of await opendir(folder.full)) {
    if (++scanned > maxConversations) {
      warn();
      break;
    }
    if (!entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    if (uuid.test(id) && entry.isFile()) ids.push(id);
    else warn();
  }
  if (files.directory(files.paths.archive)?.id !== folder.id) throw changed();
  return ids;
}

// Direct pin lookups read the current record and at most the selected archive
// IDs. The active record always shadows an older archive of the same chat.
export async function conversations(files: Files, selected?: { conversationId: string; id: string }[]) {
  const items: ChatItem[] = [];
  let incomplete = false;
  const warn = () => { incomplete = true; };
  let budget = totalTranscripts;
  let remaining = maxItems;
  let active: FileInfo | undefined;
  const read = async (record: FileInfo, id?: string) => {
    if (record.size > maxTranscript || record.size > budget) throw changed();
    budget -= record.size;
    const raw = await files.read(record, maxTranscript);
    const chat = parseConversation(new TextDecoder('utf-8', { fatal: true }).decode(raw), id, !id);
    const cid = chat.conversationId;
    if (cid === undefined) return; // Legacy, before assets were stored per conversation.
    if (typeof cid !== 'string' || !uuid.test(cid)) throw changed();
    const wanted = selected && new Set(selected.filter(a => a.conversationId === cid).map(a => a.id));
    if (wanted && !wanted.size) return cid;
    const title = conversationTitle(chat).slice(0, 120);
    const seen = new Map<string, ChatItem | null>();
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      const m = chat.messages[i];
      if (m.files !== undefined && (!Array.isArray(m.files) || m.files.length > 5)) {
        warn();
        continue;
      }
      const added = m.artifact ? [m.artifact, ...(m.files ?? [])] : (m.files ?? []);
      if (!added.length) continue;
      const time = Date.parse(m.timestamp);
      for (const value of added) {
        if (wanted && !wanted.has(value?.id)) continue;
        if (!wanted && --remaining < 0) {
          warn();
          break;
        }
        try {
          const asset = assetOf(value);
          const previous = seen.get(asset.id);
          if (previous !== undefined) {
            if (previous?.name !== asset.name || previous.size !== asset.size || previous.kind !== asset.kind) {
              seen.set(asset.id, null);
              warn();
            }
            continue;
          }
          seen.set(asset.id, { ...asset, scope: 'chat', conversationId: cid, conversation: title,
            created: Number.isFinite(time) ? time : 0, record });
        } catch {
          warn();
        }
      }
      if (remaining < 0) break;
    }
    for (const asset of seen.values()) if (asset) items.push(asset);
    return cid;
  };
  let currentId: string | undefined;
  try {
    active = files.info(files.paths.current);
    if (active) currentId = await read(active);
  } catch {
    // A damaged active record cannot establish which archive is stale.
    throw new ReferenceError('当前对话记录无法核对，已保留原文件。');
  }
  const ids = selected ? new Set(selected.map(a => a.conversationId)) : await historyIds(files, warn);
  for (const id of ids) {
    if (id === currentId) continue;
    if (!uuid.test(id)) throw changed();
    if (remaining <= 0 || budget <= 0) {
      warn();
      break;
    }
    try {
      const record = files.info(join(files.paths.archive, id + '.json'));
      if (!record) throw changed();
      await read(record, id);
    } catch {
      if (selected) throw changed();
      warn();
    }
  }
  return { items, incomplete, active };
}
