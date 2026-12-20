import type { AgentRunResult } from '../types.js';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}
export type ToolMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; calls: ToolCall[] }
  | { role: 'tool'; content: string; id: string; name: string };

export interface TurnRequest {
  messages: readonly ToolMessage[];
  tools: readonly ToolDefinition[];
  signal: AbortSignal;
  timeoutMs: number;
}
export interface TurnResult extends AgentRunResult {
  calls?: ToolCall[];
}
export type Turn = (request: TurnRequest) => Promise<TurnResult>;
