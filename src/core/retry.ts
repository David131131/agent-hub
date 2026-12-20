import { setTimeout as delay } from 'node:timers/promises';
import { isQuotaOrRateLimitError } from './quota.js';
import type { AgentId, AgentRunResult } from './types.js';
import type { TaskIssue } from './taskControl.js';

// These strings may be shown in notifications and restored from checkpoints.
// Never copy raw diagnostics, command lines, credentials or prior replies there.
export function diagnoseTaskFailure(
  result: Pick<AgentRunResult, 'ok' | 'error' | 'errorKind' | 'stderr' | 'text'>,
): TaskIssue | undefined {
  if (result.ok) return;
  const diagnostic = [result.error?.slice(-2000), result.stderr?.slice(-2000)].join('\n');
  const issue = (kind: TaskIssue['kind'], title: string, detail: string) => ({ kind, title, detail });
  if (/项目今日调用预算不足|项目预算已用完/.test(diagnostic))
    return issue('budget', '今日预算不足', '请在用量中心检查项目预算，调整后再重试，也可以明天继续。');
  if (result.errorKind === 'rate-limit' || (!result.errorKind && (
    isQuotaOrRateLimitError(result.error, result.text, result.stderr) || /^\s*429(?:$|\s+rate[ _-]?limit)/im.test(diagnostic)
  )))
    return issue('quota', '成员额度不足或达到速率限制', '请等额度恢复后重试，或者选择其他可用的执行成员。');
  if (result.errorKind === 'auth' || /\b401\b|unauthori[sz]ed|authentication failed|not logged in|login required|please (?:log|sign) in|invalid api key|登录失效|登录已失效|请先登录|认证失败|鉴权失败/i.test(diagnostic))
    return issue('login', '需要重新登录', '请在官方客户端完成登录或检查账号设置，再重试。不要在对话中发送凭证。');
  if (/\b(?:EACCES|EPERM|403)\b|permission denied|operation not permitted|read-only file system|forbidden|权限不足|没有权限|拒绝访问|只读文件系统/i.test(diagnostic))
    return issue('permission', '没有所需的访问权限', '请确认受影响文件的权限和授权范围。修正后再试，重试不会自动提升权限。');
  if (/\b(?:merge conflict|unmerged (?:paths|files)|would be overwritten by (?:checkout|merge)|CONFLICT \([^)]+\):)|合并冲突|存在未解决的冲突|文件冲突/i.test(diagnostic))
    return issue('conflict', '文件改动有冲突', '请先对照任务日志和隔离副本中的改动，确认要保留的内容后再继续。');
  if (/command not found|not recognized as an internal|cannot find (?:module|package)|module not found|no module named|ModuleNotFoundError|ERR_MODULE_NOT_FOUND|missing dependency|spawn [^\n]{1,200} ENOENT|未找到命令|无法找到模块|缺少依赖|依赖未安装/i.test(diagnostic))
    return issue('dependency', '缺少命令或依赖', '请查看任务日志，核对运行环境和缺失的依赖。准备好后重试此项。');
  if (result.errorKind === 'service' || /ECONNREFUSED|connection refused|service unavailable|\b50[0234]\b|服务(?:未启动|不可用|离线)|无法连接(?:本地)?服务/i.test(diagnostic))
    return issue('offline', '服务暂时不可用', '请确认服务已启动、连接地址正确，恢复后重试或选择其他执行成员。');
  if (transientFailure(diagnostic) || /ENOTFOUND|EHOSTUNREACH|ENETUNREACH|network is unreachable|timed? ?out|连接超时|请求超时|网络异常/i.test(diagnostic))
    return issue('network', '网络连接异常', '请检查网络和代理设置。重试前先确认是否已有外部操作完成。');
  return issue('failure', '任务执行失败', '请先查看任务日志和已完成的操作，再决定是否重试、换人或停止。');
}

export interface TaskRetry {
  agent: AgentId;
  number: number;
  limit: number;
  reason: string;
  delayMs: number;
  partialFiles: string[];
  started: boolean;
}

/** Match transport diagnostics only. Never classify a worker's prompt, progress or final answer. */
export function transientFailure(error?: string): string | undefined {
  if (!error || isQuotaOrRateLimitError(error)) return;
  if (/\b(?:tests?|build|compile|lint|assertion) (?:failed|failure)|\bassertionerror\b|测试失败|编译失败/i.test(error))
    return;
  if (
    /已取消|已停止|登录|鉴权|权限|invalid[_ ](?:schema|request|token|api key)|authentication|unauthorized|forbidden|permission denied|command not found|aborted|cancelled|\b(?:401|403|429|EACCES|ENOENT|ENOSPC)\b/i.test(
      error,
    )
  )
    return;
  if (
    /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_(?:CONNECT_TIMEOUT|SOCKET)|socket hang up|network error|network connection lost|fetch failed|stream disconnected|connection (?:reset|refused|timed out|closed unexpectedly))\b|网络连接失败|网络连接中断/i.test(
      error,
    )
  ) {
    return '网络连接中断';
  }
  if (
    /\b(?:(?:HTTP(?:\/[\d.]+)?|status(?: code)?|server error|response)[\s:=-]+(?:500|502|503|504)|502 bad gateway|503 service unavailable|504 gateway timeout|service temporarily unavailable|overloaded_error)\b|服务暂时不可用/i.test(
      error,
    )
  ) {
    return '服务暂时不可用';
  }
}

/** The counter belongs to a task, including handoffs. Only automatic backoff counts toward the timeout, not waiting for a person. */
export async function runWithRetries(opts: {
  agent: AgentId;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
  limit: number;
  pausedMs?: () => number;
  canRetry?: () => boolean;
  retries: TaskRetry[];
  dirtyFiles: () => Promise<string[]>;
  onRetry: (retry: TaskRetry, diagnostic?: string) => void;
  run: (prompt: string, timeoutMs: number) => Promise<AgentRunResult>;
}): Promise<AgentRunResult> {
  const { agent, signal, limit, retries } = opts;
  const clock = () => Date.now() - (opts.pausedMs?.() ?? 0);
  const deadline = clock() + opts.timeoutMs;
  let prompt = opts.prompt;
  let durationMs = 0;
  let remaining = opts.timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const start = Date.now();
    let result: AgentRunResult;
    try {
      result = await opts.run(prompt, remaining);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (!transientFailure(error) && !isQuotaOrRateLimitError(error)) throw err;
      result = { ok: false, text: '', error, stdout: '', stderr: '', durationMs: Date.now() - start, exitCode: null };
    }
    durationMs += result.durationMs;
    const reason = transientFailure(result.error);
    const delayMs = 1000 * 2 ** retries.length;
    if (
      result.ok ||
      signal?.aborted ||
      opts.canRetry?.() === false ||
      retries.length >= limit ||
      !reason ||
      deadline - clock() <= delayMs
    ) {
      return { ...result, durationMs };
    }

    const partialFiles = await opts.dirtyFiles();
    if (signal?.aborted || deadline - clock() <= delayMs) return { ...result, durationMs };
    const retry: TaskRetry = {
      agent,
      number: retries.length + 1,
      limit,
      reason,
      delayMs,
      partialFiles,
      started: false,
    };
    retries.push(retry);
    opts.onRetry({ ...retry }, result.error);
    const waiting = Date.now();
    try {
      await delay(delayMs, undefined, { signal });
    } catch (err) {
      if (!signal?.aborted) throw err;
    }
    durationMs += Date.now() - waiting;
    remaining = deadline - clock();
    if (signal?.aborted || remaining <= 0) return { ...result, durationMs };
    retry.started = true;
    opts.onRetry({ ...retry });
    prompt = `# 从中断处继续
上次执行因${reason}而中断。你仍在同一个隔离目录中。先检查现有文件与 git diff，保留有效改动，只完成剩余工作。不要重复执行已完成的外部操作。
已发现的改动文件（仅供定位）
${JSON.stringify(partialFiles.slice(0, 50)).slice(0, 3000)}

${opts.prompt}`;
  }
}
