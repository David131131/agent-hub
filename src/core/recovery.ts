import { assertRunProject } from './projectIdentity.js';
import { relative } from 'node:path';
import { canonicalPath } from './windowsPaths.js';
import { objectId, workRoot } from './review.js';
import { questionSchema, type AssistanceHistory, type Interaction } from './assistance.js';
import { isAgentId } from './registry.js';
import * as G from './git.js';
import type { TaskResult } from './executor.js';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizePlan, planWaves } from './plan.js';
import { applyProposal, PlanReviewsSchema } from './adaptive.js';
import { handoff } from './journal.js';
import { hubHome } from './config.js';
import { atomicJson } from './configFiles.js';
import type { RunResult } from './executor.js';
import type { AgentId, Plan } from './types.js';

// Save only changed names. The job stamp covers the entire in-place snapshot,
// including pre-existing dirty files, without logging their contents.
export interface DirectProgress {
  files: string[];
  taskFiles: string[];
  incomplete?: boolean;
}

// Save task identities, never permission grants, credentials or selected local file contents.
export type SavedJob = { source: string; head: string } & (
  { waiting: Interaction; stamp: string; dismissed?: boolean; direct?: DirectProgress } | { ready: TaskResult }
);

export function directProgress(
  saved: DirectProgress | undefined,
  results: TaskResult[],
  current: Map<string, string>,
): DirectProgress {
  // Older checkpoints only knew the files of already completed tasks.
  const progress = saved ?? {
    files: [...new Set(results.flatMap((r) => r.filesChanged))],
    taskFiles: [],
    incomplete: true,
  };
  const valid = (name: string) => {
    if (typeof name !== 'string' || /[\\\0]|^[a-z]:/i.test(name)) return false;
    const parts = name.split('/');
    return parts.every((p, i) =>
      p && p !== '.' && p !== '..' && (!i || !current.has(parts.slice(0, i).join('/'))),
    );
  };
  if (
    !Array.isArray(progress.files) || !Array.isArray(progress.taskFiles) ||
    !progress.files.every(valid) ||
    (progress.incomplete !== undefined && typeof progress.incomplete !== 'boolean')
  ) throw new Error('中断前的改动清单无效，请先复核项目文件。');
  const names = new Set(progress.files);
  if (!progress.taskFiles.every((f) => names.has(f))) throw new Error('中断前的任务清单无效，请先复核项目文件。');
  return progress;
}

export function withPriorFiles(prior: string[] | undefined, files: string[]) {
  return prior?.length ? [...new Set([...prior, ...files])] : files;
}

export function directCheckpoint(
  current: Map<string, string>,
  runStart: Map<string, string>,
  taskStart: Map<string, string>,
  prior: DirectProgress | undefined,
  priorTaskFiles: string[] | undefined,
): DirectProgress {
  const delta = (before: Map<string, string>) =>
    [...new Set([...before.keys(), ...current.keys()])].filter((f) => before.get(f) !== current.get(f));
  const taskFiles = withPriorFiles(priorTaskFiles, delta(taskStart));
  return {
    files: withPriorFiles(prior?.files, withPriorFiles(delta(runStart), taskFiles)),
    taskFiles,
    incomplete: prior?.incomplete,
  };
}

export async function checkedJob(cwd: string, task: Plan['tasks'][number], saved: SavedJob, repository = cwd) {
  const checked = await checkedTaskTree(cwd, task.id, saved.source, saved.head, repository);
  if ('ready' in saved && !(await G.isClean(checked.dir))) throw new Error('待合并的任务已发生变化。');
  return checked;
}

export async function checkedTaskTree(cwd: string, taskId: string, source: string, head: string, repository: string) {
  if (!/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(source) || !objectId.test(head)) throw new Error('暂停记录无效。');
  const dir = join(workRoot(cwd, source), taskId);
  const branch = 'agent-hub/' + source + '/' + taskId;
  const home = hubHome();
  const changed = () => new Error('暂停任务的工作目录或分支发生变化，请先检查现场。');
  if (canonicalPath(dir) !== join(canonicalPath(home), relative(home, dir))) throw changed();
  // Read root, branch and commit together, then independently check the
  // owning repository. Never reuse this result across a user decision.
  const revision = await G.rootRevision(dir);
  if (!revision || revision.ref !== 'refs/heads/' + branch || revision.head !== head ||
      !(await G.hasBranchAt(repository, branch, head))) throw changed();
  return { dir, branch };
}

export interface Checkpoint extends RunResult {
  jobs?: Record<string, SavedJob>;
  pid: number;
  reviewLimit?: number;
  overrides?: Record<string, AgentId>;
  worktreeRoot: string;
  phase: string;
  resumeSha?: string;
}

type RunState = Omit<Checkpoint, 'results' | 'phase' | 'jobs' | 'pid' | 'ok'>;

/** Waiting and terminal states must never coexist in the same on-disk checkpoint. */
export function trackTasks(
  state: () => RunState,
  saved: Checkpoint['jobs'],
) {
  const results = new Map<string, TaskResult>();
  const savedJobs = new Map<string, SavedJob>(Object.entries(saved ?? {}));
  const checkpoint = (phase: string) => {
    const data = state();
    const file = join(data.logDir, 'checkpoint.json');
    const next: Checkpoint = {
      ...data,
      pid: process.pid,
      phase,
      jobs: savedJobs.size ? Object.fromEntries(savedJobs) : undefined,
      results: [...results.values()],
      ok: false,
    };
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(file + '.tmp', file);
  };
  const saveTask = (result: TaskResult, phase: string) => {
    if (results.has(result.task.id)) return false;
    savedJobs.delete(result.task.id);
    results.set(result.task.id, result);
    checkpoint(phase);
    return true;
  };
  return { results, savedJobs, checkpoint, saveTask };
}

// A saved effective graph must be reproducible from the original plan and the recorded edits.
function verifiedPlan(original: unknown, data: RunResult): Plan | undefined {
  let plan = normalizePlan(original).plan;
  if (!plan) return;
  const reviews = PlanReviewsSchema.safeParse(data.planReviews ?? []);
  if (!reviews.success) return;
  const edits = reviews.data.filter((r) => r.status === 'applied');
  if (!edits.length) return data.effectivePlan ? undefined : plan;
  if (!data.effectivePlan) return;
  for (const { afterWave, reason, changes } of edits) {
    const waves = planWaves(plan);
    if (!Number.isInteger(afterWave) || afterWave < 1 || afterWave >= waves.length) return;
    const finished = new Set(
      waves
        .slice(0, afterWave)
        .flat()
        .map((t) => t.id),
    );
    if (changes.some((c) => finished.has(c.taskId))) return;
    const replay = applyProposal(plan, new Map(), { reason, changes });
    if (JSON.stringify(replay.changes) !== JSON.stringify(changes)) return;
    plan = replay.plan;
  }
  return JSON.stringify(plan) === JSON.stringify(data.effectivePlan) ? plan : undefined;
}

// Recover only after the writing process exited. Never attach to a live CLI run.
export function interrupted(
  runId: string,
  cwd: string,
): { plan: Plan; originalPlan: Plan; data: Checkpoint } | undefined {
  if (!/^\d{8}-\d{6}-[a-f0-9]+$/.test(runId)) return;
  const dir = join(hubHome(), 'runs', runId);
  if (existsSync(join(dir, 'result.json')) || existsSync(join(dir, 'resumed.json'))) return;
  try {
    const planFile = join(dir, 'plan.json');
    const { cwd: original, plan, projectKey } = JSON.parse(readFileSync(planFile, 'utf8'));
    if (!original || resolve(cwd) !== resolve(original)) return;
    assertRunProject(cwd, planFile, projectKey);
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
    if (
      data.reviewLimit !== undefined &&
      (!Number.isInteger(data.reviewLimit) || data.reviewLimit < 0 || data.reviewLimit > 5)
    )
      return;
    const effective = verifiedPlan(plan, data);
    if (!effective || !Array.isArray(data.results)) return;
    const tasks = new Map(effective.tasks.map((task) => [task.id, task]));
    if (data.results.some((r) => JSON.stringify(tasks.get(r.task.id)) !== JSON.stringify(r.task))) return;
    // Validate both in-place and isolated jobs before scheduling *any* work.
    for (const [id, job] of Object.entries(data.jobs ?? {})) {
      if (!tasks.has(id) || !/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(job.source) || data.results.some((r) => r.task.id === id))
        return;
      if ('waiting' in job) {
        const w = job.waiting;
        if (
          'ready' in job ||
          (job.dismissed !== undefined && typeof job.dismissed !== 'boolean') ||
          (w.stableId !== undefined && (typeof w.stableId !== 'string' || w.stableId.length > 80)) ||
          !isAgentId(w.agent) ||
          w.taskId !== id ||
          typeof w.title !== 'string' ||
          !questionSchema.safeParse(w.query).success ||
          !/^[a-f0-9]{64}$/.test(job.stamp) ||
          (w.sessionId !== undefined && (typeof w.sessionId !== 'string' || w.sessionId.length > 180))
        )
          return;
      } else if (
        !job.ready.ok ||
        !isAgentId(job.ready.agent) ||
        JSON.stringify(job.ready.task) !== JSON.stringify(tasks.get(id))
      )
        return;
    }
    const paused = Object.values(data.jobs ?? {}).filter((j) => 'waiting' in j);
    if (paused.length && paused.every((j) => j.dismissed)) return;
    return { plan: effective, originalPlan: plan, data };
  } catch {
    return;
  }
}

// Claim the original question only after checking every preserved directory. New
// worktree/in-place runs keep the original checkpoint intact for inspection.
export function claimPausedRun(source: Checkpoint, cwd: string, runId: string, logDir: string, worktreeRoot: string) {
  const latest = interrupted(source.runId, cwd)?.data;
  if (!latest || JSON.stringify(latest) !== JSON.stringify(source)) throw new Error('该运行已恢复或现场已改变。');
  const original = join(hubHome(), 'runs', source.runId);
  const record = JSON.parse(readFileSync(join(original, 'checkpoint.json'), 'utf8')) as Checkpoint;
  // A snapshot stays in its original directory. Its new live PID excludes subsequent resumes.
  atomicJson(join(logDir, 'checkpoint.json'), { ...record, runId, logDir, worktreeRoot, pid: process.pid });
  if (runId !== source.runId) {
    writeFileSync(join(original, 'resumed.json'), JSON.stringify({ runId }), { flag: 'wx', mode: 0o600 });
  }
}

// Dismissing a card must also affect recovery through project history, even after a second restart.
// Only modify the existing checkpoint of a stopped run. Never delete its branch or files.
export function dismissInterrupted(runId: string, cwd: string, ids: string[]) {
  const record = interrupted(runId, cwd);
  if (!record || !ids.length) return;
  const file = join(hubHome(), 'runs', runId, 'checkpoint.json');
  const snapshot: Checkpoint = JSON.parse(readFileSync(file, 'utf8'));
  if (snapshot.runId !== runId || snapshot.pid !== record.data.pid) throw new Error('运行现场已改变，请重新打开项目。');
  let changed = false;
  for (const id of ids) {
    if (!snapshot.jobs || !Object.hasOwn(snapshot.jobs, id)) continue;
    const job = snapshot.jobs[id];
    if ('waiting' in job && !job.dismissed && job.waiting.taskId === id) {
      job.dismissed = true;
      changed = true;
    }
  }
  if (!changed) return;
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
}

// The desktop may persist a decision just before the host stops. Never match by task ID
// alone: a task can ask several questions and later runs can reuse a plan.
export function reconcileInterrupted(runId: string, cwd: string, history: readonly AssistanceHistory[]): void {
  const closed = history.filter((h) =>
    h?.stableId && Array.isArray(h.participants) && ['declined', 'cancelled', 'dismissed'].includes(h.outcome),
  );
  if (!closed.length) return;
  const jobs = interrupted(runId, cwd)?.data.jobs;
  if (!jobs) return;
  const ids = new Set<string>();
  for (const decision of closed) {
    const matches = decision.participants.flatMap((p) => {
      const job = p?.taskId && Object.hasOwn(jobs, p.taskId) && jobs[p.taskId];
      return job && 'waiting' in job && job.waiting.agent === p.agent && job.waiting.query.kind === decision.kind
        ? [job.waiting]
        : [];
    });
    // A shared GitHub card takes its stable ID from the first participant.
    if (!matches.some((w) => w.stableId === decision.stableId)) continue;
    for (const w of matches) {
      if (w.taskId && (decision.kind === 'github' || w.stableId === decision.stableId)) ids.add(w.taskId);
    }
  }
  if (ids.size) dismissInterrupted(runId, cwd, [...ids]);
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
    const planFile = join(dir, 'plan.json');
    const source = JSON.parse(readFileSync(planFile, 'utf8'));
    if (!source.cwd || resolve(source.cwd) !== resolve(cwd)) return;
    assertRunProject(cwd, planFile, source.projectKey);
    const run: RunResult = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
    const plan = verifiedPlan(source.plan, run);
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
            return `${id}（${dep.task.title}）\n${handoff(dep, 900)}`;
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
