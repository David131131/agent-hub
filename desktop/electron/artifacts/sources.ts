import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { hubHome } from '../../../src/core/configFiles.js';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import { checkCandidate, deliveryRecord, objectId, reviewRecord } from '../../../src/core/review.js';
import { image, signature } from '../../../src/core/directUndo.js';
import { previewRank } from '../../src/shared/previews.js';
import { bounded, safeFile } from '../preview.js';
import { allowed, artifact, changed, digest, fileLimit, maxItems, MB, pattern, type Entry } from './common.js';
import type { Artifact, ArtifactQuery } from '../../src/shared/artifacts.js';
import type { SnapshotRequest } from './contract.js';

export type RecordInfo = Awaited<ReturnType<typeof record>>;
export async function record({ dir, runId }: SnapshotRequest) {
  if (!pattern.test(runId)) throw new Error('无效运行编号。');
  const home = await realpath(hubHome());
  const folder = join(home, 'runs', runId);
  if ((await realpath(folder)) !== folder) throw changed();
  for (const file of ['plan.json', 'result.json']) {
    const { st } = await safeFile(folder, file);
    if (st.size > 32 * MB) throw new Error('运行记录过大。');
  }
  const info = deliveryRecord(runId);
  assertProject(dir, info.identity);
  const all = info.d.verification.files;
  if (!Array.isArray(all)) throw changed();
  const names = [...new Set(all.filter(allowed))];
  names.sort((a, b) => previewRank(a) - previewRank(b));
  // Acceptance and rollback change delivery status, but never the original
  // comparison or the recorded before/after identities.
  const version = digest(JSON.stringify([
    info.identity, runId, info.run.mode, info.d.undoKey, info.d.comparison?.base ?? info.run.startSha,
    info.d.comparison?.head ?? info.run.publishedSha, all,
  ]));
  return { ...info, version, root: await realpath(dir), folder, names: names.slice(0, maxItems), limited: names.length > maxItems };
}

export async function current(query: ArtifactQuery) {
  const root = await realpath(query.dir);
  const key = projectKey(root);
  const home = await realpath(hubHome()).catch(() => undefined);
  const entries: Entry[] = [];
  const queue = [''];
  let visited = 0, limited = false;
  scan: while (queue.length) {
    const dir = queue.shift()!;
    const path = join(root, dir);
    if (path === home || (await realpath(path).catch(() => '')) !== path) continue;
    const folder = await opendir(path).catch(() => null);
    if (!folder) {
      limited = true;
      continue;
    }
    for await (const child of folder) {
      if (++visited > 12000 || entries.length >= maxItems) {
        limited = true;
        break scan;
      }
      const name = dir ? dir + '/' + child.name : child.name;
      if (!allowed(name)) continue;
      if (child.isDirectory()) {
        if (name.split('/').length < 10) queue.push(name);
        else limited = true;
        continue;
      }
      if (!child.isFile()) continue;
      const inspect = async () => {
        assertProject(query.dir, key);
        const { st, path } = await safeFile(root, name);
        return { st, path, revision: digest([key, name, st.dev, st.ino, st.size, st.ctimeMs, st.mtimeMs].join('\0')) };
      };
      const info = await inspect().catch(() => undefined);
      if (!info) continue;
      const { st, revision } = info;
      const item = artifact({ dir: query.dir, source: 'current', name, revision }, { size: st.size, modified: st.mtimeMs });
      const verify = async () => {
        const latest = await inspect();
        if (latest.revision !== revision) throw changed();
        return latest.path;
      };
      entries.push({ item, reveal: verify, load: async () => {
        await verify();
        const { bytes } = await bounded(root, name, fileLimit);
        await verify();
        return bytes;
      } });
    }
  }
  assertProject(query.dir, key);
  entries.sort((a, b) => previewRank(a.item.name) - previewRank(b.item.name) ||
    b.item.modified! - a.item.modified! || a.item.name.localeCompare(b.item.name));
  return { entries, limited, key };
}

export interface Version {
  name: string;
  side: 'before' | 'after';
  change: NonNullable<Artifact['change']>;
  size: number;
  revision: string;
  load: () => Promise<Buffer>;
  reveal?: () => Promise<string>;
}

interface UndoRow {
  name: string;
  before: { data: string } | null;
  after: string | null;
}

async function direct(info: RecordInfo): Promise<Version[]> {
  const { d, folder, root, names } = info;
  if (!d.undoKey) return [];
  const { bytes } = await bounded(folder, 'undo.json', 64 * MB);
  const point = JSON.parse(bytes.toString('utf8')) as { root: string; rows: UndoRow[] };
  if (point.root !== root || digest(JSON.stringify(point)) !== d.undoKey ||
      JSON.stringify(point.rows.map((r) => r.name)) !== JSON.stringify(d.recovery?.undoFiles ?? d.verification.files))
    throw changed();
  const versions: Version[] = [];
  for (const { name, before, after } of point.rows) {
    if (!names.includes(name)) continue;
    const change = !before ? 'added' : !after ? 'deleted' : 'modified';
    // On resumed runs this preimage may itself contain earlier worker edits.
    if (before && !d.recovery?.beforeFiles.includes(name)) versions.push({
      name, side: 'before', change, size: Buffer.byteLength(before.data, 'base64'), revision: d.undoKey,
      load: async () => Buffer.from(before.data, 'base64'),
    });
    if (after) versions.push({
      name, side: 'after', change, size: Number(after.split(':')[1]), revision: after,
      load: async () => {
        const file = await image(root, name, fileLimit);
        if (!file || signature(file) !== after) throw changed();
        return file.bytes;
      },
    });
  }
  return versions;
}

const run = promisify(execFile);
async function git(cwd: string, args: string[], maxBuffer: number) {
  const { stdout } = await run('git', ['--no-pager', '--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd, timeout: 15000, maxBuffer, encoding: 'buffer', windowsHide: true,
    env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined,
      GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
      GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' },
  });
  return stdout;
}

async function tree(repo: string, sha: string, names: string[]) {
  const entries = new Map<string, { hash: string; size: number }>();
  // Inspect tree modes before reading a blob. A symlink also has a blob, but
  // its contents are not an artifact. Never invoke checkout filters or hooks.
  // Bound command lines on Windows as well as the result for large repositories.
  const selected = new Set(names);
  for (let i = 0; i < names.length;) {
    const batch: string[] = [];
    let length = 0;
    while (i < names.length && length < 14000) {
      const name = names[i++];
      length += name.length + 3;
      batch.push(name);
    }
    const data = await git(repo, ['ls-tree', '-l', '-z', sha, '--', ...batch], 2 * MB);
    for (const line of data.toString('utf8').split('\0')) {
      const match = /^100(?:644|755) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/s.exec(line);
      if (match && objectId.test(match[1]) && selected.has(match[3]))
        entries.set(match[3], { hash: match[1], size: Number(match[2]) });
    }
  }
  return entries;
}

export async function versions(info: RecordInfo): Promise<Version[]> {
  if (info.run.mode === 'in-place') return direct(info);
  const { run: result, d, names } = info;
  const review = d.comparison ? reviewRecord(result.runId) : undefined;
  const repo = review?.repo ?? info.root;
  const base = review?.range.base ?? result.startSha;
  const head = review?.range.head ?? result.publishedSha;
  if (!base || !objectId.test(base) || !head || !objectId.test(head)) return [];
  if (review && d.outcome === 'pending') await checkCandidate(review);
  if (repo !== info.cwd && repo !== info.root &&
      (await realpath(repo)) !== join(await realpath(hubHome()), relative(hubHome(), repo))) throw changed();
  const candidate = review && d.outcome === 'pending' ? await realpath(review.target) : undefined;
  const before = await tree(repo, base, names);
  const after = await tree(repo, head, names);
  const entries: Version[] = [];
  for (const name of names) {
    const change = !before.has(name) ? 'added' : !after.has(name) ? 'deleted' : 'modified';
    for (const side of ['before', 'after'] as const) {
      const blob = (side === 'before' ? before : after).get(name);
      if (!blob) continue;
      const target = side === 'after' ? candidate : undefined;
      if (target && !await safeFile(target, name).catch(() => undefined)) continue;
      entries.push({
        name, side, change, size: blob.size, revision: blob.hash,
        load: () => git(repo, ['cat-file', 'blob', blob.hash], fileLimit),
        reveal: target ? async () => (await safeFile(target, name)).path : undefined,
      });
    }
  }
  return entries;
}
