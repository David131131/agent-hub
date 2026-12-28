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
  rowStamp,
  scanNames,
  type Rules,
} from './rules.js';

interface Plan {
  row: NameRow;
  folder: string;
  key: string;
  rules: string;
  files: { path: string; folded: string }[];
}
interface PageCursor {
  row: WeakRef<NameRow>;
  offset: number;
  prior: number;
  query: string;
  index: number;
}
interface Index {
  groups: Plan[];
  limited: boolean;
  at: number;
  entries: number;
  chars: number;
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
  private dirtyFolders = new Set<string>();
  private expires = 0;
  private texts = new Map<string, { text: string; size: number; cost: number }>();
  private used = 0;
  private generation = 0;
  private watcher?: FSWatcher;
  private readonly ceiling: number;
  private refreshed = 0;
  // A list may stop at its first page, before a complete tree exists. Keep
  // one wide directory to avoid sorting it every time the next page opens.
  private wide?: { folder: string; row: NameRow; at: number };
  private cursor?: PageCursor;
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
          // A platform may return a watcher and deny the subscription on the
          // next tick. A scan that has never used a cache is still complete.
          if (this.tree || this.used) this.dispose();
          else {
            watcher.close();
            this.watcher = undefined;
          }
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
    this.cursor = undefined;
    this.wide = undefined;
    if (!path || path.endsWith('.gitignore') || !path.split('/').every(legalPart)) {
      this.dirtyFolders.clear();
      this.tree = undefined;
      this.texts.clear();
      this.used = 0;
      return;
    }
    // Saving an existing file invalidates just that text. Creation, removal or
    // directory moves also invalidate the corresponding name rows via stamp.
    const existed = this.forget(path);
    if (contentOnly && existed) return;
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    if (this.rows?.has(path)) {
      // Moving a whole folder can replace any of its descendants.
      for (const file of this.texts.keys()) if (file.startsWith(path + '/')) this.forget(file);
    }
    if (this.tree && this.rows?.has(parent) && this.dirtyFolders.size < 32 && !this.rows.has(path)) {
      this.dirtyFolders.add(parent);
    } else {
      this.tree = undefined;
      this.dirtyFolders.clear();
    }
  }
  private refresh() {
    this.changed();
    // An explicit refresh must also repair a validly encoded but stale disk index.
    this.rows = new Map();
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
  // A local save often emits several rename/change events. Rescan just the
  // affected directories once, never a partial tree. Directory topology, rule
  // or identity changes require the regular bounded walk. Send no data from
  // an old snapshot while applying an update to it.
  private async reconcile(tree: Index, signal: AbortSignal) {
    if (tree.limited || !this.rows) return;
    const generation = this.generation;
    const groups = tree.groups.slice();
    const updates = new Map<string, NameRow>();
    let { entries, chars } = tree;
    try {
      for (const folder of this.dirtyFolders) {
        guard(signal);
        const at = groups.findIndex((g) => g.folder === folder);
        const old = groups[at];
        const before = this.rows.get(folder);
        if (!old || !before) return;
        const dir = directory(this.root, folder);
        const rules = localRules(inheritedRules(this.root, folder), dir, folder);
        if (old.key !== dir.key || old.rules !== rules.id) return;
        const { row, limited } = await scanNames(
          this.root,
          folder,
          dir,
          rules,
          limits.entries - entries + before.count,
          signal,
        );
        if (
          limited ||
          generation !== this.generation ||
          before.dirs.length !== row.dirs.length ||
          row.dirs.some((name, i) => name !== before.dirs[i])
        )
          return;
        entries += row.count - before.count;
        for (const entry of old.files) chars -= entry.path.length;
        const files: Plan['files'] = [];
        for (const name of row.files) {
          const path = relative(folder, name);
          if ((chars += path.length) > limits.pathChars) return;
          files.push({ path, folded: fold(path) });
        }
        groups[at] = { ...old, files, row };
        updates.set(folder, row);
      }
    } catch {
      guard(signal);
      return;
    }
    guard(signal);
    if (generation !== this.generation || this.tree !== tree) return;
    // The disk hints still carry the old directory stamps and are validated
    // on the next launch. Avoid rewriting a large index after every edit.
    for (const [folder, row] of updates) this.rows.set(folder, row);
    this.refreshed = this.rows.size - updates.size;
    this.dirtyFolders.clear();
    return (this.tree = { ...tree, groups, entries, chars });
  }
  private async names(
    folder: string,
    dir: ReturnType<typeof directory>,
    rules: Rules,
    remaining: number,
    signal: AbortSignal,
    old?: NameRow,
  ) {
    const last = this.wide;
    if (
      last?.folder === folder &&
      performance.now() - last.at < 30_000 &&
      last.row.count <= remaining &&
      last.row.stamp === rowStamp(dir, rules)
    ) {
      guard(signal);
      return { row: last.row, limited: false, cached: false };
    }
    const generation = this.generation;
    const result = await scanNames(this.root, folder, dir, rules, remaining, signal, old);
    const { row } = result;
    if (
      !result.limited &&
      row.count >= 256 &&
      this.generation === generation &&
      row.files.reduce((a, n) => a + n.length, 0) + row.dirs.reduce((a, n) => a + n.length, 0) <= 4_000_000
    ) {
      this.wide = { folder, row, at: performance.now() };
    }
    return result;
  }
  private async *walk(signal: AbortSignal, state: { limited: boolean }): AsyncGenerator<Plan> {
    this.check(signal);
    const now = performance.now();
    if (this.used && now >= this.expires) {
      this.texts.clear();
      this.used = 0;
    }
    if (!this.used) this.expires = now + 30_000;
    if (this.tree && this.watcher && now - this.tree.at < 30_000) {
      const index = this.dirtyFolders.size ? await this.reconcile(this.tree, signal) : this.tree;
      if (index && this.tree === index && !this.dirtyFolders.size) {
        state.limited = index.limited;
        yield* index.groups;
        return;
      }
    }
    // Even if the platform coalesced notifications, revalidate directory
    // stamps periodically. A stream of new saves cannot extend this deadline.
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
        scanned = await this.names(folder, dir, rules, remaining, signal, old?.get(folder));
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
      const group = { folder, key: dir.key, rules: rules.id, files, row };
      groups.push(group);
      yield group;
    }
    this.check(signal);
    if (generation !== this.generation) {
      state.limited = true;
      return;
    }
    this.dirtyFolders.clear();
    this.tree = { groups, limited: state.limited, at: performance.now(), entries: limits.entries - remaining, chars };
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
    if (query.refresh) this.refresh();
    const generation = this.generation;
    const key = JSON.stringify([folder, search]);
    // Resume at the first undisplayed name only for the same validated row
    // and query. We still check every path about to enter the renderer.
    const resume = (row: NameRow, prior: number) => {
      const cursor = this.cursor;
      if (
        !cursor ||
        cursor.offset !== offset ||
        cursor.prior !== prior ||
        cursor.query !== key ||
        cursor.row.deref() !== row ||
        generation !== this.generation
      )
        return 0;
      matches = offset;
      return cursor.index;
    };
    const savePage = (row: NameRow, prior: number, index: number) => {
      if (generation === this.generation)
        this.cursor = { row: new WeakRef(row), prior, index, offset: offset + 100, query: key };
    };
    if (!search) {
      const rules = localRules(inheritedRules(this.root, folder), start, folder);
      const { row, limited } = await this.names(folder, start, rules, limits.entries, signal);
      state.limited = limited;
      for (let i = resume(row, 0); i < row.dirs.length + row.files.length; i++) {
        const isDir = i < row.dirs.length;
        const name = isDir ? row.dirs[i] : row.files[i - row.dirs.length];
        add(relative(folder, name), isDir);
        if (entries.length > 100) {
          savePage(row, 0, i);
          break;
        }
        if ((i + 1) % 128 === 0) {
          await setImmediate();
          guard(signal);
        }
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
        const prior = matches;
        for (let i = resume(group.row, prior); i < group.files.length; i++) {
          const { path, folded } = group.files[i];
          if (path.startsWith(prefix) && folded.includes(pattern)) {
            add(path, false);
            if (matches % 128 === 0) {
              await setImmediate();
              guard(signal);
            }
          }
          if (entries.length > 100) {
            savePage(group.row, prior, i);
            break;
          }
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
    if (query.refresh) this.refresh();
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
