import type { AgentId } from './registry.js';
export * from './registry.js';

/** Kinds of work the lead can assign. Routing maps each kind to an agent. */
export const TASK_TYPES = [
  'backend',
  'frontend',
  'design',
  'writing',
  'research',
  'data',
  'devops',
  'testing',
  'general',
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export interface PlannedTask {
  /** Short id such as "t1". Unique within a plan. */
  id: string;
  title: string;
  type: TaskType;
  /** Agent the lead suggested. Routing config may override it. */
  agent?: AgentId;
  /** Self-contained instructions for the agent doing the task. */
  instructions: string;
  /** Ids of tasks that must finish first. */
  dependsOn: string[];
  /** How to tell the task is done. */
  acceptance?: string;
}

export interface Plan {
  goal: string;
  summary: string;
  tasks: PlannedTask[];
}

/** What the lead says back each turn: a chat reply, and optionally a plan to execute. */
export interface LeadReply {
  reply: string;
  plan: Plan | null;
}

export type RunMode = 'worker' | 'readonly';

export interface AgentRunOptions {
  /** Optional structured, local observations, without command text or paths. */
  onNativeCheck?: (event: import('./validationPolicy.js').NativeCheckEvent) => void;
  /** Revalidate the authorized worktree after waiting for another provider call. */
  recheckAfterQueue?: () => Promise<void>;
  /** Local metering metadata. Never passed to the model. */
  usageTag?: import('./usage.js').UsageTag;
  /** Only images selected for this turn, copied into a private temporary folder. */
  images?: string[];
  /** Non-image originals issued only for this recipient by withReferences. */
  referenceFiles?: string[];
  /** A standalone media turn in a new temporary folder, with separate tool permissions. */
  isolatedMedia?: boolean;
  cwd: string;
  /** worker: may edit files in cwd. readonly: may read, must not change anything. */
  mode: RunMode;
  /** Set only at dispatch. Never serialized in plans or user configuration. */
  workerAccess?: 'auto' | 'full';
  timeoutMs?: number;
  /** JSON Schema the final answer must follow (adapters that support it). */
  schema?: Record<string, unknown>;
  /** Extra system instructions (adapters that support it). */
  systemPrompt?: string;
  /** Continue an earlier session of this agent. */
  resumeId?: string;
  /** Local process observations only. Never a tool, receipt, or billing signal. */
  onProcess?: (event: 'spawn' | 'output') => void;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr', tool?: import('./toolProgress.js').ToolAction) => void;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  ok: boolean;
  /** Only an explicit false releases the budget reservation for a rejected preflight. */
  dispatched?: boolean;
  errorKind?: 'rate-limit' | 'auth' | 'service' | 'denied';
  /** A macOS Electron GUI check could not run inside this worker. */
  guiDeferred?: boolean;
  /** The agent's final message. */
  text: string;
  /** Parsed structured output when a schema was given. */
  structured?: unknown;
  sessionId?: string;
  error?: string;
  exitCode: number | null;
  durationMs: number;
  costUsd?: number;
  /** CLI-reported total for this invocation. Missing is distinct from zero. */
  tokens?: number;
  tokenUsage?: import('./usage.js').TokenUsage;
  stdout: string;
  stderr: string;
}

export type AuthState = 'ok' | 'missing' | 'unknown';

export interface AgentStatus {
  id: AgentId;
  name: string;
  installed: boolean;
  version?: string;
  auth: AuthState;
  /** Only set by an explicit successful inference probe, never a login check. */
  pingPassed?: boolean;
  pingTarget?: AgentId;
  pingModel?: string;
  detail?: string;
}

export interface CommandSpec {
  cmd: string;
  args: string[];
}
