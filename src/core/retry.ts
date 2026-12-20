import { setTimeout as delay } from 'node:timers/promises';
import { isQuotaOrRateLimitError } from './quota.js';
import type { AgentId, AgentRunResult } from './types.js';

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
