import { matchesRunProject, projectIdentity, type ProjectIdentity } from '../../src/core/projectIdentity.js';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { failedRetry, interrupted } from '../../src/core/recovery.js';
import { hubHome, isAgentId, TASK_TYPES, type Plan, type RunResult } from '../../src/core/index.js';
import type { HistoricalRunDetail } from '../src/shared/types.js';

import { z } from 'zod';
import { PlanReviewsSchema } from '../../src/core/adaptive.js';
import { agentIdSchema } from '../../src/core/agentSchema.js';
import { deliveryFields } from './deliveryFields.js';
import type { HistoryRow } from '../src/shared/history.js';

// Guard the fields consumed by the history list and its detail drawer. Keep the
// original documents (including older/extra fields) intact for recovery and retry.
const taskFields = z.object({ id: z.string(), title: z.string(), type: z.enum(TASK_TYPES) });
const planFields = z.object({
  goal: z.string().optional(),
  summary: z.string().optional(),
  tasks: z.array(taskFields),
});
const resultFields = z.object({
  ok: z.boolean(),
  mode: z.enum(['worktree', 'snapshot', 'in-place']).optional(),
  startSha: z.string().optional(),
  retryOf: z.string().optional(),
  effectivePlan: planFields.optional(),
  planReviews: PlanReviewsSchema.optional(),
  results: z.array(z.object({
    ok: z.boolean(),
    task: taskFields,
    agent: agentIdSchema,
    status: z.enum(['done', 'failed', 'skipped', 'merge-failed', 'cancelled', 'held']),
    filesChanged: z.array(z.string()),
    assignReason: z.string().optional(),
    durationMs: z.number().optional(),
    error: z.string().optional(),
    keptWorktree: z.string().optional(),
    retries: z.array(z.object({ agent: agentIdSchema, number: z.number(), reason: z.string() })).optional(),
  })),
  delivery: deliveryFields.optional(),
});

function runsRoot(): string {
  return join(hubHome(), 'runs');
}

// Missing result.json is normal while a run is in progress. Invalid JSON is not.
function readJsonSafe<T>(filePath: string): T | null | undefined {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null;
  }
}

export function parseRunDate(runId: string, fallbackDir: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(runId);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const dt = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}`);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  try {
    return statSync(fallbackDir).mtime.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

// Cache one directory lookup per project per scan. Preserve the global
// historical row when a project disappears, but disable its actions.
type Projects = Map<string, ProjectIdentity | null>;
function currentProject(cwd: string, projects: Projects) {
  if (!projects.has(cwd)) {
    try {
      projects.set(cwd, projectIdentity(cwd));
    } catch {
      projects.set(cwd, null);
    }
  }
  return projects.get(cwd);
}

function readRecord(runId: string, projects: Projects, filterCwd?: string) {
  const dir = join(runsRoot(), runId);
  const planFile = join(dir, 'plan.json');
  const source = readJsonSafe<{ cwd?: string; plan?: Plan; projectKey?: string; conversationId?: string }>(planFile);
  if (source === undefined && !existsSync(join(dir, 'result.json'))) return;
  const cwd = typeof source?.cwd === 'string' ? source.cwd : '';
  if (filterCwd && cwd !== filterCwd) return;
  let previousProject = false;
  if (cwd) {
    try {
      const current = currentProject(cwd, projects);
      previousProject = !current || !matchesRunProject(current, planFile, source?.projectKey);
    } catch {
      previousProject = true;
    }
  }
  if (filterCwd && previousProject) return;

  let unreadable: HistoryRow['unreadable'];
  let plan: Plan | undefined;
  let result: RunResult | undefined;
  let recovery: ReturnType<typeof interrupted>;
  if ((source?.cwd !== undefined && typeof source.cwd !== 'string') || !planFields.safeParse(source?.plan).success) {
    unreadable = 'plan.json';
  } else {
    plan = source?.plan;
    const stored = readJsonSafe<RunResult>(join(dir, 'result.json'));
    if (!previousProject && stored === undefined && existsSync(join(dir, 'checkpoint.json'))) recovery = interrupted(runId, cwd);
    const data = stored === undefined ? recovery?.data : stored;
    if (data !== undefined) {
      if (!data || (data.runId !== undefined && data.runId !== runId) || !resultFields.safeParse(data).success) {
        unreadable = recovery ? 'checkpoint.json' : 'result.json';
      } else {
        result = data;
      }
    }
  }

  const hasReview = existsSync(join(dir, 'review.md'));
  const reviewer = hasReview ? readJsonSafe<{ reviewer?: string }>(join(dir, 'review-meta.json'))?.reviewer : undefined;
  const doneTasks = result?.results.filter(r => r.ok).length ?? 0;
  const meta: HistoryRow = {
    runId, cwd,
    conversationId: typeof source?.conversationId === 'string' && /^[\da-f-]{36}$/i.test(source.conversationId)
      ? source.conversationId : undefined,
    projectName: cwd ? basename(cwd) : '未知项目',
    goal: plan?.goal ?? '',
    summary: plan?.summary ?? '',
    mode: result?.mode ?? 'worktree',
    startSha: result?.startSha,
    outcome: result?.delivery?.outcome,
    verification: result?.delivery?.verification.status,
    ok: result?.ok ?? null,
    totalTasks: plan?.tasks.length ?? 0,
    doneTasks,
    failedTasks: (result?.results.length ?? 0) - doneTasks,
    startedAt: parseRunDate(runId, dir),
    logDir: dir,
    hasReview,
    reviewer: isAgentId(reviewer) ? reviewer : undefined,
  };
  if (previousProject) meta.previousProject = true;
  if (unreadable) meta.unreadable = unreadable;
  return { meta, plan, result, recovery };
}

// Only completed list rows survive between scans. Details, logs, checkpoints,
// task bodies and oversized summaries are always read on demand.
type CachedRow = { stamp: string; project: string; meta: HistoryRow };
const maxCachedRows = 4096;
let rows = new Map<string, CachedRow>();

function fileStamp(path: string) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info?.isFile()) return;
  return [info.dev, info.ino, info.size, info.birthtimeNs, info.mtimeNs, info.ctimeNs].join('/');
}

function recordStamp(dir: string) {
  try {
    const plan = fileStamp(join(dir, 'plan.json'));
    const result = fileStamp(join(dir, 'result.json'));
    if (!plan || !result) return;
    const review = existsSync(join(dir, 'review.md')) ? fileStamp(join(dir, 'review-meta.json')) : '-';
    return review && plan + ':' + result + ':' + review;
  } catch {
    // Permission changes and disappearing files must invalidate a prior success.
    return;
  }
}

export function listHistoricalRuns(filterCwd?: string): HistoryRow[] {
  const root = runsRoot();
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    rows.clear();
    return [];
  }
  const runs: HistoryRow[] = [];
  const projects: Projects = new Map();
  const next = new Map<string, CachedRow>();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const stamp = next.size < maxCachedRows ? recordStamp(dir) : undefined;
    const cached = rows.get(dir);
    if (cached && stamp === cached.stamp && currentProject(cached.meta.cwd, projects)?.key === cached.project) {
      next.set(dir, cached);
      if (!filterCwd || cached.meta.cwd === filterCwd) runs.push({ ...cached.meta });
      continue;
    }
    const record = readRecord(entry.name, projects, filterCwd);
    if (!record) continue;
    const { meta } = record;
    runs.push(meta);
    const project = projects.get(meta.cwd);
    if (stamp && project && !meta.previousProject && !meta.unreadable && meta.ok !== null &&
        meta.goal.length + meta.summary.length + meta.cwd.length + (meta.startSha?.length ?? 0) <= 2048) {
      next.set(dir, { stamp, project: project.key, meta: { ...meta } });
    }
  }
  rows = next;
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

// Read at most four UTF-8 bytes per displayed character, independent of file size.
export function readRunLog(runId: string, name: string) {
  if (!/^[\w-]+$/.test(runId) || !/^[^/\\:\0]+\.log$/.test(name)) throw new Error('日志名称无效。');
  const dir = join(runsRoot(), runId);
  const file = join(dir, name);
  if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) throw new Error('没有找到日志文件。');
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(400_000, size));
    const count = readSync(fd, tail, 0, tail.length, size-tail.length);
    const text = tail.toString('utf8', 0, count);
    const start = Math.max(0,text.length-100_000);
    return text.slice(start + (/[\uDC00-\uDFFF]/.test(text[start] ?? '') ? 1 : 0));
  } finally { closeSync(fd); }
}

export function getHistoricalRunDetail(runId: string, lazyLogs = false): HistoricalRunDetail | null {
  // Prevent path traversal via runId
  if (!/^[\w-]+$/.test(runId)) return null;
  const record = readRecord(runId, new Map());
  if (!record?.plan || record.meta.unreadable || record.meta.previousProject) return null;
  const { meta, result, recovery, plan } = record;
  const { cwd, logDir: dir } = meta;
  let review: string | undefined;
  const reviewPath = join(dir, 'review.md');
  if (existsSync(reviewPath)) {
    try {
      review = readFileSync(reviewPath, 'utf8');
    } catch {
      review = undefined;
    }
  }

  const logs: Record<string, string> = {};
  try {
    for (const entry of readdirSync(dir,{withFileTypes:true})) {
      const file = entry.name;
      if (!entry.isFile() || !file.endsWith('.log')) continue;
      try {
        logs[file] = lazyLogs ? '' : readRunLog(runId,file);
      } catch {
        // Ignore unreadable log files
      }
    }
  } catch {
    // Ignore directory read failures
  }

  return {
    meta,
    retryTasks: result && !result.ok && !recovery ? failedRetry(runId, cwd)?.plan.tasks.map(t => t.id) : undefined,
    recoveryPath: recovery && recovery.data.mode !== 'in-place' ? recovery.data.worktreeRoot : recovery ? cwd : undefined,
    plan: result?.effectivePlan ?? plan,
    result,
    review,
    logs,
  };
}
