import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type { AdapterMap } from './adapters/index.js';
import { hubHome, type HubConfig } from './config.js';
import * as G from './git.js';
import { planWaves } from './plan.js';
import { conflictPrompt, readProjectContext, taskPrompt } from './prompts.js';
import { isQuotaOrRateLimitError, pickNextAgent, workerHandoffPrompt } from './quota.js';
import { assignAgent } from './router.js';
import type { AgentId, Plan, PlannedTask } from './types.js';

export type TaskStatus = 'done' | 'failed' | 'skipped' | 'merge-failed';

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
  /** Recorded when the task was handed off mid-run due to quota/rate limits. */
  handoffHistory?: TaskHandoff[];
}

export type IsolationMode = 'worktree' | 'in-place';

export interface RunResult {
  runId: string;
  mode: IsolationMode;
  /** Commit before the run (worktree mode). `git reset --hard <startSha>` undoes the run. */
  startSha?: string;
  results: TaskResult[];
  logDir: string;
  ok: boolean;
}

export type HubEvent =
  | { type: 'run-start'; runId: string; mode: IsolationMode; logDir: string; startSha?: string }
  | { type: 'warn'; message: string }
  | { type: 'wave-start'; index: number; total: number; tasks: { id: string; title: string; agent: AgentId }[] }
  | { type: 'task-start'; taskId: string; title: string; agent: AgentId; reason: string }
  | { type: 'task-output'; taskId: string; agent: AgentId; chunk: string; stream: 'stdout' | 'stderr' }
  | { type: 'task-handoff'; taskId: string; fromAgent: AgentId; toAgent: AgentId; reason: string; partialFiles: string[] }
  | { type: 'task-done'; result: TaskResult }
  | { type: 'merge'; taskId: string; ok: boolean; detail: string }
  | { type: 'run-done'; result: RunResult };

export interface ExecuteOptions {
  cwd: string;
  config: HubConfig;
  adapters: AdapterMap;
  available: Set<AgentId>;
  onEvent?: (e: HubEvent) => void;
  signal?: AbortSignal;
  /** "auto" picks worktrees when cwd is a clean git repo with at least one commit. */
  isolation?: 'auto' | IsolationMode;
}

export function newRunId(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(
    d.getSeconds(),
  )}-${randomBytes(2).toString('hex')}`;
}

async function pickMode(cwd: string, wanted: ExecuteOptions['isolation'], warn: (m: string) => void): Promise<IsolationMode> {
  if (wanted === 'in-place') return 'in-place';
  const repo = await G.isGitRepo(cwd);
  const head = repo ? await G.headSha(cwd) : undefined;
  const clean = head ? await G.isClean(cwd) : false;
  if (repo && head && clean) return 'worktree';
  const why = !repo
    ? '这个目录不是 git 仓库'
    : !head
      ? '这个 git 仓库还没有任何提交'
      : '工作区有未提交的改动';
  if (wanted === 'worktree') throw new Error(`无法使用 worktree 隔离：${why}。`);
  warn(`${why}，任务将在原目录里依次执行（不并行）。用 \`agent-hub new\` 创建的项目自带 git，可以并行。`);
  return 'in-place';
}

/** Run up to `limit` jobs at a time, keeping result order. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function executePlan(plan: Plan, opts: ExecuteOptions): Promise<RunResult> {
  const { cwd, config, adapters, available, signal } = opts;
  const emit = (e: HubEvent) => opts.onEvent?.(e);
  const runId = newRunId();
  const logDir = join(hubHome(), 'runs', runId);
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd, plan }, null, 2));

  const mode = await pickMode(cwd, opts.isolation ?? 'auto', (message) => emit({ type: 'warn', message }));
  const startSha = mode === 'worktree' ? await G.headSha(cwd) : undefined;
  const repoKey = `${basename(cwd)}-${createHash('sha1').update(cwd).digest('hex').slice(0, 8)}`;
  const worktreeRoot = join(hubHome(), 'worktrees', repoKey, runId);
  emit({ type: 'run-start', runId, mode, logDir, startSha });

  const projectContext = readProjectContext(cwd);
  const timeoutMs = config.taskTimeoutMinutes * 60_000;
  const results = new Map<string, TaskResult>();
  const waves = planWaves(plan);

  for (const [index, wave] of waves.entries()) {
    // Every worktree in this wave starts from the project as it is now (earlier waves merged).
    const waveBase = mode === 'worktree' ? await G.headSha(cwd) : undefined;
    const jobs = wave.map((task) => {
      const failedDep = task.dependsOn.find((d) => !results.get(d)?.ok);
      const { agent, reason } = assignAgent(task, config, available);
      return { task, agent, reason, failedDep };
    });
    emit({
      type: 'wave-start',
      index,
      total: waves.length,
      tasks: jobs.map((j) => ({ id: j.task.id, title: j.task.title, agent: j.agent })),
    });

    const runJob = async (job: (typeof jobs)[number]): Promise<TaskResult & { branch?: string; worktree?: string }> => {
      const { task, agent, reason, failedDep } = job;
      const base = { task, agent, assignReason: reason, filesChanged: [] as string[] };
      if (failedDep || signal?.aborted) {
        const r: TaskResult = {
          ...base,
          ok: false,
          status: 'skipped',
          text: '',
          error: signal?.aborted ? '已取消' : `依赖的任务 ${failedDep} 没有成功，跳过`,
          durationMs: 0,
        };
        emit({ type: 'task-done', result: r });
        return r;
      }

      let workDir = cwd;
      let branch: string | undefined;
      if (mode === 'worktree') {
        branch = `agent-hub/${runId}/${task.id}`;
        workDir = join(worktreeRoot, task.id);
        mkdirSync(worktreeRoot, { recursive: true });
        try {
          await G.addWorktree(cwd, workDir, branch, waveBase!);
        } catch (e) {
          const r: TaskResult = { ...base, ok: false, status: 'failed', text: '', error: (e as Error).message, durationMs: 0 };
          emit({ type: 'task-done', result: r });
          return r;
        }
      }

      emit({ type: 'task-start', taskId: task.id, title: task.title, agent, reason });
      const logFile = join(logDir, `${task.id}-${agent}.log`);
      const deps = task.dependsOn.map((d) => {
        const r = results.get(d)!;
        return { task: r.task, agent: r.agent, text: r.text };
      });
      const originalPrompt = taskPrompt({ plan, task, agent, deps, projectContext });
      writeFileSync(logFile, `# ${task.id} ${task.title} → ${agent}\n\n## Prompt\n${originalPrompt}\n\n## Output\n`);

      const before = mode === 'in-place' ? await safeDirty(cwd) : [];
      const tried = new Set<AgentId>();
      const handoffHistory: TaskHandoff[] = [];
      let currentAgent: AgentId = agent;
      let currentPrompt = originalPrompt;
      let totalDurationMs = 0;
      let run!: Awaited<ReturnType<AdapterMap[AgentId]['run']>>;

      for (;;) {
        tried.add(currentAgent);
        let streamedOut = '';
        run = await adapters[currentAgent].run(currentPrompt, {
          cwd: workDir,
          mode: 'worker',
          timeoutMs,
          signal,
          onOutput: (chunk, stream) => {
            streamedOut += chunk;
            appendFileSync(logFile, chunk);
            emit({ type: 'task-output', taskId: task.id, agent: currentAgent, chunk, stream });
          },
        });
        totalDurationMs += run.durationMs;
        appendFileSync(
          logFile,
          `\n\n## Final message (${currentAgent})\n${run.text}\n${run.error ? `\n## Error\n${run.error}\n` : ''}`,
        );

        if (run.ok || signal?.aborted || !isQuotaOrRateLimitError(run.error, run.text)) break;
        const next = pickNextAgent(tried, config, available);
        if (!next) break;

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
        currentAgent = next;
      }

      let filesChanged: string[] = [];
      if (mode === 'worktree' && branch) {
        try {
          await G.commitAll(workDir, `agent-hub(${task.id}): ${task.title} [${currentAgent}]`);
          filesChanged = await G.changedFiles(workDir, waveBase!, 'HEAD');
        } catch (e) {
          appendFileSync(logFile, `\n提交失败：${(e as Error).message}\n`);
        }
      } else {
        const after = await safeDirty(cwd);
        filesChanged = after.filter((f) => !before.includes(f));
      }

      const r = {
        ...base,
        agent: currentAgent,
        assignReason: handoffHistory.length
          ? `${handoffHistory.map((h) => h.fromAgent).join(' → ')} → ${currentAgent}（额度交接）`
          : reason,
        ok: run.ok,
        status: (run.ok ? 'done' : 'failed') as TaskStatus,
        text: run.text,
        error: run.error,
        durationMs: totalDurationMs,
        filesChanged,
        handoffHistory: handoffHistory.length ? handoffHistory : undefined,
        branch,
        worktree: mode === 'worktree' ? workDir : undefined,
      };
      emit({ type: 'task-done', result: r });
      return r;
    };

    const limit = mode === 'worktree' ? config.concurrency : 1;
    const waveResults = await pool(jobs, limit, runJob);

    // Merge finished work back into the project, one branch at a time, in plan order.
    for (const r of waveResults) {
      if (r.worktree) await G.removeWorktree(cwd, r.worktree);
      if (r.branch) {
        if (r.ok) {
          const merged = await mergeBranch(cwd, r.branch, r.task, adapters, available, timeoutMs, signal);
          emit({ type: 'merge', taskId: r.task.id, ok: merged.ok, detail: merged.detail });
          if (merged.ok) await G.deleteBranch(cwd, r.branch);
          else {
            r.ok = false;
            r.status = 'merge-failed';
            r.error = merged.detail;
            r.keptBranch = r.branch;
          }
        } else {
          await G.deleteBranch(cwd, r.branch);
        }
      }
      const { branch: _b, worktree: _w, ...clean } = r;
      results.set(r.task.id, clean);
    }
  }

  const ordered = plan.tasks.map((t) => results.get(t.id)!);
  const result: RunResult = { runId, mode, startSha, results: ordered, logDir, ok: ordered.every((r) => r.ok) };
  writeFileSync(join(logDir, 'result.json'), JSON.stringify(result, null, 2));
  emit({ type: 'run-done', result });
  return result;
}

async function safeDirty(cwd: string): Promise<string[]> {
  return (await G.isGitRepo(cwd)) ? G.dirtyFiles(cwd) : [];
}

/** Merge a task branch; on conflict let Claude resolve it, otherwise abort and keep the branch. */
async function mergeBranch(
  cwd: string,
  branch: string,
  task: PlannedTask,
  adapters: AdapterMap,
  available: Set<AgentId>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; detail: string }> {
  const m = await G.merge(cwd, branch, `agent-hub: merge ${task.id} ${task.title}`);
  if (m.ok) return { ok: true, detail: '已合并' };
  if (!m.conflicts.length) {
    await G.abortMerge(cwd);
    return { ok: false, detail: `合并失败：${m.error}` };
  }
  if (available.has('claude')) {
    await adapters.claude.run(conflictPrompt(branch, m.conflicts), { cwd, mode: 'worker', timeoutMs, signal });
    if (!(await G.unmergedFiles(cwd)).length && (await G.finishMerge(cwd))) {
      return { ok: true, detail: `有冲突（${m.conflicts.join(', ')}），已由 Claude 解决并合并` };
    }
  }
  await G.abortMerge(cwd);
  return {
    ok: false,
    detail: `合并冲突未能自动解决（${m.conflicts.join(', ')}）。改动保留在分支 ${branch}，可以手动合并。`,
  };
}
