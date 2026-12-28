import ignore from 'ignore';
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { opendirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { bytesFor } from './content.js';
import { child, directory, editorFailure, fail, legalPart, maxDepth, maxPath, stamp } from './paths.js';
import type { NameRow } from './cache.js';

type Dir = ReturnType<typeof directory>;
type IgnoreScope = { start: number; matcher: ReturnType<typeof ignore> };
export type Rules = { id: string; scopes: IgnoreScope[] };
export const rootRules: Rules = { id: 'v1', scopes: [] };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byName = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
export const relative = (folder: string, name: string) => (folder ? folder + '/' + name : name);

// Do not use a shell or read global Git configuration, attributes or filters.
// A nested .gitignore has precedence inside its own reachable subtree.
export function localRules(parent: Rules, dir: Dir, folder: string): Rules {
  const full = join(dir.full, '.gitignore');
  const stats = child(full, dir.stats.dev);
  if (!stats) return parent;
  if (!stats.isFile() || stats.size > 131072n) fail('restricted');
  const bytes = bytesFor({ full, stats });
  if (!isUtf8(bytes)) fail('restricted');
  const patterns = bytes
    .toString('utf8')
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .filter((s) => s.length && s[0] !== '#');
  if (!patterns.length) return parent;
  if (patterns.length > 2048 || patterns.some((p) => p.length > 1024 || (p.match(/\*/g)?.length ?? 0) > 32))
    fail('restricted');
  const matcher = ignore({ ignorecase: process.platform === 'win32' || process.platform === 'darwin' }).add(patterns);
  return {
    id: digest(parent.id + '\0' + folder + '\0' + stamp(stats)),
    scopes: [...parent.scopes, { start: folder ? folder.length + 1 : 0, matcher }],
  };
}
export function ignored(rules: Rules, path: string, folder: boolean) {
  const target = path + (folder ? '/' : '');
  for (let i = rules.scopes.length - 1; i >= 0; i--) {
    const { matcher, start } = rules.scopes[i];
    const r = matcher.test(target.slice(start));
    if (r.ignored || r.unignored) return r.ignored;
  }
  return false;
}
export function inheritedRules(root: string, folder: string): Rules {
  const parts = folder ? folder.split('/') : [];
  let path = '',
    rules = rootRules;
  for (const part of parts) {
    rules = localRules(rules, directory(root, path), path);
    path = relative(path, part);
    if (ignored(rules, path, true)) fail('restricted');
  }
  return rules;
}
export function guard(signal: AbortSignal) {
  if (signal.aborted) fail('stale');
}
export function sameDirectory(root: string, path: string, dir: Dir) {
  const fresh = directory(root, path);
  if (fresh.key !== dir.key) fail('stale');
  return stamp(fresh.stats) === stamp(dir.stats);
}
export const limits = { entries: 200_000, directories: 12_000, bytes: 256 * 1024 * 1024, pathChars: 20_000_000 };
export function rowStamp(dir: Dir, rules: Rules) {
  return digest(stamp(dir.stats) + '\0' + dir.key + '\0' + rules.id);
}

export async function scanNames(
  root: string,
  folder: string,
  dir: Dir,
  rules: Rules,
  remaining: number,
  signal: AbortSignal,
  prev?: NameRow,
) {
  const signature = rowStamp(dir, rules);
  const nested = folder ? folder.split('/').length : 0;
  const result: NameRow = { stamp: signature, count: 0, dirs: [], files: [] };
  const accept = (name: string, isDir: boolean) => {
    if (!legalPart(name)) return;
    const path = relative(folder, name);
    if (path.length > maxPath || nested >= maxDepth) {
      limited = true;
      return;
    }
    if (!ignored(rules, path, isDir)) (isDir ? result.dirs : result.files).push(name);
  };
  let limited = false;
  if (prev?.stamp === signature && prev.count <= remaining) {
    // Never trust names off disk, even for a hit with the expected stamp.
    result.count = prev.count;
    for (const name of prev.files) accept(name, false);
    for (const name of prev.dirs) accept(name, true);
    return { row: result, limited, cached: true };
  }
  const stream = opendirSync(dir.full, { bufferSize: 256 });
  try {
    for (let e = stream.readSync(); e; e = stream.readSync()) {
      if (result.count >= remaining) {
        limited = true;
        break;
      }
      if (++result.count % 512 === 0) {
        await setImmediate();
        guard(signal);
        if (!sameDirectory(root, folder, dir)) limited = true;
      }
      if (e.isFile() || e.isDirectory()) accept(e.name, e.isDirectory());
    }
  } catch (error) {
    if (editorFailure(error) === 'stale') throw error;
    limited = true;
  } finally {
    stream.closeSync();
  }
  if (!sameDirectory(root, folder, dir)) limited = true;
  result.files.sort(byName);
  result.dirs.sort(byName);
  return { row: result, limited, cached: false };
}
