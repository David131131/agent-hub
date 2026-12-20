import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { failedRetry, interrupted } from '../../src/core/recovery.js';
import { hubHome, isAgentId, TASK_TYPES, type Plan, type RunResult } from '../../src/core/index.js';
import type { HistoricalRunDetail } from '../src/shared/types.js';

import { z } from 'zod';
import { PlanReviewsSchema } from '../../src/core/adaptive.js';
import { agentIdSchema } from '../../src/core/agentSchema.js';
import type { HistoryRow } from '../src/shared/history.js';

// Guard the fields consumed by the history list and its detail drawer. Keep the
// original documents (including older/extra fields) intact for recovery and retry.
const taskFields = z.object({ id: z.string(), title: z.string(), type: z.enum(TASK_TYPES) });
const planFields = z.object({
  goal: z.string().optional(),
  summary: z.string().optional(),
  tasks: z.array(taskFields),
});
const checkFields = z.object({
  name: z.string(), state: z.enum(['passed', 'failed', 'existing', 'skipped']), detail: z.string().optional(),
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
    error: z.string().optional(),
    keptWorktree: z.string().optional(),
    retries: z.array(z.object({ agent: agentIdSchema, number: z.number(), reason: z.string() })).optional(),
  })),
  delivery: z.object({
    outcome: z.enum(['completed', 'partial', 'failed', 'cancelled', 'interrupted', 'pending', 'discarded', 'reverted']),
    error: z.string().optional(),
    cleanupWarning: z.string().optional(),
    candidateDir: z.string().optional(),
    verification: z.object({
      status: z.enum(['passed', 'failed', 'unverified', 'cancelled']),
      files: z.array(z.string()),
      checks: z.array(checkFields),
      baseline: z.array(checkFields),
      repairs: z.array(z.object({ agent: agentIdSchema, errors: z.array(z.string()), error: z.string().optional() })),
      added: z.number().optional(),
      removed: z.number().optional(),
    }),
  }).optional(),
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

function parseRunDate(runId: string, fallbackDir: string): string {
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

// Legacy plans record a path only. A plan predating the directory cannot
// belong to it. Cache directory stats for this scan only, never across refreshes.
function predatesProject(planFile: string, cwd: string, births: Map<string, bigint>) {
  if (!cwd) return false;
  let birth = births.get(cwd);
  if (birth === undefined) {
    try {
      birth = statSync(cwd, { bigint: true }).birthtimeNs;
    } catch {
      birth = 0n;
    }
    births.set(cwd, birth);
  }
  if (birth <= 0n) return false;
  try {
    const file = statSync(planFile, { bigint: true });
    return (file.birthtimeNs > 0n && file.birthtimeNs < birth) || file.mtimeNs < birth;
  } catch {
    return false;
  }
}

function readRecord(runId: string, births: Map<string, bigint>, filterCwd?: string) {
  const dir = join(runsRoot(), runId);
  const planFile = join(dir, 'plan.json');
  const source = readJsonSafe<{ cwd?: string; plan?: Plan }>(planFile);
  if (source === undefined && !existsSync(join(dir, 'result.json'))) return;
  const cwd = typeof source?.cwd === 'string' ? source.cwd : '';
  if (filterCwd && cwd !== filterCwd) return;
  const previousProject = predatesProject(planFile, cwd, births);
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

export function listHistoricalRuns(filterCwd?: string): HistoryRow[] {
  let entries;
  try {
    entries = readdirSync(runsRoot(), { withFileTypes: true });
  } catch {
    return [];
  }
  const runs: HistoryRow[] = [];
  const births = new Map<string, bigint>();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const record = readRecord(entry.name, births, filterCwd);
    if (record) runs.push(record.meta);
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
