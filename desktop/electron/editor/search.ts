import { setImmediate } from 'node:timers/promises';
import type { ContentQuery, ContentResults } from '../../src/shared/editor.js';
import { snapshot } from './content.js';
import { indexForSearch } from './listing.js';
import { fail, target } from './paths.js';

const maxBytes = 24 * 1024 * 1024;
const maxHits = 300;
const maxFiles = 3000;
const searches = new Map<string, AbortController>();

// A literal query only. Word boundaries include Unicode identifiers. Locate the
// line lazily to keep minified files and files with many empty lines inexpensive.
export async function searchContent(root: string, query: ContentQuery): Promise<ContentResults> {
  const re = textPattern(query);
  const request = new AbortController();
  searches.get(root)?.abort();
  searches.set(root, request);
  const { signal } = request;
  try {
    const index = await indexForSearch(root, signal);
    const result: ContentResults = { matches: [], files: 0, truncated: !!index.truncated };
    let bytes = 0,
      scanned = 0,
      tick = performance.now();
    for (const { path } of index.entries) {
      if (performance.now() - tick > 6) {
        await setImmediate();
        tick = performance.now();
      }
      if (signal.aborted) fail('stale');
      if (++scanned > maxFiles) {
        result.truncated = true;
        break;
      }
      let text: string;
      try {
        const file = target(root, path);
        if (!file.stats || file.stats.size > 1024n * 1024n) continue;
        bytes += Number(file.stats.size);
        if (bytes > maxBytes) {
          result.truncated = true;
          break;
        }
        text = snapshot(root, file).text;
      } catch {
        continue;
      } // Same exclusions as an explicit editor read.
      result.files++;
      if (appendMatches(result.matches, path, text, re)) {
        result.truncated = true;
        break;
      }
    }
    return result;
  } finally {
    if (searches.get(root) === request) searches.delete(root);
  }
}

export function textPattern(query: ContentQuery) {
  if (!query.text || query.text.length > 160 || /[\0\r\n]/.test(query.text)) fail('restricted');
  const escaped = query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = '[\\p{L}\\p{M}\\p{N}_$]';
  return new RegExp(
    query.wholeWord ? '(?<!' + word + ')' + escaped + '(?!' + word + ')' : escaped,
    query.matchCase ? 'gu' : 'giu',
  );
}

export function appendMatches(matches: ContentResults['matches'], path: string, text: string, re: RegExp) {
  let line = 1,
    start = 0;
  re.lastIndex = 0;
  for (let hit; (hit = re.exec(text));) {
    let nl = text.indexOf('\n', start);
    while (nl >= 0 && nl < hit.index) {
      line++;
      start = nl + 1;
      nl = text.indexOf('\n', start);
    }
    const left = Math.max(start, hit.index - 64);
    const right = Math.min(nl === -1 ? text.length : nl, re.lastIndex + 100);
    matches.push({
      path,
      line,
      column: hit.index - start + 1,
      length: hit[0].length,
      excerpt: text.slice(left, right),
      offset: hit.index - left,
    });
    if (matches.length === maxHits) return true;
  }
  return false;
}
