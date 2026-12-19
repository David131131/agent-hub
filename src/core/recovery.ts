import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizePlan } from './plan.js';
import { truncate } from './json.js';
import { hubHome } from './config.js';
import type { RunResult } from './executor.js';
import type { AgentId, Plan } from './types.js';

export interface Checkpoint extends RunResult {
  pid: number;
  overrides?: Record<string, AgentId>;
  worktreeRoot: string;
  phase: string;
  resumeSha?: string;
}

// Recover only after the writing process exited. Never attach to a live CLI run.
export function interrupted(runId: string, cwd: string): { plan: Plan; data: Checkpoint } | undefined {
  if (!/^\d{8}-\d{6}-[a-f0-9]+$/.test(runId)) return;
  const dir = join(hubHome(), 'runs', runId);
  if (existsSync(join(dir, 'result.json'))) return;
  try {
    const { cwd: original, plan } = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
    if (!original || resolve(cwd) !== resolve(original)) return;
    const data: Checkpoint = JSON.parse(readFileSync(join(dir, 'checkpoint.json'), 'utf8'));
    if (data.runId !== runId || !data.delivery || !Number.isInteger(data.pid) || data.pid <= 0) return;
    try {
      process.kill(data.pid, 0);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return;
    }
    data.delivery.outcome = 'interrupted';
    data.delivery.error = '上次运行中断 · ' + data.phase;
    return { plan, data };
  } catch {
    return;
  }
}

export interface FailedRetry {
  plan: Plan;
  ref: string;
  base: string;
}

/** A finished run is retried in a new copy. Neither the old candidate nor its dirty task copies are applied. */
export function failedRetry(runId: string, cwd: string): FailedRetry | undefined {
  if (!/^\d{8}-\d{6}-[a-f0-9]+$/.test(runId)) return;
  const dir = join(hubHome(), 'runs', runId);
  try {
    const source = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
    if (!source.cwd || resolve(source.cwd) !== resolve(cwd)) return;
    const plan = normalizePlan(source.plan).plan;
    const run: RunResult = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
    const delivery = run.delivery;
    if (!plan || run.runId !== runId || run.mode !== 'worktree' || run.ok || !delivery || delivery.error) return;
    if (delivery.published ? delivery.outcome !== 'partial' : delivery.outcome !== 'failed') return;

    // Older versions stored the branch and last merged commit only in the checkpoint.
    let ref = run.ref;
    let base = delivery.published ? run.publishedSha : run.startSha;
    if (ref === undefined || !base) {
      const checkpoint: Checkpoint = JSON.parse(readFileSync(join(dir, 'checkpoint.json'), 'utf8'));
      if (checkpoint.runId !== runId || checkpoint.startSha !== run.startSha) return;
      ref = checkpoint.ref;
      if (delivery.published && !delivery.verification.repairs.length) base = checkpoint.resumeSha;
    }
    if (typeof ref !== 'string' || !base || !/^[a-f0-9]{40,64}$/.test(base)) return;
    const results = new Map(run.results.map((r) => [r.task.id, r]));
    if (results.size !== plan.tasks.length || run.results.length !== results.size) return;
    const done = new Set<string>();
    for (const t of plan.tasks) {
      const result = results.get(t.id);
      if (!result || JSON.stringify(result.task) !== JSON.stringify(t)) return;
      if (result.ok && result.status === 'done' && delivery.published) done.add(t.id);
      else if (result.ok || !['failed', 'merge-failed', 'skipped'].includes(result.status)) return;
    }
    if (!run.results.some((r) => r.status === 'failed' || r.status === 'merge-failed')) return;
    if (plan.tasks.some((t) => done.has(t.id) && t.dependsOn.some((id) => !done.has(id)))) return;

    const tasks = plan.tasks
      .filter((t) => !done.has(t.id))
      .map((task) => {
        const context = task.dependsOn
          .filter((id) => done.has(id))
          .map((id) => {
            const dep = results.get(id)!;
            return `${id}（${dep.task.title}）\n${truncate(dep.text || '已完成', 2500)}`;
          });
        return {
          ...task,
          dependsOn: task.dependsOn.filter((id) => !done.has(id)),
          instructions: context.length
            ? `${task.instructions}\n\n已交付的依赖已在当前项目中，无需重新执行。\n${context.join('\n\n')}`
            : task.instructions,
        };
      });
    const subset = normalizePlan({ ...plan, tasks }).plan;
    if (subset) return { plan: subset, ref, base };
  } catch {
    // Missing or inconsistent historical data cannot authorize repeating a task.
  }
}

export function assertRetryBase(retry: FailedRetry, mode: string, head?: string, ref?: string) {
  if (mode !== 'worktree' || retry.base !== head || retry.ref !== ref) {
    throw new Error('项目版本、分支或工作区已变化。请检查保留的现场，按当前项目重新制定计划。');
  }
}
