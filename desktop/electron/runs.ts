import { matchesRunProject, projectIdentity, type ProjectIdentity } from '../../src/core/projectIdentity.js';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { failedRetry, interrupted } from '../../src/core/recovery.js';
import { hubHome, isAgentId, TASK_TYPES, type Plan, type RunResult } from '../../src/core/index.js';
import type { HistoricalRunDetail } from '../src/shared/types.js';

import { z } from 'zod';
import { objectId, reviewRecord } from '../../src/core/review.js';
import { assertLatestWorkCandidate } from '../../src/core/workSessions/combination.js';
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

// The list is historical. Link only explicit deliveries of the same session, never
// infer succession from timestamps, identical task titles or a matching Git SHA.
const workSource = z.object({
  workSessionId: z.string().uuid(),
  workCandidateKey: z.string().regex(/^[0-9a-f]{64}$/),
  projectKey: z.string().regex(/^[0-9a-f]{64}$/),
  workInputs: z.undefined().optional(),
  workSourceOwner: z.string().uuid().optional(),
  desktopRepairSource: z.object({
    key: z.string(), runId: z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/).optional(),
    candidateKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    head: z.string().regex(objectId),
  }),
});
type WorkLink = { owner: string; key: string; self: string; parent?: string };
function memberDelivery(source: unknown, result: RunResult | undefined, meta: HistoryRow): WorkLink | undefined {
  const range = result?.delivery?.comparison;
  if (!range || range.mode !== 'worktree' || !objectId.test(range.head) || result?.results.length !== 1 ||
      result.results[0].task.id !== 'work' || !result.results[0].ok || meta.previousProject || meta.unreadable ||
      !['pending', 'completed', 'discarded', 'reverted'].includes(meta.outcome ?? '')) return;
  const parsed = workSource.safeParse(source);
  if (!parsed.success) return;
  const { projectKey, workSessionId: owner, workCandidateKey: key, desktopRepairSource: from, workSourceOwner } = parsed.data;
  const member = result.results[0].agent;
  meta.singleWork = { member, head: range.head };
  const pin = (run: string, identity: string, head: string) => JSON.stringify([projectKey, owner, member, run, identity, head]);
  const self = pin(meta.runId, key, range.head);
  const parent = from.runId && from.runId !== meta.runId && from.candidateKey && projectKey === from.key &&
    (workSourceOwner ?? owner) === owner ? pin(from.runId, from.candidateKey, from.head) : undefined;
  return { owner, key, self, parent };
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
  const link = memberDelivery(source, result, meta);
  return { meta, plan, result, recovery, link };
}

// Only completed list rows survive between scans. Details, logs, checkpoints,
// task bodies and oversized summaries are always read on demand.
type CachedRow = { stamp: string; project: string; meta: HistoryRow; link?: WorkLink };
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
  const pending = new Map<string, HistoryRow>();
  const parents = new Set<string>();
  function add(meta: HistoryRow, link?: WorkLink) {
    runs.push(meta);
    if (link && meta.outcome === 'pending') pending.set(link.self, meta);
    if (link?.parent) parents.add(link.parent);
  }
  const projects: Projects = new Map();
  const next = new Map<string, CachedRow>();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const stamp = next.size < maxCachedRows ? recordStamp(dir) : undefined;
    const cached = rows.get(dir);
    if (cached && stamp === cached.stamp && currentProject(cached.meta.cwd, projects)?.key === cached.project) {
      next.set(dir, cached);
      if (!filterCwd || cached.meta.cwd === filterCwd) add({ ...cached.meta }, cached.link);
      continue;
    }
    const record = readRecord(entry.name, projects, filterCwd);
    if (!record) continue;
    const { meta, link } = record;
    add(meta, link);
    const project = projects.get(meta.cwd);
    if (stamp && project && !meta.previousProject && !meta.unreadable && meta.ok !== null &&
        meta.goal.length + meta.summary.length + meta.cwd.length + (meta.startSha?.length ?? 0) <= 2048) {
      next.set(dir, { stamp, project: project.key, meta: { ...meta }, link });
    }
  }
  rows = next;
  for (const parent of parents) {
    const previous = pending.get(parent);
    if (previous) previous.hasSuccessor = true;
  }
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
  // Only the open detail pays for reading a session. A list hint cannot authorize
  // changes. The existing decision handler rechecks this again on acceptance.
  let unconfirmedWork: true | undefined;
  if (record.link && meta.outcome === 'pending') {
    try {
      const original = reviewRecord(runId);
      if (original.range.head !== meta.singleWork?.head) return null;
      assertLatestWorkCandidate(original, record.link.owner, record.link.key);
    } catch {
      unconfirmedWork = true;
    }
  }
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
    unconfirmedWork,
    retryTasks: result && !result.ok && !recovery ? failedRetry(runId, cwd)?.plan.tasks.map(t => t.id) : undefined,
    recoveryPath: recovery && recovery.data.mode !== 'in-place' ? recovery.data.worktreeRoot : recovery ? cwd : undefined,
    plan: result?.effectivePlan ?? plan,
    result,
    review,
    logs,
  };
}
