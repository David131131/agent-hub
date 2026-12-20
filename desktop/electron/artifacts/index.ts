import { realpath } from 'node:fs/promises';
import { assertProject } from '../../../src/core/projectIdentity.js';
import type { Delivery } from '../../../src/core/delivery.js';
import { checkCandidate, reviewRecord } from '../../../src/core/review.js';
import { parseRunDate } from '../runs.js';
import { runUsage } from '../../../src/core/usageStore.js';
import type { ArtifactCollection, ArtifactQuery, ArtifactRef } from '../../src/shared/artifacts.js';
import { safeFile, staticPreview } from '../preview.js';
import type { ArtifactService, SnapshotRequest } from './contract.js';
import { artifact, changed, digest, fileLimit, type Entry } from './common.js';
import { current, record, versions } from './sources.js';
import { blob, capture, clearSnapshots, pinSnapshot, snapshots, stored } from './store.js';
import { writeSelection, type Output } from './export.js';

type Catalog = { entries: Entry[]; data: ArtifactCollection; key: string };

// The renderer does not need private worktree locations, raw process output,
// backup identifiers or any path that was filtered from the artifact index.
function summary(d: Delivery, files: string[]): Delivery {
  const { status, checks, baseline, repairs, added, removed } = d.verification;
  const describe = (list: typeof checks = []) => list.map(({ name, state, durationMs }) => ({ name, state, durationMs }));
  return {
    outcome: d.outcome,
    published: d.published,
    comparison: d.comparison,
    reviewTaskIds: d.reviewTaskIds,
    verification: {
      status, files, added, removed,
      checks: describe(checks),
      baseline: describe(baseline),
      repairs: (repairs ?? []).map(({ agent }) => ({ agent, errors: [] })),
    },
  };
}

async function historical(query: SnapshotRequest, details: boolean): Promise<Catalog> {
  const info = await record(query);
  const { dir, runId } = query;
  const { run, d, identity: key } = info;
  const saved = await stored(key, runId);
  if (saved && saved.data.version !== info.version) throw changed();
  const conversationId = saved?.data.conversationId;
  if (query.conversationId && conversationId && query.conversationId !== conversationId) throw changed();
  const entries: Entry[] = [];
  const warnings: string[] = [];
  const pending = d.outcome === 'pending';
  let candidate: string | undefined;
  const limited = info.limited || saved?.data.limited;
  if (pending && saved) {
    try {
      const review = reviewRecord(runId);
      await checkCandidate(review);
      candidate = await realpath(review.target);
    } catch {
      warnings.push('候选目录已改变或无法核实，请检查后再试。');
    }
  }
  const ref = (name: string, source: ArtifactRef['source'], revision: string) =>
    ({ dir, runId, conversationId, name, source, revision: digest([key, runId, name, source, revision].join('\0')) });
  if (saved) {
    for (const row of saved.data.rows) {
      if (!info.names.includes(row.name)) continue;
      const source = row.side === 'before' ? 'before' : pending ? 'candidate' : 'snapshot';
      const item = artifact(ref(row.name, source, row.hash), { change: row.change, size: row.size, modified: saved.data.created });
      const storedFile = await safeFile(saved.blobs, row.hash).catch(() => undefined);
      if (!storedFile || storedFile.st.size !== row.size) {
        item.availability = 'missing';
        item.reason = '快照内容缺失或已改变。';
      }
      if (source === 'candidate' && (!candidate || !await safeFile(candidate, row.name).catch(() => undefined))) {
        item.availability = 'changed';
        item.reason = '候选目录已改变。';
      }
      entries.push({
        item, load: () => blob(saved.blobs, row),
        reveal: source === 'candidate' && candidate
          ? async () => (await safeFile(candidate!, row.name)).path
          : async () => (await safeFile(saved.blobs, row.hash)).path,
      });
    }
  } else {
    const proof = await versions(info).catch(() => []);
    if (proof.length) warnings.push('未保存独立快照。以下内容取自可核实的运行版本。');
    for (const v of proof) {
      const source = v.side === 'before' ? 'before' : pending ? 'candidate' : 'snapshot';
      const item = artifact(ref(v.name, source, v.revision), { change: v.change, size: v.size });
      if (v.size <= fileLimit && run.mode === 'in-place' && v.side === 'after') {
        if (!await v.load().catch(() => undefined)) {
          item.availability = 'changed';
          item.reason = '原目录中的文件已变化，未保存当时内容。';
        }
      }
      entries.push({ item, load: v.load, reveal: v.reveal });
    }
  }
  for (const name of info.names) {
    const available = entries.filter((e) => e.item.name === name);
    if (available.some((e) => e.item.source !== 'before' || e.item.change === 'deleted')) continue;
    entries.push({ item: artifact(ref(name, pending ? 'candidate' : 'snapshot', 'missing'), {
      availability: 'missing', reason: '未保存可核实的历史版本。',
    }) });
  }
  if (entries.some((e) => e.item.availability !== 'available'))
    warnings.push('部分历史内容缺失或已变化。请切换到当前项目查看现有文件。');
  for (const { item } of entries) {
    const tasks = run.results.filter((r) => r.filesChanged.includes(item.name));
    item.agents = [...new Set(tasks.map((t) => t.agent))];
    item.taskIds = tasks.map((t) => t.task.id);
  }
  const usage = details ? await runUsage(dir, runId, parseRunDate(runId, info.folder)).catch(() => undefined) : undefined;
  const tokens = usage?.tokens;
  if (usage?.partial) warnings.push('部分调用未上报用量，仅统计已记录的 Token。');
  const agents = [...new Set(run.results.map((r) => r.agent))];
  // Parallel task durations cannot establish elapsed run time.
  const durationMs = 'durationMs' in run && typeof run.durationMs === 'number' &&
    Number.isFinite(run.durationMs) && run.durationMs >= 0 ? run.durationMs : undefined;
  if (info.limited) warnings.push('本次文件清单仅显示前 1,000 项。');
  if (saved?.data.limited) warnings.push('未完整保存快照。单文件限 50 MB，每项目限 500 MB，全局限 2 GB。');
  if (d.recovery?.beforeFiles.length) warnings.push('此任务曾中断。恢复前已修改的文件没有可靠的原始版本。');
  assertProject(dir, key);
  const files = [...new Set(entries.map(({ item }) => item.name))];
  const delivery = summary(d, files);
  return { entries, key, data: { items: [], warnings, limited, delivery, agents, durationMs, tokens, conversationId } };
}

async function catalog(query: ArtifactQuery, details = false): Promise<Catalog> {
  let result: Catalog;
  if (query.runId !== undefined) result = await historical({ ...query, runId: query.runId }, details);
  else {
    const { key, entries, limited } = await current(query);
    const warnings = limited ? ['项目扫描达到限制或部分目录无法读取，清单可能不完整。'] : [];
    result = { key, entries, data: { items: [], warnings, limited } };
  }
  result.data.items = result.entries.map(({ item }) => {
    if (item.size !== undefined && item.size > fileLimit) {
      item.availability = 'limited';
      item.reason = '文件超过 50 MB，无法读取或导出。';
      result.data.limited = true;
    }
    return item;
  });
  return result;
}

// Always resolve the renderer's reference against a fresh, project-bound index.
// Never take a path, size, availability, blob ID or Git argument from the client.
function select(index: Catalog, ref: ArtifactRef) {
  const entry = index.entries.find(({ item }) => item.name === ref.name && item.source === ref.source &&
    item.runId === ref.runId && item.dir === ref.dir && item.revision === ref.revision);
  if (!entry || (entry.item.conversationId && ref.conversationId && entry.item.conversationId !== ref.conversationId))
    throw changed();
  return entry;
}
async function contents(index: Catalog, entry: Entry) {
  if (!entry.load || entry.item.availability !== 'available') throw new Error(entry.item.reason ?? '无法读取该版本。');
  assertProject(entry.item.dir, index.key);
  const data = await entry.load();
  if (data.length !== entry.item.size) throw changed();
  assertProject(entry.item.dir, index.key);
  return data;
}

export const artifacts: ArtifactService = {
  capture, clearSnapshots, snapshots, pinSnapshot,
  async list(query) {
    return (await catalog(query, true)).data;
  },
  async bytes(ref) {
    const index = await catalog(ref);
    return contents(index, select(index, ref));
  },
  async read(ref) {
    const index = await catalog(ref);
    const selected = select(index, ref);
    return staticPreview(ref.name, async (name, limit, partial) => {
      const entry = name === ref.name ? selected :
        index.entries.find((e) => e.item.source === ref.source && e.item.name === name);
      if (!entry) throw changed();
      const long = entry.item.size !== undefined && entry.item.size > limit;
      if (long && !partial) throw new Error('文件超过预览限制，可另存为查看。');
      return { bytes: (await contents(index, entry)).subarray(0, limit), truncated: long };
    });
  },
  async reveal(ref) {
    const index = await catalog(ref);
    const entry = select(index, ref);
    if (!entry.reveal || entry.item.availability === 'missing' || entry.item.availability === 'changed')
      throw new Error('此版本没有可显示的本地文件。');
    const path = await entry.reveal();
    assertProject(ref.dir, index.key);
    return path;
  },
  async exportTo(items, format, destination, query, extras = []) {
    const index = await catalog(query, format === 'report');
    const outputs: Output[] = items.map((ref) => {
      const entry = select(index, ref);
      if (entry.item.availability !== 'available') throw new Error(entry.item.reason ?? '当前版本无法导出。');
      return { name: entry.item.name, source: entry.item.source, size: entry.item.size!, load: () => contents(index, entry) };
    });
    for (const { name, bytes } of extras)
      outputs.push({ name, source: 'generated', size: bytes.length, load: async () => bytes });
    await writeSelection(outputs, format, destination, query, index.data, () => assertProject(query.dir, index.key));
  },
};
