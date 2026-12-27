import { codexChecks, type CheckOptions } from '../nativeValidation/codex.js';
import { reportTool } from '../toolProgress.js';
import type { AgentRunOptions, AgentRunResult } from '../types.js';
import type { TokenUsage } from '../usage.js';

export type UsageReport = Pick<AgentRunResult, 'tokens' | 'tokenUsage'>;
type Format = 'codex' | 'claude' | 'gemini' | 'compatible' | 'other';
type Fields = Record<string, unknown>;
function fields(raw: unknown): Fields {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Fields) : {};
}
function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}
function first(...values: unknown[]) {
  return values.find(count);
}
function sum(...values: unknown[]) {
  let total = 0;
  for (const value of values) {
    if (!count(value)) return;
    total += value;
  }
  if (count(total)) return total;
}

// Only the numeric fields from an official envelope survive projection. Never
// infer a count from text, quota or a missing counter. Prefer a reported total.
export function usageReportFor(raw: unknown, format: Format, scope: TokenUsage['scope']): UsageReport {
  const u = fields(raw);
  const metadata =
    format === 'gemini' && ('promptTokenCount' in u || 'candidatesTokenCount' in u || 'totalTokenCount' in u);
  const input = first(u.input_tokens, u.prompt_tokens, u.inputTokens, metadata ? u.promptTokenCount : undefined);
  const output = first(
    u.output_tokens,
    u.completion_tokens,
    u.outputTokens,
    metadata ? u.candidatesTokenCount : undefined,
  );
  const read = first(
    u.cached_input_tokens,
    u.cachedInputTokens,
    u.cache_read_input_tokens,
    u.cacheReadInputTokens,
    u.prompt_cache_hit_tokens,
    fields(u.input_tokens_details).cached_tokens,
    fields(u.prompt_tokens_details).cached_tokens,
    metadata ? u.cachedContentTokenCount : undefined,
  );
  const write = first(u.cache_creation_input_tokens, u.cacheCreationInputTokens);
  const reasoning = first(
    u.reasoning_output_tokens,
    u.reasoningOutputTokens,
    u.reasoning_tokens,
    u.reasoningTokens,
    fields(u.output_tokens_details).reasoning_tokens,
    fields(u.completion_tokens_details).reasoning_tokens,
    metadata ? u.thoughtsTokenCount : undefined,
  );
  let tokens = first(u.total_tokens, u.totalTokens, u.totalTokenCount);
  if (tokens === undefined && input !== undefined && output !== undefined) {
    if (format === 'claude')
      tokens = sum(
        input,
        output,
        u.cache_read_input_tokens ?? u.cacheReadInputTokens ?? 0,
        u.cache_creation_input_tokens ?? u.cacheCreationInputTokens ?? 0,
      );
    else if (metadata) tokens = sum(input, output, u.thoughtsTokenCount ?? 0, u.toolUsePromptTokenCount ?? 0);
    else tokens = sum(input, output);
  }
  const info: TokenUsage = { scope };
  if (input !== undefined) info.input = input;
  if (output !== undefined) info.output = output;
  if (read !== undefined) info.cacheRead = read;
  if (write !== undefined) info.cacheWrite = write;
  if (reasoning !== undefined) info.reasoning = reasoning;
  if (read !== undefined || write !== undefined) {
    if (format === 'claude') info.cacheInInput = false;
    else if (format === 'codex' || format === 'compatible' || metadata) info.cacheInInput = true;
  }
  if (reasoning !== undefined) {
    if (metadata) info.reasoningInOutput = false;
    else if (format === 'codex' || format === 'compatible') info.reasoningInOutput = true;
  }
  if (tokens === undefined && [input, output, read, write, reasoning].every((n) => n === undefined)) return {};
  return { tokens, tokenUsage: info };
}

// Legacy total-only callers in the Hub loop and local model transports.
export function reportedTokens(raw: unknown, anthropic = false) {
  return usageReportFor(raw, anthropic ? 'claude' : 'other', 'unknown').tokens;
}

// codex exec --json can include tool arguments and reasoning. Only project safe progress
// labels, the final user-facing answer and usage. The -o file remains authoritative.
export function codexEvents(
  send?: AgentRunOptions['onOutput'],
  observe?: (type: string, threadId: unknown) => void,
  checks?: CheckOptions,
) {
  let inspect: ReturnType<typeof codexChecks>;
  if (checks?.onNativeCheck) {
    try {
      inspect = codexChecks(checks);
    } catch {
      /* An unavailable observer must not prevent dispatch. */
    }
  }
  let line = '',
    oversized = false,
    answer = '',
    error = '',
    usage: UsageReport = {},
    events = false;
  function consume(raw: string) {
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      if (inspect && raw.trim()) inspect = undefined;
      return;
    }
    if (typeof event?.type !== 'string') {
      inspect = undefined;
      return;
    }
    events = true;
    observe?.(event.type, event.thread_id);
    try {
      inspect?.(event);
    } catch {
      inspect = undefined;
    }
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      // JSONL may repeat the terminal envelope. Never accumulate replicas.
      const report = usageReportFor(event.usage, 'codex', 'turn');
      if (report.tokenUsage) usage = report;
    }
    if (event.type === 'turn.failed' && typeof event.error?.message === 'string')
      error = event.error.message.slice(0, 800);
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string')
      answer = event.item.text;
    if (event.type === 'item.started') {
      const kind = event.item?.type;
      if (kind === 'command_execution') reportTool(send, 'Codex', 'command');
      else if (kind === 'file_change') reportTool(send, 'Codex', 'edit');
      else if (kind === 'mcp_tool_call') reportTool(send, 'Codex', 'call');
    }
  }
  return {
    push(chunk: string, stream: 'stdout' | 'stderr') {
      if (stream === 'stderr') {
        send?.(chunk, stream);
        return;
      }
      const parts = chunk.split('\n');
      for (const [i, p] of parts.entries()) {
        if (!oversized) line += p;
        if (line.length > 2_000_000) {
          // A gap could hide an overlapping command. Preserve answer and usage parsing only.
          inspect = undefined;
          oversized = true;
          line = '';
        }
        if (i < parts.length - 1) {
          if (!oversized) consume(line);
          line = '';
          oversized = false;
        }
      }
    },
    finish() {
      if (!oversized && line) consume(line);
      inspect = undefined;
      return { events, answer, error, ...usage };
    },
  };
}
