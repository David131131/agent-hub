import { watch, type FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { ContentQuery, ContentResults, EditorEntry, EditorListing, EditorQuery } from '../../src/shared/editor.js';
import type { PerformanceMode } from '../../src/shared/scale.js';
import { bytesFor, searchText, snapshot } from './content.js';
import { readNames, writeNames, type CacheLocation, type NameRow } from './cache.js';
import { appendMatches, textPattern } from './search.js';
import { child, directory, editorFailure, fail, legalPart, maxPath, target } from './paths.js';
import {
  guard,
  inheritedRules,
  ignored,
  limits,
  localRules,
  relative,
  rootRules,
  scanNames,
  type Rules,
} from './rules.js';

interface Plan {
  folder: string;
  key: string;
  files: { path: string; folded: string }[];
}
interface Index {
  groups: Plan[];
  limited: boolean;
  at: number;
}
const fold = (s: string) => s.normalize('NFC').toLowerCase();
const budget = { economy: 16, auto: 64, performance: 112 };
const empty = () => ({ limited: false });
const errorFor = (error: unknown) => {
  const reason = editorFailure(error);
  if (reason === 'stale') throw error;
  return reason;
};
const excluded = (path: string) => path.split('/').some((v) => v !== '.gitignore' && !legalPart(v));

// One worker owns its bounded hot set. Search never trusts the cache for positive
// results: each excerpt is derived from a fresh, fully checked editor snapshot.
export class ProjectFiles {
  private top: string;
  private rows?: Map<string, NameRow>;
  private tree?: Index;
  private texts = new Map<string, { text: string; size: number; cost: number }>();
  private used = 0;
  private generation = 0;
  private watcher?: FSWatcher;
  private readonly ceiling: number;
  private refreshed = 0;
  constructor(
    private readonly root: string,
    mode: PerformanceMode = 'auto',
    private cache?: CacheLocation,
    observe = true,
  ) {
    this.top = directory(root, '').key;
    this.ceiling = budget[mode] * 1024 * 1024;
    // Recursive fs.watch uses a native subscription on these platforms.
    // A missing/lost watcher falls back to validating each directory and re-reading files.
    if (observe && (process.platform === 'darwin' || process.platform === 'win32')) {
      try {
        const watcher = (this.watcher = watch(root, { recursive: true, persistent: false }, (event, file) => {
          const path = file?.split(sep).join('/');
          if (path && excluded(path)) return;
          this.changed(path, event === 'change');
        }));
        watcher.on('error', () => {
          this.dispose();
        });
      } catch {
        this.watcher = undefined;
      }
    }
  }
  get bytes() {
    return this.used;
  }
  get directories() {
    return this.rows?.size ?? 0;
  }
  get reused() {
    return this.refreshed;
  }
  dispose() {
    this.watcher?.close();
    this.watcher = undefined;
    this.changed();
    this.rows = undefined;
  }
  changed(path?: string, contentOnly = false) {
    this.generation++;
    if (!path || path.endsWith('.gitignore') || !path.split('/').every(legalPart)) {
      this.tree = undefined;
      this.texts.clear();
      this.used = 0;
      return;
    }
    // Saving an existing file invalidates just that text. Creation, removal or
    // directory moves also invalidate the corresponding name rows via stamp.
    const existed = this.forget(path);
    if (contentOnly && existed) return;
    this.tree = undefined;
    if (this.rows?.has(path)) {
      for (const file of this.texts.keys()) if (file.startsWith(path + '/')) this.forget(file);
    }
  }
  private forget(path: string) {
    const entry = this.texts.get(path);
    if (!entry) return false;
    this.used -= entry.cost;
    this.texts.delete(path);
    return true;
  }
  private remember(path: string, text: string, size: number) {
    if (!this.watcher) return;
    this.forget(path);
    const cost = 96 + size + (text.length !== size ? text.length : 0);
    if (this.used + cost > this.ceiling) return;
    this.texts.set(path, { text, size, cost });
    this.used += cost;
  }
  private check(signal: AbortSignal) {
    guard(signal);
    if (directory(this.root, '').key !== this.top) fail('stale');
  }
  // Validate the full ancestor chain, including any changed ignore rules, before
  // displaying names or source lines. Never expose entries just because a previous
  // scan saw them. Do not resolve outside the project for linked directories.
  private verify(path: string, folder: boolean, checks: Map<string, Rules>) {
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    let rules = checks.get(parent);
    if (!rules) {
      rules = localRules(inheritedRules(this.root, parent), directory(this.root, parent), parent);
      checks.set(parent, rules);
    }
    if (ignored(rules, path, folder)) fail('restricted');
    if (folder) directory(this.root, path);
    else return target(this.root, path);
  }
  private async *walk(signal: AbortSignal, state: { limited: boolean }): AsyncGenerator<Plan> {
    this.check(signal);
    if (this.tree && this.watcher && performance.now() - this.tree.at < 30_000) {
      state.limited = this.tree.limited;
      yield* this.tree.groups;
      return;
    }
    // Periodically reconcile even healthy watchers, including any coalesced
    // or dropped events. A cached snapshot never outlives its directory stamp.
    if (this.tree) {
      this.texts.clear();
      this.used = 0;
    }
    const generation = this.generation;
    const old = this.rows ?? (this.cache ? readNames(this.cache) : undefined);
    const rows = new Map<string, NameRow>();
    const groups: Plan[] = [];
    const queue: { folder: string; parent: Rules }[] = [{ folder: '', parent: rootRules }];
    let remaining = limits.entries,
      chars = 0,
      reused = 0,
      tick = performance.now();
    for (let i = 0; i < queue.length; i++) {
      if (performance.now() - tick > 8) {
        await setImmediate();
        tick = performance.now();
      }
      guard(signal);
      if (remaining <= 0 || chars >= limits.pathChars) {
        state.limited = true;
        break;
      }
      const { folder, parent } = queue[i];
      let dir, rules, scanned;
      try {
        dir = directory(this.root, folder);
        rules = localRules(parent, dir, folder);
        scanned = await scanNames(this.root, folder, dir, rules, remaining, signal, old?.get(folder));
      } catch (error) {
        if (!i) throw error;
        errorFor(error);
        state.limited = true;
        continue;
      }
      const { row, limited, cached } = scanned;
      if (cached) reused++;
      remaining -= row.count;
      state.limited ||= limited;
      rows.set(folder, row);
      for (const name of row.dirs) {
        if (queue.length >= limits.directories) {
          state.limited = true;
          break;
        }
        queue.push({ folder: relative(folder, name), parent: rules });
      }
      const files: Plan['files'] = [];
      for (const name of row.files) {
        const path = relative(folder, name);
        if ((chars += path.length) > limits.pathChars) {
          state.limited = true;
          break;
        }
        files.push({ path, folded: fold(path) });
      }
      const group = { folder, key: dir.key, files };
      groups.push(group);
      yield group;
    }
    this.check(signal);
    if (generation !== this.generation) {
      state.limited = true;
      return;
    }
    this.tree = { groups, limited: state.limited, at: performance.now() };
    this.refreshed = reused;
    this.rows = rows;
    if (this.cache && !state.limited && (reused !== rows.size || old?.size !== rows.size)) writeNames(this.cache, rows);
  }
  async list(query: EditorQuery, signal: AbortSignal): Promise<EditorListing> {
    const { folder = '', search = '', offset = 0 } = query;
    if (!Number.isSafeInteger(offset) || offset < 0 || search.length > maxPath) fail('restricted');
    this.check(signal);
    const start = directory(this.root, folder);
    const entries: EditorEntry[] = [];
    const checks = new Map<string, Rules>();
    const state = empty();
    let matches = 0;
    const add = (path: string, isDir: boolean) => {
      if (entries.length > 100) return;
      try {
        const file = this.verify(path, isDir, checks);
        if (!isDir && !file?.stats) return;
        if (matches++ >= offset) entries.push({ path, kind: isDir ? 'folder' : 'file' });
      } catch (e) {
        errorFor(e);
      }
    };
    if (query.refresh) this.changed();
    if (!search) {
      const rules = localRules(inheritedRules(this.root, folder), start, folder);
      const { row, limited } = await scanNames(this.root, folder, start, rules, limits.entries, signal);
      state.limited = limited;
      for (const name of row.dirs) {
        add(relative(folder, name), true);
        if (matches % 128 === 0) {
          await setImmediate();
          guard(signal);
        }
        if (entries.length > 100) break;
      }
      for (const name of row.files) {
        add(relative(folder, name), false);
        if (matches % 128 === 0) {
          await setImmediate();
          guard(signal);
        }
        if (entries.length > 100) break;
      }
    } else {
      const pattern = fold(search),
        prefix = folder ? folder + '/' : '';
      let tick = performance.now();
      for await (const group of this.walk(signal, state)) {
        if (performance.now() - tick > 8) {
          await setImmediate();
          tick = performance.now();
        }
        guard(signal);
        for (const { path, folded } of group.files) {
          if (path.startsWith(prefix) && folded.includes(pattern)) {
            add(path, false);
            if (matches % 128 === 0) {
              await setImmediate();
              guard(signal);
            }
          }
          if (entries.length > 100) break;
        }
        if (entries.length > 100) break;
      }
    }
    this.check(signal);
    if (directory(this.root, folder).key !== start.key) fail('stale');
    const result: EditorListing = { entries: entries.slice(0, 100) };
    if (entries.length > 100) result.nextOffset = offset + 100;
    if (state.limited) result.truncated = true;
    return result;
  }
  async search(
    query: ContentQuery,
    signal: AbortSignal,
    notify?: (result: ContentResults) => void,
  ): Promise<ContentResults> {
    const re = textPattern(query),
      state = empty();
    if (query.refresh) this.changed();
    const generation = this.generation;
    const result: ContentResults = { files: 0, matches: [], truncated: false };
    let tick = performance.now(),
      last = tick,
      reported = 0,
      bytes = 0;
    const publish = () => {
      if (!notify) return;
      const t = performance.now();
      if (
        (!reported && result.matches.length) ||
        (t - last >= 120 && (result.matches.length > reported || t - last >= 440))
      ) {
        last = t;
        reported = result.matches.length;
        this.check(signal);
        notify({ ...result, matches: result.matches.slice(), truncated: true });
      }
    };
    scan: for await (const group of this.walk(signal, state)) {
      let parent: ReturnType<typeof directory> | undefined;
      const checks = new Map<string, Rules>();
      for (const { path } of group.files) {
        if (performance.now() - tick > 8) {
          publish();
          await setImmediate();
          guard(signal);
          if (parent && directory(this.root, group.folder).key !== group.key) fail('stale');
          tick = performance.now();
        }
        const memo = this.texts.get(path);
        let text: string;
        if (memo) {
          text = memo.text;
          bytes += memo.size;
        } else {
          try {
            parent ??= directory(this.root, group.folder);
            if (parent.key !== group.key) fail('stale');
            const full = join(parent.full, path.slice(group.folder ? group.folder.length + 1 : 0));
            const stats = child(full, parent.stats.dev);
            if (!stats || stats.size > 1048576n) continue;
            const count = Number(stats.size);
            bytes += count;
            if (bytes > limits.bytes) {
              state.limited = true;
              break scan;
            }
            text = searchText(bytesFor({ full, stats }));
            if (this.generation === generation) this.remember(path, text, count);
          } catch (error) {
            if (errorFor(error) === 'conflict') state.limited = true;
            continue;
          }
        }
        if (bytes > limits.bytes) {
          state.limited = true;
          break scan;
        }
        result.files++;
        re.lastIndex = 0;
        if (!re.test(text)) continue;
        try {
          const verified = this.verify(path, false, checks);
          if (!verified?.stats || verified.parent.key !== group.key) fail('stale');
          const current = snapshot(this.root, verified).text;
          if (current !== text) this.forget(path);
          if (appendMatches(result.matches, path, current, re)) {
            state.limited = true;
            break scan;
          }
          publish();
        } catch (error) {
          errorFor(error);
          this.forget(path);
          state.limited = true;
        }
      }
      if (parent && directory(this.root, group.folder).key !== group.key) {
        this.changed();
        fail('stale');
      }
    }
    this.check(signal);
    result.truncated = state.limited || generation !== this.generation;
    return result;
  }
}
