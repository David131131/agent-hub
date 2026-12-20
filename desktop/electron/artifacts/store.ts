import { lstat, mkdir, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicJson, hubHome } from '../../../src/core/configFiles.js';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import { bounded, safeFile } from '../preview.js';
import { allowed, changed, digest, fileLimit, globalLimit, maxItems, MB, pattern, projectLimit } from './common.js';
import { record, versions } from './sources.js';
import type { SnapshotInfo, SnapshotRequest } from './contract.js';

const hash = /^[0-9a-f]{64}$/;
const schema = z.object({
  runId: z.string().regex(pattern),
  key: z.string().regex(hash),
  version: z.string().regex(hash),
  created: z.number().int().nonnegative(),
  pinned: z.boolean().optional(),
  conversationId: z.string().max(256).optional(),
  limited: z.boolean(),
  rows: z.array(z.object({
    name: z.string().refine(allowed),
    side: z.enum(['before', 'after']),
    change: z.enum(['added', 'deleted', 'modified']),
    size: z.number().int().nonnegative().max(fileLimit),
    hash: z.string().regex(hash),
  })).max(maxItems * 2),
});
type Manifest = z.infer<typeof schema>;
export type Row = Manifest['rows'][number];
const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

// One writer across all projects, including quota accounting and garbage collection.
let writing = Promise.resolve();
function exclusive(action: () => Promise<void>) {
  const next = writing.then(action);
  writing = next.catch(() => {});
  return next;
}

async function folder(root: string, part: string, create: boolean) {
  const path = join(root, part);
  if (create) await mkdir(path, { mode: 0o700 }).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path) throw changed();
  return path;
}

async function location(key: string, create: boolean) {
  const base = await folder(await realpath(hubHome()), 'artifacts', create);
  const project = await folder(base, key, create);
  const manifests = await folder(project, 'manifests', create);
  const blobs = await folder(project, 'blobs', create);
  return { base, manifests, blobs, key };
}
type Location = Awaited<ReturnType<typeof location>>;

async function readManifest(loc: Location, runId: string) {
  if (!pattern.test(runId)) throw changed();
  const { bytes } = await bounded(loc.manifests, runId + '.json', 8 * MB);
  const manifest = schema.parse(JSON.parse(bytes.toString('utf8')));
  if (manifest.runId !== runId || manifest.key !== loc.key) throw changed();
  return manifest;
}

export async function stored(key: string, runId: string) {
  try {
    const loc = await location(key, false);
    const data = await readManifest(loc, runId);
    return { data, blobs: loc.blobs };
  } catch (e) {
    if (!absent(e)) throw e;
  }
}

export async function blob(blobs: string, row: Row) {
  const { bytes } = await bounded(blobs, row.hash, row.size);
  if (bytes.length !== row.size || digest(bytes) !== row.hash) throw changed();
  return bytes;
}

async function manifests(loc: Location) {
  const list: Manifest[] = [];
  for (const name of await readdir(loc.manifests)) {
    if (name.endsWith('.json') && pattern.test(name.slice(0, -5)))
      list.push(await readManifest(loc, name.slice(0, -5)));
  }
  return list.sort((a, b) => b.created - a.created || b.runId.localeCompare(a.runId));
}

export async function snapshots(dir: string): Promise<SnapshotInfo[]> {
  const key = projectKey(dir);
  const loc = await location(key, false).catch((e) => {
    if (!absent(e)) throw e;
  });
  if (!loc) return [];
  const all = await manifests(loc);
  assertProject(dir, key);
  const seen = new Set<string>();
  return all.map(({ runId, created, rows, pinned }) => {
    let size = 0;
    // Shared bytes belong to the newest referencing run in storage totals.
    for (const row of rows) if (!seen.has(row.hash)) {
      size += row.size;
      seen.add(row.hash);
    }
    return { runId, created, size, count: rows.length, pinned };
  });
}

async function remove(loc: Location, all: Manifest[], ids: Set<string>) {
  const keep = new Set(all.filter((m) => !ids.has(m.runId)).flatMap((m) => m.rows.map((r) => r.hash)));
  const stale = new Set<string>();
  for (const manifest of all) {
    if (!ids.has(manifest.runId)) continue;
    if (manifest.pinned) throw new Error('请先取消固定快照。');
    await unlink(join(loc.manifests, manifest.runId + '.json'));
    for (const row of manifest.rows) if (!keep.has(row.hash)) stale.add(row.hash);
  }
  for (const id of stale) await unlink(join(loc.blobs, id)).catch((e) => {
    if (!absent(e)) throw e;
  });
}

export function clearSnapshots(dir: string, runIds: string[]) {
  const key = projectKey(dir);
  return exclusive(async () => {
    if (!runIds.length) return;
    const loc = await location(key, false);
    const all = await manifests(loc);
    const ids = new Set(runIds);
    if (all.filter((m) => !m.pinned && ids.has(m.runId)).length !== ids.size)
      throw new Error('快照已改变或已固定，请刷新后重试。');
    assertProject(dir, key);
    await remove(loc, all, ids);
  });
}

export function pinSnapshot(dir: string, runId: string, pinned: boolean) {
  const key = projectKey(dir);
  return exclusive(async () => {
    const loc = await location(key, false);
    const data = await readManifest(loc, runId);
    assertProject(dir, key);
    atomicJson(join(loc.manifests, runId + '.json'), schema.parse({ ...data, pinned }));
  });
}

async function space(loc: Location) {
  let local = 0, global = 0;
  for (const key of await readdir(loc.base)) {
    if (!hash.test(key)) continue;
    const project = await folder(loc.base, key, false);
    const blobs = await folder(project, 'blobs', false);
    for (const id of await readdir(blobs)) {
      if (!hash.test(id)) continue;
      const { st } = await safeFile(blobs, id);
      if (key === loc.key) local += st.size;
      global += st.size;
    }
  }
  return Math.min(projectLimit - local, globalLimit - global);
}

export function capture(query: SnapshotRequest) {
  const key = projectKey(query.dir);
  return exclusive(async () => {
    const info = await record(query);
    if (info.identity !== key) throw changed();
    const { runId, conversationId } = query;
    const loc = await location(key, true);
    const all = await manifests(loc);
    const existing = all.find((m) => m.runId === runId);
    if (existing) {
      if (existing.version !== info.version) throw changed();
      return;
    }
    const sources = await versions(info);
    if (!sources.length) return;
    const data: Manifest = {
      key, runId, version: info.version, created: Date.now(), conversationId, limited: info.limited, rows: [],
    };
    let left = await space(loc);
    const added: string[] = [];
    try {
      for (const src of sources) {
        if (src.size > fileLimit) {
          data.limited = true;
          continue;
        }
        const contents = await src.load().catch(() => undefined);
        if (!contents || contents.length !== src.size) {
          data.limited = true;
          continue;
        }
        const id = digest(contents);
        const row: Row = { name: src.name, side: src.side, change: src.change, size: src.size, hash: id };
        try {
          await blob(loc.blobs, row);
        } catch (e) {
          if (!absent(e)) throw e;
          if (left < row.size) {
            data.limited = true;
            continue;
          }
          await writeFile(join(loc.blobs, id), contents, { flag: 'wx', flush: true, mode: 0o600 });
          added.push(id);
          left -= row.size;
        }
        data.rows.push(row);
      }
      assertProject(query.dir, key);
      atomicJson(join(loc.manifests, runId + '.json'), schema.parse(data));
    } catch (e) {
      for (const id of added) await unlink(join(loc.blobs, id)).catch(() => {});
      throw e;
    }
    const expired = all.filter((m) => !m.pinned).slice(19);
    if (expired.length) await remove(loc, [data, ...all], new Set(expired.map((m) => m.runId)));
  });
}
