import { reportedTokens } from '../adapters/usage.js';
import type { LocalTokenUsage } from './types.js';
import type { Row } from './capabilities.js';

function count(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

export function usageOf(data: Row, ollama: boolean): LocalTokenUsage | undefined {
  const inputTokens = count(ollama ? data.prompt_eval_count : data.prompt_tokens);
  const outputTokens = count(ollama ? data.eval_count : data.completion_tokens);
  const totalTokens = reportedTokens({
    total_tokens: ollama ? undefined : data.total_tokens,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
  });
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) return;
  return { inputTokens, outputTokens, totalTokens };
}
