import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { failedRetry, interrupted } from '../../src/core/recovery.js';
import { hubHome, type Plan, type RunResult } from '../../src/core/index.js';
import type { AgentId, HistoricalRun, HistoricalRunDetail } from '../src/shared/types.js';

function runsRoot(): string {
  return join(hubHome(), 'runs');
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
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

export function listHistoricalRuns(filterCwd?: string): HistoricalRun[] {
  const root = runsRoot();
  if (!existsSync(root)) return [];

  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }

  const runs: HistoricalRun[] = [];
  for (const runId of entries) {
    const dir = join(root, runId);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const planDoc = readJsonSafe<{ cwd?: string; plan?: Plan }>(join(dir, 'plan.json'));
    if (!planDoc?.plan) continue;
    const cwd = planDoc.cwd ?? '';
    if (filterCwd && cwd !== filterCwd) continue;

    const resultDoc = readJsonSafe<RunResult>(join(dir, 'result.json')) ?? interrupted(runId, cwd)?.data;
    const totalTasks = planDoc.plan.tasks.length;
    const doneTasks = resultDoc ? resultDoc.results.filter((r) => r.ok).length : 0;
    const failedTasks = resultDoc ? resultDoc.results.filter((r) => !r.ok).length : 0;

    const reviewMeta = readJsonSafe<{ reviewer?: AgentId }>(join(dir, 'review-meta.json'));
    runs.push({
      runId,
      cwd,
      projectName: cwd ? basename(cwd) : '未知项目',
      goal: planDoc.plan.goal,
      summary: planDoc.plan.summary,
      mode: resultDoc?.mode ?? 'worktree',
      startSha: resultDoc?.startSha,
      outcome: resultDoc?.delivery?.outcome,
      verification: resultDoc?.delivery?.verification.status,
      ok: resultDoc ? resultDoc.ok : null,
      totalTasks,
      doneTasks,
      failedTasks,
      startedAt: parseRunDate(runId, dir),
      logDir: dir,
      hasReview: existsSync(join(dir, 'review.md')),
      reviewer: reviewMeta?.reviewer,
    });
  }

  runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return runs;
}

export function getHistoricalRunDetail(runId: string): HistoricalRunDetail | null {
  // Prevent path traversal via runId
  if (!/^[\w-]+$/.test(runId)) return null;
  const dir = join(runsRoot(), runId);
  if (!existsSync(dir)) return null;

  const planDoc = readJsonSafe<{ cwd?: string; plan?: Plan }>(join(dir, 'plan.json'));
  if (!planDoc?.plan) return null;

  const recovery = interrupted(runId, planDoc.cwd ?? '');
  const resultDoc = readJsonSafe<RunResult>(join(dir, 'result.json')) ?? recovery?.data;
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
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.log')) continue;
      try {
        logs[file] = readFileSync(join(dir, file), 'utf8').slice(-100_000);
      } catch {
        // Ignore unreadable log files
      }
    }
  } catch {
    // Ignore directory read failures
  }

  const cwd = planDoc.cwd ?? '';
  const totalTasks = planDoc.plan.tasks.length;
  const doneTasks = resultDoc ? resultDoc.results.filter((r) => r.ok).length : 0;
  const failedTasks = resultDoc ? resultDoc.results.filter((r) => !r.ok).length : 0;

  const reviewMeta = readJsonSafe<{ reviewer?: AgentId }>(join(dir, 'review-meta.json'));
  return {
    meta: {
      runId,
      cwd,
      projectName: cwd ? basename(cwd) : '未知项目',
      goal: planDoc.plan.goal,
      summary: planDoc.plan.summary,
      mode: resultDoc?.mode ?? 'worktree',
      startSha: resultDoc?.startSha,
      outcome: resultDoc?.delivery?.outcome,
      verification: resultDoc?.delivery?.verification.status,
      ok: resultDoc ? resultDoc.ok : null,
      totalTasks,
      doneTasks,
      failedTasks,
      startedAt: parseRunDate(runId, dir),
      logDir: dir,
      hasReview: !!review,
      reviewer: reviewMeta?.reviewer,
    },
    retryTasks: resultDoc && !resultDoc.ok && !recovery ? failedRetry(runId, cwd)?.plan.tasks.map(t => t.id) : undefined,
    recoveryPath: recovery && recovery.data.mode !== 'in-place' ? recovery.data.worktreeRoot : recovery ? cwd : undefined,
    plan: resultDoc?.effectivePlan ?? planDoc.plan,
    result: resultDoc,
    review,
    logs,
  };
}
