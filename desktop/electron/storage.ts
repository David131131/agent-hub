import { matchesRunProject, projectIdentity } from '../../src/core/projectIdentity.js';
import { notePath } from '../../src/core/context.js';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hubHome } from '../../src/core/configFiles.js';
import { usageFolder } from '../../src/core/usageStore.js';
import { memoryFile } from '../../src/core/memoryStore.js';
import { workRoot, reviewRecord } from '../../src/core/review.js';
import { checkUnusedSnapshot } from '../../src/core/snapshotRun.js';
import type { RunResult } from '../../src/core/executor.js';
import type { ProjectStorage, Retention, StorageItem, CleanupResult } from '../src/shared/storage.js';
import { parseConversation, workspacePaths } from './workspaces.js';

const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const conversation = new RegExp('^' + uuid + '$');
const mediaId = new RegExp('^' + uuid + '\\.[a-z0-9]{1,8}$');
const runId = /^\d{8}-\d{6}-[a-f0-9]{4}$/;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

interface Entry {
  size: number;
  modified: number;
  stamp: string;
  directory: boolean;
  safe: boolean;
}
type Target = { path: string; item: StorageItem; stamp: string };

// Reject symlinks and junctions even in parents. Never take a path or a date from a renderer.
async function inspect(home: string, path: string, canonical: string) {
  const rel = relative(home, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || resolve(home, rel) !== path)
    throw Error('存储位置异常。');
  const info = await lstat(path);
  if ((!info.isDirectory() && !info.isFile()) || (await realpath(path)) !== join(canonical, rel))
    throw Error('跳过链接或特殊文件。');
  return info;
}
async function measure(home: string, path: string, canonical: string): Promise<Entry> {
  const info = await inspect(home, path, canonical);
  const digest = createHash('sha256').update([info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs].join('/'));
  const directory = info.isDirectory();
  let size = directory ? 0 : info.size,
    modified = info.mtimeMs,
    safe = directory || info.nlink === 1;
  if (directory) {
    // Bound concurrent metadata calls. Walk directories one at a time so fan-out
    // never multiplies with tree depth and stamps remain deterministic.
    const names = (await readdir(path, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    function add(name: string, child: Entry) {
      size += child.size;
      modified = Math.max(modified, child.modified);
      safe &&= child.safe;
      digest.update(JSON.stringify([name, child.stamp]));
    }
    for (let start = 0; start < names.length;) {
      const first = names[start];
      if (!first.isFile()) {
        add(first.name, await measure(home, join(path, first.name), canonical));
        start++;
        continue;
      }
      let end = start + 1;
      while (end < names.length && end - start < 12 && names[end].isFile()) end++;
      const chunk = names.slice(start, end);
      const children = await Promise.all(chunk.map((file) => measure(home, join(path, file.name), canonical)));
      children.forEach((child, i) => add(chunk[i].name, child));
      start = end;
    }
  }
  return { size, modified, safe, directory, stamp: digest.digest('hex') };
}
async function scan(dir: string, days: Retention) {
  const home = resolve(hubHome()),
    root = await realpath(dir);
  const local = await realpath(home).catch((err) => {
    if (!absent(err)) throw err;
    return home;
  });
  const within = (parent: string, child: string) => {
    const rel = relative(parent, child);
    return !isAbsolute(rel) && !rel.startsWith('..' + sep) && rel !== '..';
  };
  const overlap = within(local, root) || within(root, local);
  const cutoff = Date.now() - days * 86400000;
  const paths = workspacePaths(dir);
  const report: ProjectStorage = {
    totals: { logs: 0, media: 0, chats: 0, snapshots: 0, records: 0 },
    candidates: [],
    incomplete: false,
  };
  const targets = new Map<string, Target>();
  function offer(group: StorageItem['group'], name: string, path: string, entry: Entry) {
    if (overlap || !entry.safe || entry.modified > cutoff || !entry.size) return;
    const id = hash(JSON.stringify([root, days, relative(home, path), entry.stamp]));
    const item = { group, name, size: entry.size, modified: entry.modified, id };
    report.candidates.push(item);
    targets.set(id, { item, path, stamp: entry.stamp });
  }
  async function list(path: string) {
    try {
      if (!(await inspect(home, path, local)).isDirectory()) throw Error();
      return await readdir(path);
    } catch (err) {
      if (!absent(err)) report.incomplete = true;
      return [];
    }
  }
  async function count(path: string, group: keyof ProjectStorage['totals']) {
    try {
      const entry = await measure(home, path, local);
      report.totals[group] += entry.size;
      return entry;
    } catch (err) {
      if (!absent(err)) report.incomplete = true;
    }
  }
  async function docText(path: string) {
    const info = await inspect(home, path, local);
    if (!info.isFile() || info.nlink !== 1 || info.size > 64 * 1024 * 1024) throw Error('记录过大或不完整。');
    return readFile(path, 'utf8');
  }
  async function document(path: string) {
    return JSON.parse(await docText(path));
  }
  await count(notePath(dir), 'records');
  await count(memoryFile(dir), 'records');
  await count(usageFolder(dir), 'records');
  await count(paths.consultations, 'chats');
  await count(paths.workSessions, 'chats');

  // Only media from a known, readable conversation is eligible. A broken archive
  // or an unknown transcript makes the entire media cleanup conservative.
  const known = new Set<string>(),
    used = new Set<string>();
  let reliable = true;
  const archive = await list(paths.archive);
  if (report.incomplete) reliable = false;
  for (const path of [paths.current, ...archive.map((n) => join(paths.archive, n))]) {
    const entry = await count(path, 'chats');
    if (!entry) {
      reliable = false;
      continue;
    }
    try {
      const data = parseConversation(await docText(path));
      if (
        typeof data.conversationId !== 'string' ||
        (path !== paths.current && basename(path) !== data.conversationId + '.json')
      )
        throw Error();
      known.add(data.conversationId);
      for (const message of data.messages) {
        if (typeof message?.content !== 'string' || (message.files !== undefined && !Array.isArray(message.files)))
          throw Error();
        for (const asset of [...(message.files ?? []), ...(message.artifact ? [message.artifact] : [])]) {
          if (typeof asset?.id !== 'string') throw Error();
          used.add(asset.id);
        }
      }
    } catch {
      reliable = false;
      report.incomplete = true;
    }
  }
  for (const cid of await list(paths.media)) {
    const folder = join(paths.media, cid);
    if (!reliable || !known.has(cid) || !conversation.test(cid)) {
      await count(folder, 'media');
      continue;
    }
    for (const name of await list(folder)) {
      const path = join(folder, name),
        entry = await count(path, 'media');
      if (entry && !entry.directory && mediaId.test(name) && !used.has(name)) offer('media', name, path, entry);
    }
  }
  const identity = projectIdentity(dir);
  const runs = join(home, 'runs');
  for (const id of await list(runs)) {
    if (!runId.test(id)) continue;
    const path = join(runs, id);
    let run: RunResult | undefined;
    try {
      const planFile = join(path, 'plan.json');
      const plan = await document(planFile);
      if (plan.cwd !== dir || !Array.isArray(plan.plan?.tasks) || !matchesRunProject(identity, planFile, plan.projectKey)) continue;
    } catch (err) {
      if (!absent(err)) report.incomplete = true;
      continue;
    }
    try {
      run = await document(join(path, 'result.json'));
    } catch (err) {
      // Missing results are normal while a job is running. Count it but never offer it.
      if (!absent(err)) report.incomplete = true;
    }
    const outcome = run?.delivery?.outcome;
    const finished =
      !!run &&
      run.runId === id &&
      run.logDir === path &&
      (!run.reviewRoot || run.reviewRoot === root) &&
      (outcome === 'completed' || outcome === 'discarded' || outcome === 'reverted') &&
      run.delivery?.published === (outcome === 'completed') &&
      !run.delivery.cleanupWarning &&
      !run.delivery.comparison?.incomplete &&
      !run.delivery.candidateDir &&
      !run.delivery?.candidate &&
      Array.isArray(run.results) &&
      run.results.length > 0 &&
      run.results.every(
        (r) =>
          r?.ok === true &&
          typeof r.task?.id === 'string' &&
          typeof r.agent === 'string' &&
          !r.keptWorktree &&
          !r.keptBranch,
      );
    const logs = new Set(finished ? run!.results.map((r) => r.task.id + '-' + r.agent + '.log') : []);
    for (const name of await list(path)) {
      const file = join(path, name);
      const entry = await count(file, name.endsWith('.log') ? 'logs' : 'records');
      if (entry && !entry.directory && logs.has(name)) offer('logs', id + ' / ' + name, file, entry);
    }
    const work = workRoot(dir, id);
    for (const name of await list(work)) {
      const file = join(work, name),
        entry = await count(file, 'snapshots');
      if (
        !entry?.directory ||
        !finished ||
        run?.mode !== 'snapshot' ||
        name !== '_source.git-copy' ||
        (outcome !== 'discarded' && outcome !== 'reverted') ||
        !entry.safe ||
        entry.modified > cutoff
      )
        continue;
      try {
        const record = reviewRecord(id);
        if (record.cwd !== dir || record.repo !== file || record.d.published || record.d.outcome !== outcome) continue;
        await checkUnusedSnapshot(file, record.range.base, { branch: record.branch, head: record.range.head });
        offer('snapshots', id + ' · ' + (outcome === 'reverted' ? '已撤销' : '已丢弃'), file, entry);
      } catch {
        /* An unexpected Git ref, worktree or missing history always keeps the snapshot. */
      }
    }
  }
  report.candidates.sort((a, b) => b.size - a.size || a.id.localeCompare(b.id));
  return { report, targets };
}

export async function projectStorage(dir: string, days: Retention) {
  return (await scan(dir, days)).report;
}

export async function cleanStorage(
  dir: string,
  days: Retention,
  ids: string[],
  confirm: (items: StorageItem[]) => Promise<boolean>,
  trash: (path: string) => Promise<void>,
): Promise<CleanupResult> {
  const changed = () => Error('存储内容已变化，请刷新后重新选择。');
  if (![7, 30, 90].includes(days) || !ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
    throw changed();
  async function checked() {
    const { targets } = await scan(dir, days);
    return ids.map((id) => {
      const entry = targets.get(id);
      if (!entry) throw changed();
      return entry;
    });
  }
  const result = { moved: 0, bytes: 0, failed: 0 };
  const proposed = await checked();
  if (!(await confirm(proposed.map((r) => r.item)))) return result;
  // Revalidate after the native prompt. No fallback to permanent deletion.
  const home = resolve(hubHome());
  const local = await realpath(home);
  for (const target of await checked()) {
    try {
      if ((await measure(home, target.path, local)).stamp !== target.stamp) throw changed();
      await trash(target.path);
      result.moved++;
      result.bytes += target.item.size;
    } catch {
      result.failed++;
    }
  }
  return result;
}
