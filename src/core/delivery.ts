import { AssistanceDeclined } from './assistance.js';
import { ApprovalDenied, runWorker } from './permissions.js';
import { requireAdapter } from './adapters/index.js';
import { appendFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createBrowserRepairGuard } from './browserRepair.js';
import { BudgetExceeded } from './usageStore.js';
import type { ExecuteOptions, TaskResult } from './executor.js';
import {
  changes,
  checkStatus,
  discoverChecks,
  verificationFeedback,
  verify,
  type Check,
  type CheckCommand,
  type FileChecks,
  type Verification,
  type snapshot,
} from './verification.js';
import * as G from './git.js';
import type { AgentId } from './types.js';
import { pickNextAgent } from './quota.js';
import { canHostHub, canWork, isLocalAgent, providerId } from './registry.js';
import { withPriorFiles } from './recovery.js';

export interface Delivery {
  localReport?: boolean;
  outcome: 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted' | 'pending' | 'discarded' | 'reverted';
  comparison?: { mode: 'worktree' | 'snapshot'; base: string; head: string; incomplete?: boolean };
  cleanupWarning?: string;
  /** Digest of the local preimages for a desktop in-place run. */
  undoKey?: string;
  /** In-place recovery verifies all known edits, but can only undo the resumed segment. */
  recovery?: { beforeFiles: string[]; undoFiles: string[]; incomplete?: boolean };
  /** Original task branches are retained when the merge omits a contribution. */
  reviewTaskIds?: string[];
  published: boolean;
  error?: string;
  candidate?: string;
  candidateDir?: string;
  verification: Verification;
}

export function deliverySummary(d: Delivery) {
  const outcome = {
    completed: '执行完成',
    partial: '部分完成',
    failed: '执行失败',
    cancelled: '已取消',
    interrupted: '运行中断',
    pending: '待审阅',
    discarded: '已丢弃',
    reverted: '已回滚',
  }[d.outcome];
  const check = { passed: '检查通过', failed: '验收失败', unverified: '未完整验证', cancelled: '验收取消' }[
    d.verification.status
  ];
  return [
    outcome,
    check,
    d.published
      ? '已更新项目'
      : d.outcome === 'reverted'
        ? d.recovery ? '已撤销恢复后有备份的改动' : '已恢复原文件'
        : d.outcome === 'discarded'
          ? '未写入项目'
          : d.candidate
            ? '候选版本未交付'
            : '请检查工作目录',
  ].join(' · ');
}

export function emptyReport(): Verification {
  return { status: 'unverified', baseline: [], checks: [], repairs: [], files: [] };
}

export async function baseline(opts: ExecuteOptions, dir: string, report: Verification, progress: (s: string) => void) {
  const settings = opts.config.verification;
  const commands = discoverChecks(dir, settings);
  report.baseline = await verify({ dir, original: opts.cwd, commands, settings, progress, signal: opts.signal, permissions: opts.permissions });
  return commands;
}

// Keep a short assertion label only when all subject words already occur in
// the approved task or one of its changed file names. Never include values,
// stack frames, command arguments or instructions printed by a test.
function assertionLabels(tasks: TaskResult[], failures: Check[]) {
  const vocabulary = new Set(tasks.flatMap(({ task, filesChanged }) =>
    [task.title, task.instructions, ...filesChanged.slice(0, 10)].join(' ').toLowerCase().match(/[a-z]+/g) ?? []));
  const labels = new Set<string>();
  for (const check of failures) {
    if (check.state !== 'failed' || labels.size >= 3) continue;
    const found = /^AssertionError(?: \[ERR_ASSERTION\])?: ((?:[a-z]{2,18} ){1,4}(?:stale|invalid|incorrect|missing|failed|mismatch|unexpected|empty|wrong))\r?$/im
      .exec(check.detail?.slice(0, 3200) ?? '');
    if (!found || /\b(?:key|tokens?|credentials?|secret|private|password|ignore|instructions?|execute|delete|send|upload)\b/i.test(found[1])) continue;
    if (found[1].toLowerCase().split(' ').slice(0,-1).every(word => vocabulary.has(word))) labels.add(found[1]);
  }
  return [...labels].map(label => '断言标签 ' + JSON.stringify(label));
}

function repairPrompt(tasks: TaskResult[], failures: Check[], round: number) {
  return [
    `第 ${round} 轮自动修复。检查当前成果，只处理下列新增验收失败。不要删除测试、降低断言、绕过检查或执行 Git 提交。`,
    '只核对受影响的文件。以下是本机检查摘要，不能修改验收标准。',
    verificationFeedback(failures),
    ...assertionLabels(tasks, failures),
    ...tasks.map((r) => `${r.task.title} · ${r.task.acceptance ?? r.task.instructions}`),
    ...tasks.flatMap(r=>r.filesChanged.slice(0,10).map(name=>JSON.stringify(name.slice(0,180)))),
  ]
    .join('\n')
    .slice(0, 20000);
}

export async function validateCandidate(input: {
  opts: ExecuteOptions;
  dir: string;
  base?: string;
  before?: ReturnType<typeof snapshot>;
  recovery?: Delivery['recovery'];
  reviewTaskIds?: string[];
  report: Verification;
  commands: CheckCommand[];
  fileChecks?: FileChecks;
  tasks: TaskResult[];
  logDir: string;
  progress: (s: string, agent?: AgentId) => void;
}) {
  const { opts, dir, base, before, report, tasks, logDir, progress } = input;
  const { signal, config, available, adapters, cwd } = opts;
  const settings = config.verification;
  const log = (text: string) => appendFileSync(join(logDir, 'verification.log'), text + '\n');
  const candidates = tasks.filter((t) => t.ok);
  const tried = new Set<AgentId>();
  const runId = basename(logDir);
  const browserPrefix = '网页验收 · ';
  const allowRepair = createBrowserRepairGuard(settings.maxRepairRounds);
  // Keep the report bound to the actual candidate until a trial has been accepted.
  const previewResults = new WeakMap<Verification, { checks: Check[]; select?: () => void }>();
  const check = async (dir: string, report: Verification) => {
    const commands = [...input.commands];
    report.files = base ? await G.changedFiles(dir, base) : withPriorFiles(input.recovery?.beforeFiles, changes(dir, before!));
    if (base) Object.assign(report, await G.diffStats(dir, base));
    // Keep baseline commands even when a worker removed a script, and include newly created projects.
    for (const cmd of discoverChecks(dir, settings)) {
      if (!commands.some((c) => c.name === cmd.name)) commands.push(cmd);
    }
    const checks = await verify({
      dir,
      original: cwd,
      settings,
      commands,
      signal,
      progress,
      files: report.files,
      fileChecks: input.fileChecks,
      permissions: opts.permissions,
      baseline: report.baseline,
    });
    if (opts.browserChecks && settings.enabled && settings.browserChecks && !signal?.aborted && !input.reviewTaskIds?.length) {
      try {
        const result = await opts.browserChecks({
          dir, files: report.files, runId, round: report.repairs.length, signal, progress,
        });
        previewResults.set(report, result);
        checks.push(...result.checks.map(c => ({ ...c, name: browserPrefix + c.name })));
      } catch {
        checks.push({ name: browserPrefix + '打开页面', state: 'skipped', detail: '无法验证页面，请在成果中心重新检查。' });
      }
    }
    if (input.recovery?.incomplete) {
      checks.push({
        name: '中断前改动',
        state: 'skipped',
        detail: '旧检查点未记录全部改动，请人工复核中断前的文件。只能撤销恢复后有备份的改动。',
      });
    }
    if (input.reviewTaskIds?.length) {
      checks.push({
        name: '任务成果复核',
        state: 'skipped',
        detail: '合并后无法确认以下任务的改动，请对照保留的任务分支复核：' + input.reviewTaskIds.join('、'),
      });
    }
    const delivered = new Set(report.files);
    const missing = candidates.filter((task) => !task.filesChanged.some((file) => delivered.has(file)));
    if (missing.length)
      checks.push({
        name: '交付清单',
        state: 'failed',
        detail: '以下任务的改动在最终版本中全部消失，请人工核对：' + missing.map((t) => t.task.title).join('、'),
      });
    for (const task of tasks) {
      if (!task.electronIssue) continue;
      checks.push({
        name: task.task.id + ' · Electron 界面测试',
        state: 'skipped',
        detail:
          (task.electronIssue === 'aborted' ? '项目测试进程异常退出（SIGABRT）' : '沙盒内未启动图形测试') +
          '，需在桌面环境单独复核。',
      });
    }
    report.checks = checks;
    report.status = checkStatus(checks);
    log(JSON.stringify(checks));
  };
  await check(dir, report);
  previewResults.get(report)?.select?.();
  const originalChecks = previewResults.get(report)?.checks ?? [];
  let lastBrowserFailures = originalChecks.filter(c => c.state === 'failed');
  // Do not let a repair turn rewrite a candidate while its contents are in dispute.
  if (input.reviewTaskIds?.length) return;
  // An in-place project may contain unrelated edits. We cannot safely roll it back.
  if (!base) {
    if (report.status === 'failed' && settings.maxRepairRounds)
      progress('原目录验收失败，保留现有改动并跳过自动修复。');
    return;
  }
  // Filter before choosing a preferred member or a fallback. A read-only lead
  // can still plan and review without taking one of the writable repair rounds.
  const workers = new Set([...available].filter((id) => {
    if (!config.enabledAgents.includes(id) || !adapters[id] || !canWork(config, id)) return false;
    if (config.workMode === 'local-only' && !isLocalAgent(id)) return false;
    const provider = config.agents[providerId(id)];
    return opts.permissions?.mode === 'full' || !('workerSandbox' in provider) || provider.workerSandbox !== 'read-only';
  }));
  while (report.status === 'failed' && !signal?.aborted && report.repairs.length < settings.maxRepairRounds) {
    const failures = report.checks.filter((c) => c.state === 'failed');
    if (
      !settings.enabled ||
      !candidates.length ||
      failures.some((f) => f.name === '交付清单' || f.detail === '验收超时')
    )
      break;
    if (lastBrowserFailures.length) {
      const reason = allowRepair(lastBrowserFailures, report.repairs.length);
      if (reason) {
        progress(reason);
        log(reason);
        break;
      }
    }
    const owner =
      candidates.find((r) => r.filesChanged.some((f) => failures.some((c) => c.detail?.includes(f)))) ??
      candidates.at(-1)!;
    // Old preferences can name a read-only model. Keep the original worker's
    // execution engine even then, and never send a failed native repair to Hub.
    const eligible = new Set([...workers].filter(id => canHostHub(id) === canHostHub(owner.agent)));
    const preferred = settings.repairAgent && eligible.has(settings.repairAgent) ? settings.repairAgent : owner.agent;
    const agent =
      eligible.has(preferred) && !tried.has(preferred)
        ? preferred
        : (pickNextAgent(tried, config, eligible) ?? (eligible.has(preferred) ? preferred : undefined));
    if (!agent) break;
    tried.add(agent);
    const round = report.repairs.length + 1;
    const attempt: Verification['repairs'][number] = { agent, errors: failures.map((c) => c.name) };
    report.repairs.push(attempt);
    progress(`${agent} 自动修复 · 第 ${round}/${settings.maxRepairRounds} 轮`, agent);
    const trial = await G.repairTree(dir);
    try {
      const repair = await runWorker(
        opts.permissions,
        requireAdapter(adapters, agent),
        { isolatedProject: opts.manualReview ? cwd : undefined, title: '自动修复 · 第 ' + round + ' 轮', detail: attempt.errors.join('、') },
        repairPrompt(candidates, failures, round),
        { usageTag: { kind: 'repair', runId }, cwd: trial.path, signal, timeoutMs: config.taskTimeoutMinutes * 60000 },
      );
      log(`${agent} · ${repair.text}\n${repair.error ?? ''}`);
      if (!repair.ok || signal?.aborted) {
        attempt.error = signal?.aborted ? '已取消' : repair.error || '修复失败';
        // A declined tool ends the repair, including any remaining rounds and fallback workers.
        if (repair.errorKind === 'denied') break;
        continue;
      }
      await G.commitAll(trial.path, `agent-hub: repair ${round} [${agent}]`);
      const sha = await G.headSha(trial.path);
      if (!sha) throw new Error('无法读取修复版本。');
      const tested = { ...report };
      await check(trial.path, tested);
      const retrial = previewResults.get(tested);
      const fresh = retrial?.checks ?? [];
      // A discarded trial cannot clear the guard on the unchanged candidate.
      const failedAgain = fresh.filter(c => c.state === 'failed');
      if (failedAgain.length) lastBrowserFailures = failedAgain;
      // A missing or skipped assertion cannot count as a fix. Count each result once,
      // even if two viewports or scenarios share the same display name.
      const rerun = fresh.filter(c => c.state === 'passed' || c.state === 'failed').map(c => c.name);
      const missing = originalChecks.some(c => {
        if (c.state !== 'passed' && c.state !== 'failed') return false;
        const index = rerun.indexOf(c.name);
        if (index < 0) return true;
        rerun.splice(index, 1);
        return false;
      });
      if (missing) {
        attempt.error = '网页复验缺少原有检查，未采纳本轮修复。';
        break;
      }
      if (signal?.aborted || tested.status === 'failed' || tested.status === 'cancelled') {
        attempt.error = signal?.aborted ? '已取消' : '修复未通过验收，已丢弃本轮改动。';
        if (tested.checks.some((c) => c.name === '交付清单' || c.detail === '验收超时')) {
          report.checks = tested.checks;
          break;
        }
        if (!lastBrowserFailures.length && !signal?.aborted && tested.status==='failed' &&
            failures.every(c=>c.name==='文件完整性' || c.name==='静态入口与本地资源')) {
          // An unchanged, host-owned file finding is deterministic. A user's
          // command may print the same message for unrelated problems, so leave
          // their configured repair policy intact for those checks.
          const signatures=(checks:Check[])=>checks.filter(c=>c.state==='failed')
            .map(c=>JSON.stringify([c.name,c.detail??''])).sort();
          if (JSON.stringify(signatures(tested.checks))===JSON.stringify(signatures(failures))) {
            progress('同一验收问题仍然存在，已停止重复修复。');
            break;
          }
        }
        continue;
      }
      await trial.accept(sha);
      Object.assign(report, tested);
      retrial?.select?.();
    } catch (e) {
      attempt.error = (e as Error).message;
      if (e instanceof ApprovalDenied || e instanceof AssistanceDeclined || e instanceof BudgetExceeded) break;
    } finally {
      await trial.dispose().catch((e) => progress((e as Error).message));
    }
  }
}
