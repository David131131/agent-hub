import { opendirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { EditorEntry, EditorListing, EditorQuery } from '../../src/shared/editor.js';
import { child, directory, editorFailure, fail, identity, legalPart, maxDepth, maxPath } from './paths.js';

const page = 100;
const scanLimit = 10000;
const directoryLimit = 512;
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const fold = (text: string) => text.normalize('NFC').toLowerCase();

export function listEditorFiles(root: string, query: EditorQuery): Promise<EditorListing> {
  return scan(root, query);
}
export function indexForSearch(root: string, signal: AbortSignal) {
  return scan(root, {}, signal);
}
async function scan(root: string, query: EditorQuery, full?: AbortSignal): Promise<EditorListing> {
  const { folder = '', search = '', offset = 0 } = query;
  if (typeof search !== 'string' || search.length > maxPath || !Number.isSafeInteger(offset) || offset < 0)
    fail('restricted');
  const needle = fold(search);
  const start = directory(root, folder);
  const queue = [{ path: folder, key: start.key, depth: folder ? folder.split('/').length : 0 }];
  const found: EditorEntry[] = [];
  let truncated = false;
  let examined = 0;
  // Count even excluded entries. A page is a slice of a bounded, sorted scan, never a recursive readdir.
  for (let i = 0; i < queue.length && examined < scanLimit; i++) {
    if (full?.aborted) fail('stale');
    const item = queue[i];
    if (i && i % 16 === 0) await setImmediate();
    try {
      const dir = directory(root, item.path);
      if (dir.key !== item.key) fail('stale');
      const stream = opendirSync(dir.full);
      try {
        for (let entry = stream.readSync(); entry; entry = stream.readSync()) {
          if (examined >= scanLimit) {
            truncated = true;
            break;
          }
          if (++examined % 128 === 0) {
            await setImmediate();
            if (full?.aborted) fail('stale');
            if (directory(root, item.path).key !== dir.key) fail('stale');
          }
          if (!legalPart(entry.name) || entry.isSymbolicLink()) continue;
          const path = item.path ? item.path + '/' + entry.name : entry.name;
          if (path.length > maxPath || item.depth >= maxDepth) {
            truncated = true;
            continue;
          }
          if (needle && entry.isFile() && !fold(path).includes(needle)) continue;
          let stats;
          try {
            stats = child(join(dir.full, entry.name), dir.stats.dev);
          } catch (error) {
            const reason = editorFailure(error);
            if (reason === 'restricted' || reason === 'missing' || reason === 'permissions') continue;
            throw error;
          }
          if (!stats) continue;
          if ((full || needle) && stats.isDirectory()) {
            if (queue.length < directoryLimit)
              queue.push({ path, key: dir.key + '/' + identity(stats), depth: item.depth + 1 });
            else truncated = true;
          } else if (!needle || fold(path).includes(needle)) {
            found.push({ path, kind: stats.isDirectory() ? 'folder' : 'file' });
          }
        }
      } finally {
        stream.closeSync();
      }
      if (directory(root, item.path).key !== dir.key) fail('stale');
    } catch (error) {
      const reason = editorFailure(error);
      if (!i || (reason !== 'missing' && reason !== 'permissions')) throw error;
      truncated = true;
    }
    if (examined >= scanLimit && i + 1 < queue.length) truncated = true;
  }
  if (directory(root, folder).key !== start.key) fail('stale');
  found.sort((a, b) =>
    a.kind === b.kind
      ? collator.compare(a.path, b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
      : a.kind === 'folder'
        ? -1
        : 1,
  );
  if (full) return { entries: found, truncated };
  const result: EditorListing = { entries: found.slice(offset, offset + page) };
  if (offset + page < found.length) result.nextOffset = offset + page;
  if (truncated) result.truncated = true;
  return result;
}
