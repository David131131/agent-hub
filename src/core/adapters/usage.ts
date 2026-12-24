import { reportTool } from '../toolProgress.js';
import type { AgentRunOptions } from '../types.js';

// Accommodate the CLI result envelopes. Never infer usage from generated text or a quota percentage.
function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}
export function reportedTokens(raw: unknown, anthropic = false): number | undefined {
  if (!raw || typeof raw !== 'object') return;
  const u = raw as Record<string, unknown>;
  for (const key of ['total_tokens', 'totalTokens', 'totalTokenCount']) if (count(u[key])) return u[key];
  const input = u.input_tokens ?? u.prompt_tokens ?? u.inputTokens;
  const output = u.output_tokens ?? u.completion_tokens ?? u.outputTokens;
  if (!count(input) || !count(output)) return;
  let total = input + output;
  // Codex cached_input_tokens is already included. Claude reports cache reads/writes separately.
  if (anthropic)
    for (const key of ['cache_read_input_tokens', 'cache_creation_input_tokens']) {
      const value = u[key];
      if (value !== undefined) {
        if (!count(value)) return;
        total += value;
      }
    }
  return count(total) ? total : undefined;
}

// codex exec --json can include tool arguments and reasoning. Only project safe progress
// labels, the final user-facing answer and usage. The -o file remains authoritative.
export function codexEvents(send?: AgentRunOptions['onOutput'], observe?: (type: string, threadId: unknown) => void) {
  let line = '',
    oversized = false,
    answer = '',
    error = '',
    tokens: number | undefined,
    events = false;
  function consume(raw: string) {
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof event?.type !== 'string') return;
    events = true;
    observe?.(event.type, event.thread_id);
    if (event.type === 'turn.completed') tokens = reportedTokens(event.usage);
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
      return { events, answer, error, tokens };
    },
  };
}
