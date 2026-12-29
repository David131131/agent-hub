import { rememberCandidateState } from './candidateState.js';
import { assertProject, projectKey } from './projectIdentity.js';
import { plannedValidation } from './validationAdvice.js';
import { validationPlan } from './validation915/plan.js';
import { runWorker, type WorkerPolicy } from './permissions.js';
import { requireAdapter } from './adapters/index.js';
import { checkBudget } from './usageStore.js';
import { canHostHub, canWork, providerId, supportsRole } from './registry.js';
import { canonicalPath } from './windowsPaths.js';
import { captureDirect } from './directUndo.js';
import { workRoot } from './review.js';
import { prepareSnapshot, snapshotFingerprint } from './snapshotRun.js';
import { rm } from 'node:fs/promises';
import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { adjustableTasks, reviewNextWave, type PlanReview } from './adaptive.js';
import type { AdapterMap } from './adapters/index.js';
import { hubHome, type HubConfig } from './config.js';
import { handoff, runJournal, toolActivity, trackEdits, type WorkStep } from './journal.js';
import * as G from './git.js';
import { missingContributions, stagedResolution, type PreparedTask } from './mergeEvidence.js';
import { AssistanceDeclined, type Ask, type Interaction } from './assistance.js';
import { leadRecipient } from './leadRecipient.js';
import { TaskRescue } from './taskRescue.js';
import {
  assertRetryBase,
  failedRetry,
  interrupted,
  checkedJob,
  checkedTaskTree,
  claimPausedRun,
  trackTasks,
  directCheckpoint,
  directProgress,
  withPriorFiles,
  type DirectProgress,
} from './recovery.js';
import { diagnoseTaskFailure, runWithRetries, type TaskRetry } from './retry.js';
import { baseline, emptyReport, validateCandidate, type Delivery } from './delivery.js';
import { changes, snapshot, FileChecks, taskCheck, electronGuiScripts, type Check } from './verification.js';
import { schedule } from './scheduling.js';
import { normalizePlan } from './plan.js';
import { projectContextReader } from './context.js';
import { conflictPrompt, taskPrompt } from './prompts.js';
import { isQuotaOrRateLimitError, pickNextAgent, workerHandoffPrompt } from './quota.js';
import { assignAgent, chooseAgent, overrideFor, previewAssignments, sameModel, type RoutingSignals } from './router.js';
import { RoutingPool } from './routingSignals.js';
import type { AgentId, Plan, PlannedTask } from './types.js';
import type { TaskControls, TaskControlState } from './taskControl.js';

export type TaskStatus = 'done' | 'failed' | 'skipped' | 'merge-failed' | 'cancelled' | 'held';

export interface TaskHandoff {
  fromAgent: AgentId;
  toAgent: AgentId;
  reason: string;
  partialFiles: string[];
}

export interface TaskResult {
  task: PlannedTask;
  agent: AgentId;
  assignReason: string;
  ok: boolean;
  status: TaskStatus;
  text: string;
  error?: string;
  durationMs: number;
  filesChanged: string[];
  /** Branch kept for manual inspection when its merge failed. */
  keptBranch?: string;
  keptWorktree?: string;
  check?: Check;
  electronIssue?: 'aborted' | 'deferred';
  /** Records manual and quota-triggered handoffs in execution order. */
  handoffHistory?: TaskHandoff[];
  retries?: TaskRetry[];
  workerId?: string;
  promptChars?: number;
  /** Exact change introduced by merging this task, including conflict resolution. */
  mergedRange?: { base: string; head: string };
}

export type IsolationMode = 'worktree' | 'snapshot' | 'in-place';

export interface RunResult {
  runId: string;
  /** Wall-clock execution including waits, excluding planning and the final summary. */
  durationMs?: number;
  mode: IsolationMode;
  /** Commit before the run, for comparison and recovery. */
  startSha?: string;
  ref?: string;
  publishedSha?: string;
  reviewRoot?: string;
  snapshotFingerprint?: string;
  revertedSha?: string;
  retryOf?: string;
  /** The confirmed plan remains in plan.json. Save the effective graph together with its outcomes. */
  effectivePlan?: Plan;
  planReviews?: PlanReview[];
  results: TaskResult[];
  logDir: string;
  ok: boolean;
  delivery?: Delivery;
}

export type HubEvent =
  | {
      type: 'run-start';
      runId: string;
      mode: IsolationMode;
      logDir: string;
      startSha?: string;
      planReviews?: PlanReview[];
    }
  | { type: 'progress'; message: string; agent?: AgentId }
  | { type: 'warn'; message: string }
  | { type: 'plan-review'; plan: Plan; review: PlanReview }
  | { type: 'wave-start'; index: number; total: number; tasks: { id: string; title: string; agent: AgentId }[] }
  | { type: 'review-start'; agent: AgentId }
  | { type: 'task-step'; taskId: string; step: WorkStep }
  | { type: 'task-control'; taskId: string; control: TaskControlState }
  | { type: 'task-start'; workerId?: string; taskId: string; title: string; agent: AgentId; reason: string }
  | { type: 'task-retry'; taskId: string; retry: TaskRetry }
  | { type: 'task-output'; taskId: string; agent: AgentId; chunk: string; stream: 'stdout' | 'stderr' }
  | {
      type: 'task-handoff';
      taskId: string;
      fromAgent: AgentId;
      toAgent: AgentId;
      reason: string;
      partialFiles: string[];
    }
  | { type: 'task-prepared'; taskId: string; durationMs: number; filesChanged: string[] }
  | { type: 'task-done'; result: TaskResult }
  | { type: 'merge'; taskId: string; ok: boolean; detail: string }
  | { type: 'run-done'; result: RunResult };

export interface ExecuteOptions {
  taskReferences?: (taskId: string, member: AgentId, signal?: AbortSignal) => Promise<import('./mediaTypes.js').Upload[]>;
  /** Optional desktop host. No arbitrary browser commands or URLs leave the execution layer. */
  browserChecks?: (context: {
    dir: string; runId: string; files: string[]; round: number; signal?: AbortSignal;
    progress: (message: string) => void;
  }) => Promise<{checks: Check[]; select?: () => void}>;
  conversationId?: string;
  cwd: string;
  config: HubConfig;
  adapters: AdapterMap;
  available: Set<AgentId>;
  onEvent?: (e: HubEvent) => void;
  signal?: AbortSignal;
  /** "auto" picks worktrees when cwd is a clean git repo with at least one commit. */
  isolation?: 'auto' | IsolationMode;
  manualReview?: boolean;
  permissions?: WorkerPolicy;
  controls?: TaskControls;
  resumeRunId?: string;
  retryRunId?: string;
  adaptive?: boolean;
  planningAgent?: AgentId;
  routingPool?: RoutingPool;
  routingHistory?: RoutingSignals['history'];
  overrides?: Record<string, AgentId>;
}

export function newRunId(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(
    d.getSeconds(),
  )}-${randomBytes(2).toString('hex')}`;
}

export async function pickMode(
  cwd: string,
  wanted: ExecuteOptions['isolation'],
  warn: (m: string) => void,
): Promise<IsolationMode> {
  if (wanted === 'in-place' || wanted === 'snapshot') return wanted;
  const repo = await G.isGitRepo(cwd);
  const head = repo ? await G.headSha(cwd) : undefined;
  const root = repo && (await G.atRepoRoot(cwd));
  const clean = head && root && (await G.isClean(cwd));
  if (repo && head && clean) return 'worktree';
  const why = !repo
    ? '这个目录不是 git 仓库'
    : !root
      ? '当前项目是 Git 仓库的子目录，请打开仓库根目录以启用隔离'
      : !head
        ? '这个 git 仓库还没有任何提交'
        : '工作区有未提交的改动';
  if (wanted === 'worktree')
    throw new Error(
      `无法使用 worktree 隔离：${why}。请先保存并提交改动，或明确选择在原目录执行（CLI 添加 --in-place）。`,
    );
  warn(`${why}，任务将在原目录里依次执行（不并行）。用 \`agent-hub new\` 创建的项目自带 git，可以并行。`);
  return 'in-place';
}

/** A suspended worker gives up its slot. Resumption waits for a free slot,
 * without changing the plan's stable merge order. */
type Pause = <T>(work: () => Promise<T>) => Promise<T>;
async function pool<T>(
  items: T[],
  limit: number,
  fn: (item: T, park: Pause) => Promise<void>,
  nextReady: () => T | undefined,
) {
  const queue: Array<() => void> = [];
  let free = limit;
  let parked = 0;
  const acquire = () =>
    new Promise<void>((resolve) => {
      if (free > 0) {
        free--;
        resolve();
      } else queue.push(resolve);
    });
  const release = () => {
    const next = queue.shift();
    if (next) next();
    else free++;
  };
  // Admit work from a later batch only if a person is holding up this batch.
  // A resuming worker rejoins the same FIFO, ahead of new speculative work.
  const extra: Promise<void>[] = [];
  let failed = false;
  let failure: unknown;
  const fill = () => {
    while (!failed && parked > 0 && free > 0) {
      const item = nextReady();
      if (!item) break;
      extra.push(worker(item));
    }
  };
  const park: Pause = async (work) => {
    parked++;
    release();
    try {
      fill();
      return await work();
    } finally {
      parked--;
      await acquire();
    }
  };
  async function worker(item: T) {
    await acquire();
    try {
      if (!failed) await fn(item, park);
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      release();
      fill();
    }
  }
  await Promise.all(items.map(worker));
  // Jobs started while a sibling waited can themselves ask a question.
  for (let i = 0; i < extra.length; i++) await extra[i];
  if (failed) throw failure;
}

// In-place tasks do not have a HEAD to pin. Never continue a stale local turn
// if files changed after the assistance checkpoint.
function fileStamp(files: Map<string, string>) {
  return createHash('sha256')
    .update(JSON.stringify([...files].sort()))
    .digest('hex');
}

export async function executePlan(plan: Plan, opts: ExecuteOptions): Promise<RunResult> {
  const executionStarted = Date.now();
  const validation = normalizePlan(plan);
  if (!validation.plan) throw new Error(validation.errors.join('；'));
  plan = validation.plan;
  opts = { ...opts, available: new Set([...opts.available].filter((id) => opts.config.enabledAgents.includes(id))) };
  const { cwd, config, adapters, available, signal } = opts;
  const identity = projectKey(cwd);
  const emit = (e: HubEvent) => opts.onEvent?.(e);
  const retry = opts.retryRunId ? failedRetry(opts.retryRunId, cwd) : undefined;
  if (opts.retryRunId && (opts.resumeRunId || !retry || JSON.stringify(retry.plan) !== JSON.stringify(plan))) {
    throw new Error('失败任务记录无效，或计划已改变。请从项目历史检查原运行。');
  }
  const recovering = opts.resumeRunId ? interrupted(opts.resumeRunId, cwd) : undefined;
  if (opts.resumeRunId && (!recovering || JSON.stringify(recovering.plan) !== JSON.stringify(plan))) {
    throw new Error('运行记录无效、仍在运行或计划已改变。');
  }
  const pausedRun =
    recovering?.data.jobs && Object.values(recovering.data.jobs).some((j) => 'waiting' in j)
      ? recovering.data
      : undefined;
  const routing = opts.routingPool ?? new RoutingPool();
  const overrides = recovering?.data.overrides ?? opts.overrides;
  const history = opts.routingHistory ?? (await routing.snapshot(cwd, config)).history;
  const exhausted = new Set<AgentId>();
  const eligible = () => new Set([...available].filter((id) => !exhausted.has(providerId(id))));
  const initial = routing.signals(config, history);
  const initialSchedule = schedule(plan);
  const restoredResults = recovering?.data.results.filter(
    (r) => pausedRun || r.ok || r.status === 'cancelled' || r.status === 'held',
  ) ?? [];
  let hubCount = 0;
  for (const task of plan.tasks) {
    if (!restoredResults.some((r) => r.task.id === task.id)) {
      const assignment = assignAgent(
        task,
        config,
        available,
        { ...initial, sameModel: sameModel(initialSchedule.waves.find((w) => w.includes(task)) ?? [], task) },
        overrideFor(overrides, task.id),
      );
      if (canHostHub(assignment.agent)) hubCount++;
    }
  }
  if (pausedRun && (!opts.permissions?.assist || !opts.manualReview)) throw new Error('请在桌面端恢复协助请求。');
  const snapshotRun = pausedRun?.mode === 'snapshot' ? pausedRun : undefined;
  const runId = snapshotRun?.runId ?? newRunId();
  const logDir = join(hubHome(), 'runs', runId);
  let warning = '';
  const mode = await pickMode(cwd, opts.isolation ?? 'auto', (message) => {
    warning = message;
  });
  if (hubCount && (mode === 'in-place' || !opts.manualReview || !opts.permissions))
    throw Error('Hub Agent 只能在桌面端隔离副本中执行。请使用 Git 隔离或选择快照。');
  if (hubCount && !recovering) checkBudget(cwd, plan.tasks.length + hubCount);
  let startSha = mode === 'worktree' ? await G.headSha(cwd) : undefined;
  const ref = await G.branchRef(cwd);
  if (retry) assertRetryBase(retry, mode, startSha, ref);
  if (pausedRun && (pausedRun.mode !== mode || pausedRun.ref !== ref || pausedRun.reviewRoot !== canonicalPath(cwd)))
    throw new Error('项目目录、模式或分支已改变，不能恢复暂停的运行。');
  const checkRecipient = (request: Interaction) => {
    if (request.recipient && request.recipient.fingerprint !== leadRecipient(config, request.agent).recipient.fingerprint)
      throw new Error('原执行成员或模型已改变，请核对接收方后恢复。');
  };
  for (const job of Object.values(pausedRun?.jobs ?? {})) {
    if ('waiting' in job && !job.dismissed) checkRecipient(job.waiting);
  }
  let priorDirect: DirectProgress | undefined;
  if (pausedRun && mode === 'in-place') {
    const entries = Object.entries(pausedRun.jobs!);
    const [id, job] = entries[0];
    const current = snapshot(cwd);
    if (
      entries.length !== 1 ||
      !('waiting' in job) ||
      job.waiting.taskId !== id ||
      !available.has(job.waiting.agent) ||
      !plan.tasks.some((t) => t.id === id) ||
      job.head !== job.stamp ||
      job.head !== fileStamp(current)
    )
      throw new Error('原目录现场已改变，请检查已保留的改动。');
    priorDirect = directProgress(job.direct, pausedRun.results, current);
  }
  let publishedSha: string | undefined;
  assertProject(cwd, identity);
  mkdirSync(logDir, { recursive: true });
  if (!snapshotRun)
    writeFileSync(
      join(logDir, 'plan.json'),
      JSON.stringify({ cwd, projectKey: identity, conversationId: opts.conversationId, plan: recovering?.originalPlan ?? plan, retryOf: opts.retryRunId }, null, 2),
    );
  const worktreeRoot = workRoot(cwd, runId);
  const reviewRoot = opts.manualReview ? canonicalPath(cwd) : undefined;
  const repository = mode === 'snapshot' ? join(worktreeRoot, '_source.git-copy') : cwd;
  let publishSnapshot: Awaited<ReturnType<typeof prepareSnapshot>> | undefined;
  const target = mode !== 'in-place' ? join(worktreeRoot, '_delivery') : cwd;
  if (snapshotRun) {
    const privateRoot = join(canonicalPath(hubHome()), relative(hubHome(), worktreeRoot));
    if (
      privateRoot !== canonicalPath(worktreeRoot) ||
      !snapshotRun.snapshotFingerprint ||
      !snapshotRun.startSha ||
      !snapshotRun.resumeSha ||
      !/^[a-f0-9]{40,64}$/.test(snapshotRun.startSha) ||
      !/^[a-f0-9]{40,64}$/.test(snapshotRun.resumeSha) ||
      canonicalPath(repository) !== join(canonicalPath(worktreeRoot), '_source.git-copy') ||
      canonicalPath(target) !== join(canonicalPath(worktreeRoot), '_delivery') ||
      (await snapshotFingerprint(cwd)) !== snapshotRun.snapshotFingerprint ||
      (await G.headSha(repository)) !== snapshotRun.startSha ||
      (await G.headSha(target)) !== snapshotRun.resumeSha ||
      !(await G.isClean(target)) ||
      (await G.branchRef(target)) !== 'refs/heads/agent-hub/' + runId + '/_delivery'
    )
      throw new Error('快照或原项目已改变，停止恢复。');
    startSha = snapshotRun.startSha;
  }
  // Check every preserved directory before run-start clears the recovery cards.
  // A bad sibling must not launch another worker or lose the original question.
  if (pausedRun && mode !== 'in-place') {
    if (startSha !== pausedRun.startSha) throw new Error('原项目已提交新改动，请先核对后恢复。');
    for (const task of plan.tasks) {
      const job = pausedRun.jobs?.[task.id];
      if (!job || ('waiting' in job && job.dismissed)) continue;
      const checked = await checkedJob(cwd, task, job, repository);
      if ('waiting' in job) {
        if (job.stamp !== fileStamp(snapshot(checked.dir))) throw new Error('暂停期间任务文件发生变化，请检查保留的文件。');
        if (!available.has(job.waiting.agent) || !canWork(config, job.waiting.agent)) throw new Error('请先启用原执行成员后恢复。');
      }
    }
  }
  if (pausedRun) claimPausedRun(pausedRun, cwd, runId, logDir, worktreeRoot);
  emit({ type: 'run-start', runId, mode, logDir, startSha, planReviews: recovering?.data.planReviews });

  if (warning) emit({ type: 'warn', message: warning });
  const candidate = `agent-hub/${runId}/_delivery`;
  const delivery: Delivery = { outcome: 'failed', published: false, verification: emptyReport() };
  const held = restoredResults.filter((r) => r.status === 'held');
  if (held.length) delivery.reviewTaskIds = held.map((r) => r.task.id);
  if (priorDirect) {
    delivery.recovery = { beforeFiles: priorDirect.files, undoFiles: [], incomplete: priorDirect.incomplete };
    if (priorDirect.incomplete) emit({ type: 'warn', message: '旧检查点缺少完整的文件清单，请人工复核中断前的改动。' });
  }
  const report = delivery.verification;
  const journal = runJournal(logDir, (message) => emit({ type: 'warn', message }));
  const economy = config.workMode === 'economy';
  const contextFor = projectContextReader(cwd, economy ? 1800 : config.compactContext ? 2800 : undefined);
  const timeoutMs = config.taskTimeoutMinutes * 60_000;
  let { waves, priorWriters } = initialSchedule;
  const planner = opts.planningAgent ?? config.lead;
  const reviews: PlanReview[] = [...(recovering?.data.planReviews ?? [])];
  const requested = opts.adaptive ?? config.adaptivePlanning.enabled;
  const reviewLimit =
    mode === 'in-place'
      ? 0
      : recovering
        ? Math.min(config.adaptivePlanning.maxReviews, recovering.data.reviewLimit ?? 0)
        : requested
          ? config.adaptivePlanning.maxReviews
          : 0;
  const planState = () => ({
    effectivePlan: reviews.some((r) => r.status === 'applied') ? plan : undefined,
    planReviews: reviews.length ? [...reviews] : undefined,
  });

  let resumeSha = startSha;
  const { results, savedJobs, checkpoint, saveTask } = trackTasks(
    () => ({
      reviewRoot,
      snapshotFingerprint: publishSnapshot?.fingerprint ?? snapshotRun?.snapshotFingerprint,
      overrides,
      reviewLimit,
      ...planState(),
      worktreeRoot,
      runId,
      mode,
      startSha,
      logDir,
      ref,
      resumeSha,
      delivery,
    }),
    recovering?.data.jobs,
  );
  const reportTask = (result: TaskResult) => {
    journal.save(result);
    emit({ type: 'task-done', result });
  };
  const recordTask = (result: TaskResult, phase: string) => {
    if (saveTask(result, phase)) reportTask(result);
  };
  const progress = (message: string, agent?: AgentId) => {
    checkpoint(message);
    emit({ type: 'progress', message, agent });
  };
  const cleanup = async (path: string, branch: string) => {
    try {
      await G.removeWorktree(repository, path);
      await G.deleteBranch(repository, branch);
    } catch (err) {
      emit({ type: 'warn', message: (err as Error).message });
    }
  };
  let beforeRun: Map<string, string> | undefined;
  let saveUndo: Awaited<ReturnType<typeof captureDirect>> | undefined;
  try {
    beforeRun = mode === 'in-place' ? snapshot(cwd) : undefined;
    if (beforeRun && reviewRoot) saveUndo = await captureDirect(reviewRoot, beforeRun).catch(() => undefined);
    if (mode === 'snapshot' && !snapshotRun) {
      progress('创建隔离快照，保留未提交的改动');
      mkdirSync(worktreeRoot, { recursive: true, mode: 0o700 });
      publishSnapshot = await prepareSnapshot(cwd, repository, signal);
      startSha = resumeSha = await G.headSha(repository);
    }
    if (mode !== 'in-place') {
      if (!startSha) throw new Error('无法获取项目起始提交');
      mkdirSync(worktreeRoot, { recursive: true });
      if (recovering) {
        const data = recovering.data;
        if (
          data.mode !== mode ||
          data.startSha !== startSha ||
          data.ref !== ref ||
          !data.resumeSha ||
          !/^[0-9a-f]{40,64}$/.test(data.resumeSha) ||
          !(await G.isAncestor(repository, startSha, data.resumeSha))
        ) {
          throw new Error('原项目或分支已改变，无法安全恢复。请在历史记录检查已保留的目录。');
        }
        resumeSha = data.resumeSha;
        for (const result of restoredResults) {
          results.set(result.task.id, result);
          emit({ type: 'task-done', result });
        }
      }
      if (!snapshotRun) await G.addWorktree(repository, target, candidate, resumeSha!);
      delivery.candidate = candidate;
      delivery.candidateDir = target;
    }
    if (recovering && mode !== 'worktree' && !pausedRun)
      throw new Error('原目录运行无法安全恢复，请检查现场后重新执行。');
    if (pausedRun && mode === 'in-place') {
      for (const result of pausedRun.results) {
        results.set(result.task.id, result);
        emit({ type: 'task-done', result });
      }
    }
    progress('检查执行环境');
    const fileChecks = new FileChecks();
    const commands = await baseline(opts, recovering ? cwd : target, report, progress);
    const prepared = new Map<string, PreparedTask>();
    const completed = (id: string) => results.get(id) ?? prepared.get(id);
    for (let index = 0; index < waves.length; index++) {
      if (signal?.aborted) break;
      const wave = waves[index];
      if (wave.every((task) => results.has(task.id))) continue;
      // Every worktree in this wave starts from the project as it is now (earlier waves merged).
      const waveBase = mode !== 'in-place' ? await G.headSha(target) : undefined;
      if (mode !== 'in-place' && !waveBase) throw new Error('无法获取候选版本提交');
      const wavePhase = `执行第 ${index + 1}/${waves.length} 批任务`;
      progress(wavePhase);
      const limit = mode !== 'in-place' ? config.concurrency : 1;
      const pending = wave.filter((task) => !results.has(task.id));
      const preview = previewAssignments(
        [pending],
        config,
        eligible(),
        routing.signals(config, history),
        overrides,
        limit,
      );
      const jobs = pending.map((task) => ({
        task,
        ...preview.get(task.id)!,
        failedDep: task.dependsOn.find((d) => !results.get(d)?.ok),
      }));
      emit({
        type: 'wave-start',
        index,
        total: waves.length,
        tasks: jobs.map((j) => ({ id: j.task.id, title: j.task.title, agent: j.agent })),
      });

      const future =
        mode !== 'in-place' && opts.permissions?.assist && reviews.length >= reviewLimit
          ? waves
              .slice(index + 1)
              .flat()
              .filter((t) => !completed(t.id))
          : [];
      const nextReady = () => {
        if (signal?.aborted) return;
        // A prepared branch isn't yet in the base of a later writer's worktree.
        const i = future.findIndex((t) =>
          ![...(priorWriters.get(t.id) ?? [])].some((id) => !results.has(id)) &&
          t.dependsOn.every((id) => {
            if (results.has(id)) return results.get(id)!.ok;
            const saved = savedJobs.get(id);
            return prepared.get(id)?.ok && saved && 'ready' in saved && saved.ready.check?.state !== 'failed';
          }),
        );
        if (i === -1) return;
        const [task] = future.splice(i, 1);
        return {
          task,
          failedDep: undefined,
          ...chooseAgent(task, config, eligible(), routing.signals(config, history), overrideFor(overrides, task.id)),
        };
      };
      // Concurrent git worktree add processes can observe a sibling's directory
      // before Git writes its commondir. Queue only registration, not agent work.
      let preparing = Promise.resolve();
      const runJob = async (
        job: (typeof jobs)[number],
        transfer: (id: AgentId) => void,
        pause: Pause,
      ): Promise<PreparedTask | undefined> => {
        const { task, reason, failedDep } = job;
        const saved = savedJobs.get(task.id);
        const waiting = saved && 'waiting' in saved ? saved.waiting : undefined;
        const agent = waiting?.agent ?? job.agent;
        const workerId = agent + ' · ' + task.id;
        const base = { task, agent, workerId, assignReason: reason, filesChanged: [] as string[] };
        if (saved && 'waiting' in saved && saved.dismissed) {
          return {
            ...base,
            ok: false,
            status: 'cancelled',
            text: '',
            error: '已放弃恢复，保留原任务文件。',
            durationMs: 0,
          };
        }
        if (job.noneAvailable && !saved && !failedDep && !signal?.aborted) {
          return { ...base, ok: false, status: 'failed', text: '', error: reason, durationMs: 0 };
        }
        if (failedDep || signal?.aborted) {
          const r: TaskResult = {
            ...base,
            ok: false,
            status: signal?.aborted ? 'cancelled' : 'skipped',
            text: '',
            error: signal?.aborted ? '已取消' : `依赖的任务 ${failedDep} 没有成功，跳过`,
            durationMs: 0,
          };
          return r;
        }

        let taskBase = waveBase;
        let workDir = cwd;
        let branch: string | undefined;
        if (mode !== 'in-place') {
          branch = `agent-hub/${runId}/${task.id}`;
          workDir = join(worktreeRoot, task.id);
          mkdirSync(worktreeRoot, { recursive: true });
          try {
            if (saved) {
              const checked = await checkedJob(cwd, task, saved, repository);
              if ('waiting' in saved && saved.stamp !== fileStamp(snapshot(checked.dir)))
                throw new Error('暂停期间任务文件发生变化，请检查保留的文件。');
              branch = checked.branch;
              workDir = checked.dir;
              if ('ready' in saved) return { ...saved.ready, branch, worktree: workDir };
              taskBase = saved.head;
              if (!eligible().has(agent) || !opts.permissions?.assist)
                throw new Error('请在桌面端启用原执行成员后继续。');
              transfer(agent);
            } else {
              const taskBranch = branch;
              const added = preparing.then(() => {
                signal?.throwIfAborted();
                return G.addWorktree(repository, workDir, taskBranch, waveBase!);
              });
              preparing = added.catch(() => {});
              await added;
              // Only include the named predecessors' committed work, never a
              // waiting sibling's files. Leave final integration to the normal wave.
              for (const id of task.dependsOn) {
                if (results.has(id)) continue;
                const parent = savedJobs.get(id);
                if (!parent || !('ready' in parent)) throw new Error('前置任务尚未就绪。');
                const merged = await G.merge(workDir, parent.head, 'agent-hub: dependency ' + id);
                if (!merged.ok) {
                  // No agent has touched this fresh tree. A conflict requires
                  // normal batch integration before this task can start.
                  await G.abortMerge(workDir);
                  await cleanup(workDir, branch);
                  return;
                }
                taskBase = await G.headSha(workDir);
                if (!taskBase) throw new Error('无法核对前置任务提交。');
              }
            }
          } catch (e) {
            const r: TaskResult = {
              ...base,
              ok: false,
              status: signal?.aborted ? 'cancelled' : 'failed',
              text: '',
              error: (e as Error).message,
              durationMs: 0,
            };
            return r;
          }
        }

        let electronIssue: TaskResult['electronIssue'];
        const handoffHistory: TaskHandoff[] = [];
        const retries: TaskRetry[] = [];
        let totalDurationMs = 0;
        let currentAgent: AgentId = agent;
        const rescue = opts.controls && new TaskRescue({
          runId, taskId: task.id, projectKey: identity, opts, available: eligible,
          disabled: !branch ? '原目录没有独立副本，无法单独控制任务。'
            : recovering || retry ? '恢复或重跑期间无法单独控制任务。'
            : !opts.permissions?.assist ? '没有可用的协助通道，无法单独控制任务。' : undefined,
        });
        let promptChars = 0;
        let stopTracking: (() => void) | undefined;
        const step = (label: string, files?: string[]) => {
          const row = { time: Date.now(), agent: currentAgent, label, files: files?.slice(0, 20) };
          journal.step(task.id, row);
          emit({ type: 'task-step', taskId: task.id, step: row });
        };
        const assignment = () => ({
          workerId: currentAgent + ' · ' + task.id,
          promptChars,
          agent: currentAgent,
          electronIssue,
          assignReason: handoffHistory.length
            ? `${reason} · ${handoffHistory.map((h) => h.fromAgent).join(' → ')} → ${currentAgent}（${rescue?.enabled ? '用户确认交接' : '额度交接'}）`
            : reason,
          handoffHistory: handoffHistory.length ? handoffHistory : undefined,
          retries: retries.length ? retries : undefined,
        });
        try {
          emit({ type: 'task-start', taskId: task.id, title: task.title, agent, reason, workerId });
          if (rescue && !rescue.enabled) rescue.disable(agent, '');
          step(task.dependsOn.length ? '读取交接 · ' + task.dependsOn.join('、') : '开始执行');
          stopTracking = trackEdits(workDir, (files) => step('文件发生变化', files));
          const logFile = join(logDir, `${task.id}-${agent}.log`);
          const deps = task.dependsOn.map((d) => {
            const r = completed(d)!;
            return {
              task: r.task,
              agent: r.agent,
              text: handoff(
                r,
                config.compactContext
                  ? Math.min(economy ? 500 : 900, Math.floor((economy ? 2000 : 3500) / task.dependsOn.length))
                  : 2400,
              ),
            };
          });
          const context = contextFor([task.title, task.instructions, plan.goal || plan.summary].join('\n'));
          const buildPrompt = (worker: AgentId) => taskPrompt({
            plan,
            task,
            agent: worker,
            deps,
            projectContext: context.text,
            compact: config.compactContext,
            economy,
            validation: plannedValidation(worker, [plan.goal, task.instructions].join('\n'),
              validationPlan([plan.goal, task.instructions].join('\n'), config.verification).advice).text,
            peers: wave
              .filter((t) => t !== task)
              .slice(0, 8)
              .map((t) => t.id + ' · ' + t.title.slice(0, 80)),
            guiScripts: electronGuiScripts(workDir),
          });
          const originalPrompt = buildPrompt(agent);
          // The application log need not keep another copy of the user's private book.
          const loggedPrompt = context.memory ? originalPrompt.replace(context.memory, '（已省略项目记忆）\n') : originalPrompt;
          writeFileSync(
            logFile,
            `# ${task.id} ${task.title} → ${agent}\n${reason}\n\n## Prompt\n${loggedPrompt}\n\n## Output\n`,
          );

          const before = mode === 'in-place' ? snapshot(cwd) : undefined;
          const priorTaskFiles = before && waiting ? priorDirect?.taskFiles : undefined;
          const tried = new Set<AgentId>();
          let currentPrompt = originalPrompt;
          let restored = waiting;
          let paused = 0;
          // Never replay an original instruction without the user's answer, or
          // forward a private answer to a different provider on quota failure.
          let answered = false;
          const ask = opts.permissions?.assist;
          const hold = async <T>(request: Interaction, controller: AbortSignal, work: () => Promise<T>) => {
            const started = Date.now();
            step('等待你的协助');
            {
              const current = snapshot(workDir);
              const stamp = fileStamp(current);
              const head = mode === 'in-place' ? stamp : await G.headSha(workDir);
              if (!head) throw new Error('无法保存任务进度。');
              const direct = beforeRun && before
                ? directCheckpoint(current, beforeRun, before, priorDirect, priorTaskFiles)
                : undefined;
              savedJobs.set(task.id, { source: saved?.source ?? runId, head, stamp, waiting: request, direct });
              checkpoint('等待你的协助');
            }
            try {
              const response = await pause(async () => {
                try {
                  return await work();
                } catch (err) {
                  // A parked worker can wait for a slot after a decline. Close the
                  // request on disk now, before that slot or its siblings finish.
                  if (err instanceof AssistanceDeclined || controller.aborted) {
                    recordTask({
                      ...base,
                      ...assignment(),
                      ok: false,
                      status: 'cancelled',
                      text: '',
                      error: (err as Error).message,
                      durationMs: totalDurationMs,
                      keptBranch: branch,
                      keptWorktree: branch ? workDir : undefined,
                    }, wavePhase);
                  }
                  throw err;
                }
              });
              controller.throwIfAborted();
              transfer(currentAgent);
              step('继续执行');
              return response;
            } finally {
              paused += Date.now() - started;
            }
          };
          const assist: Ask | undefined = ask && ((request, controller) => {
            if (rescue?.enabled) rescue.ordinaryAssistance(currentAgent);
            // Keep the shared signal for GitHub requests to retain card grouping.
            const shared = signal ?? controller;
            if (rescue?.enabled) request = { ...request, recipient: rescue.identity(currentAgent) };
            return hold(request, shared, () => ask(request, shared)).then((reply) => {
              answered = true;
              rescue?.answered(currentAgent);
              return reply;
            });
          });
          const permissions = opts.permissions && { ...opts.permissions, assist };
          let run!: Awaited<ReturnType<NonNullable<AdapterMap[AgentId]>['run']>>;
          let manualRetry = false;
          let redispatched = false;

          for (;;) {
            tried.add(currentAgent);
            let streamedOut = '';
            let active = true;
            const attempt = (signal?: AbortSignal) => runWithRetries({
              agent: currentAgent,
              prompt: currentPrompt,
              timeoutMs,
              signal,
              limit: branch && !canHostHub(currentAgent) ? config.maxTaskRetries : 0,
              pausedMs: () => paused,
              canRetry: () => !answered,
              retries,
              dirtyFiles: () => safeDirty(workDir),
              onRetry: (retry, diagnostic) => {
                if (diagnostic) appendFileSync(logFile, `\n## Error\n${diagnostic}\n`);
                const action = retry.started ? '开始重试' : `${retry.reason}，${retry.delayMs / 1000} 秒后重试`;
                appendFileSync(logFile, `\n\n## ${action}（${retry.agent} · ${retry.number}/${retry.limit}）\n`);
                step(action);
                emit({ type: 'task-retry', taskId: task.id, retry });
              },
              run: (prompt, remaining) => {
                promptChars += prompt.length;
                const title = (retries.length ? '重试 · ' : '') + task.title;
                const action = {
                  title, detail: task.instructions, taskId: task.id, restored, controlled: rescue?.enabled,
                  isolatedProject: branch && opts.manualReview ? cwd : undefined,
                  references: opts.taskReferences &&
                    ((member: AgentId, signal?: AbortSignal) => opts.taskReferences!(task.id, member, signal)),
                  beforeDispatch: async () => {
                    if (redispatched) await checkedTaskTree(cwd, task.id, runId, taskBase!, repository);
                    if (waiting) checkRecipient(waiting);
                    rescue?.beforeDispatch(currentAgent);
                  },
                };
                restored = undefined;
                return runWorker(permissions, requireAdapter(adapters, currentAgent), action, prompt, {
                  usageTag: {
                    kind: 'task',
                    taskId: task.id,
                    taskType: task.type,
                    runId,
                    retry: manualRetry || !!opts.retryRunId || retries.some((r) => r.started && r.agent === currentAgent),
                    handoff: tried.size > 1,
                  },
                  cwd: workDir,
                  timeoutMs: remaining,
                  signal,
                  onOutput: (chunk, stream, tool) => {
                    if (!active || signal?.aborted) return;
                    if (
                      electronIssue !== 'aborted' &&
                      /Electron\.app\/Contents\/MacOS\/Electron exited with signal SIGABRT/.test(
                        streamedOut.slice(-100) + chunk,
                      )
                    ) {
                      electronIssue = 'aborted';
                      emit({
                        type: 'warn',
                        message: `${task.id} 启动的项目 Electron 测试异常退出。Agent Hub 仍在运行，请在交付后复核界面测试。`,
                      });
                    }
                    const activity = toolActivity(chunk, tool);
                    if (activity) step(activity);
                    streamedOut = (streamedOut + chunk).slice(-5000);
                    appendFileSync(logFile, chunk);
                    emit({ type: 'task-output', taskId: task.id, agent: currentAgent, chunk, stream });
                  },
                });
              },
            });
            const controlled = rescue?.enabled ? await rescue.attempt(currentAgent, attempt) : undefined;
            run = controlled ? controlled.result : await attempt(signal);
            active = false;
            if (run.guiDeferred && !electronIssue) {
              electronIssue = 'deferred';
              emit({ type: 'warn', message: `${task.id} 已阻止在沙盒启动 Electron 图形测试，界面行为待桌面复核。` });
            }
            totalDurationMs += run.durationMs;
            appendFileSync(
              logFile,
              `\n\n## Final message (${currentAgent})\n${run.text}\n${run.error ? `\n## Error\n${run.error}\n` : ''}`,
            );

            if (controlled && rescue) {
              const { intent } = controlled;
              if (run.ok && !intent) break;
              const issue = intent ? undefined : diagnoseTaskFailure(run);
              const request: Interaction = {
                agent: currentAgent, taskId: task.id, title: task.title,
                stableId: crypto.randomUUID(), recipient: rescue.identity(currentAgent),
                query: {
                  kind: 'manual',
                  question: issue ? issue.title + '。处理后重试此项？' : '任务已暂停。继续此项？',
                  reason: issue?.detail,
                  nextStep: '确认后在同一隔离副本发起新调用。请先核对外部操作，避免重复执行。',
                },
              };
              const decision = intent?.action === 'handoff' ? intent
                : await hold(request, signal ?? new AbortController().signal, () => rescue.wait(request, ask!, issue));
              await checkedTaskTree(cwd, task.id, runId, taskBase!, repository);
              rescue.confirm(decision);
              const next = decision.target.agent;
              const partialFiles = await safeDirty(workDir);
              manualRetry = next === currentAgent;
              redispatched = true;
              if (manualRetry) step(issue ? '用户确认重试' : '用户确认继续', partialFiles);
              else {
                transfer(next);
                const entry = { fromAgent: currentAgent, toAgent: next, reason: '用户确认交接', partialFiles };
                handoffHistory.push(entry);
                emit({ type: 'task-handoff', taskId: task.id, ...entry });
                step('用户确认交接给 ' + next, partialFiles);
                currentAgent = next;
              }
              // Do not revive the previous member's question if the host stops
              // during the next call. Require explicit recovery on this recipient.
              savedJobs.set(task.id, {
                source: runId, head: taskBase!, stamp: fileStamp(snapshot(workDir)),
                waiting: {
                  ...request, agent: currentAgent, stableId: crypto.randomUUID(), recipient: rescue.identity(currentAgent),
                  query: { kind: 'manual', question: '上一次调用中断。请先核对外部操作，再决定是否继续此项。' },
                },
              });
              checkpoint(wavePhase);
              appendFileSync(logFile, `\n\n## ${manualRetry ? '继续执行' : '用户确认交接'} · ${currentAgent}\n`);
              currentPrompt = [
                '从中断处继续。先检查当前隔离副本、git diff 和外部操作结果，保留有效改动，只完成剩余工作。',
                '不要重复执行已完成的操作。不能确认时先请求协助。只按原授权继续。',
                buildPrompt(currentAgent),
              ].join('\n');
              continue;
            }
            if (opts.controls || run.ok || answered || signal?.aborted || !isQuotaOrRateLimitError(run.error, run.text, run.stderr))
              break;
            let next: AgentId | undefined;
            if (config.smartRouting.enabled) {
              exhausted.add(providerId(currentAgent));
              const untried = new Set([...eligible()].filter((id) => !tried.has(id)));
              const fallback = chooseAgent(task, config, untried, routing.signals(config, history));
              if (!fallback.noneAvailable) next = fallback.agent;
            } else {
              next = pickNextAgent(tried, config, new Set([...available].filter(id => supportsRole(id, 'worker'))));
            }
            if (!next || canHostHub(next) !== canHostHub(currentAgent)) break;
            transfer(next);

            const partialFiles = await safeDirty(workDir);
            const handoffReason = run.error ?? '额度不足或达到速率限制';
            handoffHistory.push({ fromAgent: currentAgent, toAgent: next, reason: handoffReason, partialFiles });
            appendFileSync(
              logFile,
              `\n\n## Handoff: ${currentAgent} → ${next}\n原因：${handoffReason}\n已改动文件：${partialFiles.join(', ') || '无'}\n\n`,
            );
            emit({
              type: 'task-handoff',
              taskId: task.id,
              fromAgent: currentAgent,
              toAgent: next,
              reason: handoffReason,
              partialFiles,
            });
            currentPrompt = workerHandoffPrompt({
              originalPrompt,
              previousAgent: currentAgent,
              reason: handoffReason,
              partialOutput: run.text || streamedOut || run.stdout,
              partialFiles,
            });
            step('交接给 ' + next, partialFiles);
            currentAgent = next;
          }

          if (rescue?.enabled) rescue.disable(currentAgent, '任务正在保存或合并，无法再单独控制。');
          stopTracking();
          stopTracking = undefined;
          let filesChanged: string[] = [];
          let error = signal?.aborted ? '已取消' : run.ok ? undefined : run.error || 'Agent 执行失败';
          if (branch && !error) {
            await G.commitAll(workDir, `agent-hub(${task.id}): ${task.title} [${currentAgent}]`);
            filesChanged = await G.changedFiles(workDir, taskBase!, 'HEAD');
          } else {
            filesChanged = before ? withPriorFiles(priorTaskFiles, changes(cwd, before)) : await safeDirty(workDir);
          }
          const check = !error ? taskCheck(workDir, filesChanged, fileChecks) : undefined;
          if (check?.state === 'failed' && (!filesChanged.length || !config.verification.enabled)) error = check.detail;
          step(error ? '执行未通过' : branch ? '等待合并' : '已写入项目', filesChanged);
          const r = {
            ...base,
            ...assignment(),
            ok: !error,
            status: (signal?.aborted ? 'cancelled' : error ? 'failed' : 'done') as TaskStatus,
            text: run.text,
            error,
            check,
            durationMs: totalDurationMs,
            filesChanged,
            branch,
            worktree: branch ? workDir : undefined,
          };
          return r;
        } catch (err) {
          if (rescue?.enabled) rescue.disable(currentAgent, '任务已停止，保留隔离副本。');
          const error = (err as Error).message;
          appendFileSync(join(logDir, `${task.id}-${agent}.log`), `\n${error}\n`);
          return {
            ...base,
            ...assignment(),
            ok: false,
            status: signal?.aborted || err instanceof AssistanceDeclined ? 'cancelled' : 'failed',
            text: '',
            error,
            durationMs: totalDurationMs,
            branch,
            worktree: branch ? workDir : undefined,
            filesChanged: await safeDirty(workDir),
          };
        } finally {
          stopTracking?.();
        }
      };

      await pool(
        jobs,
        limit,
        async (job, park) => {
          const cached = prepared.get(job.task.id);
          if (cached) {
            if (job.failedDep)
              Object.assign(cached, { ok: false, status: 'skipped', error: '前置任务合并失败，保留现场。' });
            return;
          }
          const choice = chooseAgent(
            job.task,
            config,
            eligible(),
            { ...routing.signals(config, history), sameModel: sameModel(pending, job.task) },
            overrideFor(overrides, job.task.id),
          );
          let release: (() => void) | undefined;
          const reserve = (id: AgentId) => {
            release?.();
            release = routing.reserve(id);
          };
          try {
            if (!choice.noneAvailable && !job.failedDep && !signal?.aborted) reserve(choice.agent);
            const pause: Pause = async (work) => {
              if (mode === 'in-place') return work();
              release?.();
              release = undefined;
              return park(work);
            };
            const result = await runJob({ task: job.task, failedDep: job.failedDep, ...choice }, reserve, pause);
            if (!result) return;
            prepared.set(result.task.id, result);
            // Failed tasks have no merge step. Persist them while other workers are parked.
            if (mode === 'in-place' || !result.ok) {
              const { branch, worktree, ...clean } = result;
              recordTask({ ...clean, keptBranch: branch, keptWorktree: worktree }, wavePhase);
            } else if (result.branch) {
              if (result.worktree && opts.permissions?.assist) {
                const head = await G.headSha(result.worktree);
                if (head) {
                  const { branch: _branch, worktree: _worktree, ...ready } = result;
                  savedJobs.set(result.task.id, {
                    source: savedJobs.get(result.task.id)?.source ?? runId,
                    head,
                    ready,
                  });
                  checkpoint(wavePhase);
                }
              }
              emit({
                type: 'task-prepared',
                taskId: result.task.id,
                durationMs: result.durationMs,
                filesChanged: result.filesChanged,
              });
            }
          } finally {
            release?.();
          }
        },
        nextReady,
      );
      const waveResults = pending.map((t) => {
        const r = prepared.get(t.id);
        if (!r) throw new Error('任务缺少执行结果。');
        prepared.delete(t.id);
        return r;
      });
      if (mode !== 'in-place') {
        let mergeBlocked: string | undefined;
        const integrating = waveResults.filter((r) => !results.has(r.task.id));
        const siblings = new Map(wave.map((t) => [t.id, results.get(t.id)]));
        for (const r of integrating) {
          if (signal?.aborted && r.ok) Object.assign(r, { ok: false, status: 'cancelled', error: '已取消' });
          if (r.branch && r.worktree) {
            if (r.ok) {
              const merged = mergeBlocked
                ? { ok: false, detail: '前序合并无法安全中止，已保留此任务的工作目录。' }
                : await mergeBranch(
                    target,
                    r.branch,
                    r.task,
                    adapters,
                    eligible(),
                    timeoutMs,
                    signal,
                    config.lead,
                    opts.permissions,
                  ).catch((error: unknown) => {
                    mergeBlocked = (error as Error).message || '合并异常，已暂停交付。';
                    return { ok: false, detail: mergeBlocked };
                  });
              if (!merged.ok) {
                r.ok = false;
                r.status = signal?.aborted ? 'cancelled' : 'merge-failed';
                r.error = merged.detail;
              }
              const rejected = 'rejectedTree' in merged ? merged.rejectedTree : undefined;
              if (merged.ok || rejected) {
                const prior = resumeSha;
                if (merged.ok) resumeSha = await G.headSha(target);
                const head = rejected ?? resumeSha;
                if (!prior || !head) throw new Error('无法核对合并后的任务版本。');
                const range = { base: prior, head };
                if (merged.ok && prior !== head) r.mergedRange = range;
                const peers = [...siblings.values()].filter((s): s is TaskResult => !!s?.ok);
                const resolved = !!rejected || ('resolved' in merged && !!merged.resolved);
                const missing = await missingContributions(target, r, range, peers, resolved);
                // A rejected resolution was rolled back, even if its staged text contained both contributions.
                if (rejected && !missing.size) missing.set(r.task.id, r.filesChanged);
                for (const [id, files] of missing) {
                  const pending = integrating.find((task) => task.task.id === id);
                  const change = {
                    status: 'held' as const,
                    ok: false,
                    error: '合并后未能确认以下改动，请对照原任务复核：' + files.join('、'),
                    keptBranch: pending?.branch,
                    keptWorktree: pending?.worktree,
                  };
                  if (pending) Object.assign(pending, change);
                  const earlier = results.get(id);
                  if (earlier) Object.assign(earlier, change);
                  (delivery.reviewTaskIds ??= []).push(id);
                }
              }
              emit({ type: 'merge', taskId: r.task.id, ok: r.ok, detail: r.error ?? merged.detail });
            }
            if (!r.ok) {
              r.keptBranch = r.branch;
              r.keptWorktree = r.worktree;
            }
          }
          const { branch: _b, worktree: _w, ...clean } = r;
          saveTask(clean, wavePhase);
          siblings.set(clean.task.id, clean);
        }
        // A later resolver may drop an earlier contribution. Do not delete its
        // source branch or announce completion until the entire wave is integrated.
        for (const r of integrating) {
          reportTask(results.get(r.task.id)!);
          if (r.ok && r.worktree && r.branch) await cleanup(r.worktree, r.branch);
        }
        if (mergeBlocked) throw new Error(mergeBlocked);
      }

      if (
        signal?.aborted ||
        reviews.length >= reviewLimit ||
        index + 1 >= waves.length ||
        !waveResults.some((r) => r.status !== 'skipped') ||
        !adjustableTasks(plan, results).size
      )
        continue;
      if (reviews.some((r) => r.status === 'unavailable')) continue;
      const entry: PlanReview = {
        afterWave: index + 1,
        agent: planner,
        status: 'interrupted',
        reason: '复核中断，沿用原计划',
        changes: [],
      };
      // Charge the slot before awaiting the model. Recovery must not repeat an in-flight review.
      reviews.push(entry);
      progress(`Lead 正在复核第 ${index + 1} 批结果（${reviews.length}/${reviewLimit}）`, planner);
      let review = entry;
      if (!eligible().has(planner) || routing.signals(config, history).remaining?.[planner] === 0) {
        review = { ...entry, status: 'unavailable', reason: 'Lead 暂不可用或额度已用完，沿用原计划' };
      } else {
        const next = await reviewNextWave({
          plan,
          results,
          waveIds: waveResults.map((r) => r.task.id),
          afterWave: index + 1,
          adapter: requireAdapter(adapters, planner),
          signal,
          timeoutMs,
        });
        if (!signal?.aborted) {
          review = next.review;
          if (review.status === 'applied') {
            plan = next.plan;
            // Only unstarted tasks can gain prerequisites, so past waves keep their indices.
            ({ waves, priorWriters } = schedule(plan));
          }
        }
      }
      reviews[reviews.length - 1] = review;
      checkpoint('已记录批次复核');
      emit({ type: 'plan-review', plan, review });
    }
    const tasks = [...results.values()];
    if (!signal?.aborted && tasks.some((t) => t.ok)) {
      progress('核对候选版本');
      await validateCandidate({
        opts: { ...opts, available: eligible() },
        dir: target,
        before: beforeRun,
        recovery: delivery.recovery,
        reviewTaskIds: delivery.reviewTaskIds,
        base: startSha,
        report,
        commands,
        fileChecks,
        tasks,
        logDir,
        progress,
      });
      const verified = startSha && !signal?.aborted ? await G.headSha(target) : undefined;
      if (reviewRoot && mode !== 'in-place' && startSha && verified && verified !== startSha && report.files.length) {
        delivery.comparison = { mode, base: startSha, head: verified, incomplete: tasks.some((t) => !t.ok) };
      }
      if (report.status === 'failed')
        delivery.error = startSha ? '验收未通过，已停止交付' : '原目录验收未通过，改动仍在原处';
      else if (!signal?.aborted) {
        if (startSha) {
          if (!verified || !(await G.isClean(target))) throw new Error('候选版本仍有未提交内容，已暂停交付');
          if (reviewRoot) {
            if (!delivery.comparison) throw new Error('没有可供审阅的文件改动。');
            await rememberCandidateState(target, logDir, delivery.comparison.head, report.files);
            await G.rememberCandidateIgnored(target, logDir, delivery.comparison.head);
            delivery.outcome = 'pending';
            progress('候选版本已保存，等待人工审阅');
          } else {
            if (delivery.reviewTaskIds?.length) throw new Error('存在待复核的任务改动，已保留分支并停止自动交付。');
            progress('更新原项目');
            assertProject(cwd, identity);
            if (publishSnapshot) await publishSnapshot.publish(verified);
            else {
              await G.publish(cwd, startSha, ref, verified);
              publishedSha = verified;
            }
          }
        }
        if (delivery.outcome !== 'pending') {
          delivery.published = true;
          delivery.outcome = tasks.every((t) => t.ok) ? 'completed' : 'partial';
        }
      }
    }
    if (
      delivery.candidate &&
      (delivery.published ||
        (!tasks.some((t) => t.ok) && (await G.isClean(target)) && (await G.headSha(target)) === startSha))
    ) {
      await cleanup(target, candidate);
      delete delivery.candidate;
      delete delivery.candidateDir;
      if (mode === 'snapshot' && delivery.published && tasks.every((t) => t.ok) && !existsSync(target)) {
        await rm(repository, { recursive: true, force: true }).catch(() =>
          emit({ type: 'warn', message: '快照副本已保留' }),
        );
        await rm(join(worktreeRoot, 'delivery.patch'), { force: true }).catch(() => {});
      }
    }
  } catch (err) {
    delivery.error = (err as Error).message;
  }
  if (signal?.aborted && !delivery.published) {
    delivery.outcome = 'cancelled';
    report.status = 'cancelled';
  }
  // A failed or stopped in-place worker can still have written files.
  if (beforeRun && reviewRoot) {
    try {
      const currentFiles = changes(cwd, beforeRun);
      report.files = withPriorFiles(delivery.recovery?.beforeFiles, currentFiles);
      if (saveUndo && currentFiles.length) {
        delivery.undoKey = await saveUndo(logDir, currentFiles);
        if (delivery.recovery) delivery.recovery.undoFiles = currentFiles;
      }
    } catch {
      delivery.cleanupWarning = '无法为本次改动保存完整恢复点，请手动检查项目文件。';
    }
  }
  const ordered = plan.tasks.map((task): TaskResult => {
    const done = results.get(task.id);
    if (done?.ok && !delivery.published && delivery.outcome !== 'pending') {
      return {
        ...done,
        ok: false,
        status: signal?.aborted ? 'cancelled' : 'held',
        error: delivery.error || (signal?.aborted ? '已取消' : '尚未交付'),
        keptBranch: delivery.candidate,
        keptWorktree: delivery.candidateDir,
      };
    }
    if (done) return done;
    const path = join(worktreeRoot, task.id);
    const keptWorktree = existsSync(path) ? path : undefined;
    return {
      task,
      agent: task.agent ?? config.routing[task.type] ?? config.lead,
      assignReason: '中断',
      ok: false,
      text: '',
      durationMs: 0,
      filesChanged: [],
      status: signal?.aborted ? 'cancelled' : 'failed',
      error: delivery.error || '未执行',
      keptWorktree,
      keptBranch: keptWorktree ? `agent-hub/${runId}/${task.id}` : undefined,
    };
  });
  const result: RunResult = {
    runId,
    mode,
    startSha: mode === 'snapshot' ? undefined : startSha,
    ref,
    publishedSha,
    reviewRoot,
    snapshotFingerprint: reviewRoot ? (publishSnapshot?.fingerprint ?? snapshotRun?.snapshotFingerprint) : undefined,
    retryOf: opts.retryRunId,
    durationMs: Math.max(0, Date.now() - executionStarted),
    ...planState(),
    results: ordered,
    logDir,
    ok: delivery.outcome === 'completed',
    delivery,
  };
  for (const r of ordered) {
    journal.save(r);
    journal.step(r.task.id, { time: Date.now(), agent: r.agent, label: '交付状态 · ' + r.status });
  }
  const file = join(logDir, 'result.json');
  writeFileSync(file + '.tmp', JSON.stringify(result, null, 2));
  renameSync(file + '.tmp', file);
  emit({ type: 'run-done', result });
  return result;
}

async function safeDirty(cwd: string): Promise<string[]> {
  return (await G.isGitRepo(cwd)) ? G.dirtyFiles(cwd) : [];
}

/** Let an enabled resolver try a conflict once, then abort and preserve both branches. */
async function mergeBranch(
  cwd: string,
  branch: string,
  task: PlannedTask,
  adapters: AdapterMap,
  available: Set<AgentId>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  lead: AgentId,
  permissions?: WorkerPolicy,
): Promise<{ ok: boolean; detail: string; resolved?: boolean; rejectedTree?: string }> {
  const m = await G.merge(cwd, branch, `agent-hub: merge ${task.id} ${task.title}`);
  if (m.ok) return { ok: true, detail: '已合入候选版本' };
  if (!m.conflicts.length) {
    await G.abortMerge(cwd);
    return { ok: false, detail: `合并失败：${m.error}` };
  }
  const resolver = [lead, ...available].find(id => available.has(id) && supportsRole(id, 'worker'));
  if (resolver && !signal?.aborted) {
    const resolution = await runWorker(
      permissions,
      requireAdapter(adapters, resolver),
      { title: '解决冲突 · ' + task.title, detail: m.conflicts.join('、') },
      conflictPrompt(branch, m.conflicts),
      { usageTag: { kind: 'conflict', taskId: task.id, taskType: task.type }, cwd, timeoutMs, signal },
    ).catch(() => undefined);
    if (resolution?.ok && !signal?.aborted && !(await G.unmergedFiles(cwd)).length) {
      if (await G.finishMerge(cwd)) {
        return { ok: true, resolved: true, detail: `有冲突（${m.conflicts.join(', ')}），已由 ${resolver} 解决并合入候选版本` };
      }
      // Git may reject a staged resolution (e.g. blank-at-eof). Inspect it before discarding the index.
      try {
        return { ok: false, rejectedTree: await stagedResolution(cwd), detail: '冲突处理结果未能提交，已保留任务分支供复核。' };
      } finally {
        await G.abortMerge(cwd);
      }
    }
  }
  await G.abortMerge(cwd);
  return {
    ok: false,
    detail: `合并冲突未能自动解决（${m.conflicts.join(', ')}）。改动保留在分支 ${branch}，可以手动合并。`,
  };
}
