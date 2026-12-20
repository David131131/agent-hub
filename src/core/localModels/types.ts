import type { AgentRunOptions, AgentRunResult } from '../types.js';

export type LocalProviderId = 'ollama' | 'lmstudio';
export type LocalModelSource = 'local' | 'cloud' | 'remote' | 'unknown';
export type CapabilityState = 'supported' | 'unsupported' | 'unknown';
export interface LocalServiceConfig {
  provider: LocalProviderId;
  host?: '127.0.0.1' | '::1';
  port?: number;
}
export interface LocalRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface LocalModelRef {
  service: LocalServiceConfig;
  modelId: string;
}
export interface LocalModelCapabilities {
  text: CapabilityState;
  streaming: CapabilityState;
  vision: CapabilityState;
  structuredOutput: CapabilityState;
  toolCalling: CapabilityState;
  contextLength: number | 'unknown';
}
export interface LocalModelInfo {
  provider: LocalProviderId;
  id: string;
  name: string;
  parameterSize?: string;
  quantization?: string;
  sizeBytes?: number;
  format?: string;
  architecture?: string;
  source: LocalModelSource;
  availability: 'available' | 'unavailable' | 'unknown';
  loaded: boolean | 'unknown';
  capabilities: LocalModelCapabilities;
  dispatchAllowed: boolean;
  blockedReason?: string;
}
export interface LocalServiceStatus {
  provider: LocalProviderId;
  status: 'online' | 'offline' | 'timeout' | 'unauthorized' | 'incompatible' | 'error';
  version?: string;
  latencyMs?: number;
  message?: string;
  errorCode?: LocalModelErrorCode;
}
export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface LocalToolDefinition {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
}
export interface LocalToolCall {
  id?: string;
  name: string;
  arguments: unknown;
}
export interface LocalRunOptions extends Pick<
  AgentRunOptions,
  'timeoutMs' | 'signal' | 'onOutput' | 'systemPrompt' | 'schema' | 'usageTag'
> {
  mode: 'readonly';
  history?: readonly LocalChatMessage[];
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  format?: 'text' | 'json';
  tools?: readonly LocalToolDefinition[];
}
export interface LocalTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}
export interface LocalRunResult extends AgentRunResult {
  provider: LocalProviderId;
  modelId: string;
  usage?: LocalTokenUsage;
  toolCalls?: LocalToolCall[];
  errorCode?: LocalModelErrorCode;
}
export type LocalModelErrorCode =
  | 'INVALID_ENDPOINT'
  | 'SERVICE_OFFLINE'
  | 'AUTH_REQUIRED'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_UNAVAILABLE'
  | 'SOURCE_UNVERIFIED'
  | 'REMOTE_MODEL_BLOCKED'
  | 'UNSUPPORTED_CAPABILITY'
  | 'INVALID_RESPONSE'
  | 'INVALID_STRUCTURED_OUTPUT'
  | 'STREAM_INTERRUPTED'
  | 'REDIRECT_BLOCKED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'HTTP_ERROR'
  | 'INVALID_REQUEST'
  | 'READONLY_REQUIRED';
