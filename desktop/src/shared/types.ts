export const AGENT_IDS = ['claude', 'codex', 'gemini'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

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
  id: string;
  title: string;
  type: TaskType;
  agent?: AgentId;
  instructions: string;
  dependsOn: string[];
  acceptance?: string;
}

export interface Plan {
  goal: string;
  summary: string;
  tasks: PlannedTask[];
}

export type AuthState = 'ok' | 'missing' | 'unknown';

export interface AgentStatus {
  id: AgentId;
  name: string;
  installed: boolean;
  version?: string;
  auth: AuthState;
  detail?: string;
}

export interface AgentInfo {
  id: AgentId;
  name: string;
  strengths: string;
  installCommand: string;
  loginHint: string;
  loginCommandText: string;
}

export interface AgentSnapshot extends AgentStatus, AgentInfo {}

export interface QuotaBucket {
  id: string;
  label: string;
  window: '5h' | 'weekly' | 'other';
  /** Remaining fraction from 0 to 1. */
  remainingFraction: number;
  resetTime?: string;
}

export interface AgentQuota {
  id: AgentId;
  supported: boolean;
  /** True when live quota could be fetched right now. */
  available: boolean;
  buckets: QuotaBucket[];
  note?: string;
}

export type TaskStatus = 'done' | 'failed' | 'skipped' | 'merge-failed';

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
  keptBranch?: string;
}

export type IsolationMode = 'worktree' | 'in-place';

export interface RunResult {
  runId: string;
  mode: IsolationMode;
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
  | { type: 'task-done'; result: TaskResult }
  | { type: 'merge'; taskId: string; ok: boolean; detail: string }
  | { type: 'run-done'; result: RunResult };

export interface ClaudeAgentConfig {
  bin: string;
  model?: string;
  workerPermissionMode: string;
  allowedTools: string[];
  extraArgs: string[];
}

export interface CodexAgentConfig {
  bin: string;
  model?: string;
  workerSandbox: string;
  extraArgs: string[];
}

export interface GeminiAgentConfig {
  bin: string;
  model?: string;
  workerArgs: string[];
  extraArgs: string[];
}

export interface HubConfig {
  lead: 'claude';
  routing: Record<TaskType, AgentId>;
  trustLeadAgentChoice: boolean;
  fallbackOrder: AgentId[];
  concurrency: number;
  taskTimeoutMinutes: number;
  review: boolean;
  projectsDir: string;
  agents: {
    claude: ClaudeAgentConfig;
    codex: CodexAgentConfig;
    gemini: GeminiAgentConfig;
  };
}

export interface LeadTurnResponse {
  reply: string;
  plan: Plan | null;
  planErrors: string[];
  costUsd?: number;
  totalCostUsd: number;
  sessionId?: string;
}

export interface ExecuteResponse {
  run: RunResult;
  review?: string;
  totalCostUsd: number;
}

export interface ProjectEntry {
  name: string;
  path: string;
  isGit: boolean;
  isClean?: boolean;
  hasProjectMd: boolean;
  hasLocalConfig: boolean;
  lastOpenedAt?: string;
  runCount: number;
  lastRunAt?: string;
  source: 'projectsDir' | 'recent';
}

export interface HistoricalRun {
  runId: string;
  cwd: string;
  projectName: string;
  goal: string;
  summary: string;
  mode: IsolationMode;
  startSha?: string;
  ok: boolean | null;
  totalTasks: number;
  doneTasks: number;
  failedTasks: number;
  startedAt: string;
  logDir: string;
  hasReview: boolean;
}

export interface HistoricalRunDetail {
  meta: HistoricalRun;
  plan: Plan;
  result?: RunResult;
  review?: string;
  logs: Record<string, string>;
}

export interface ConfigSnapshot {
  effective: HubConfig;
  globalRaw: Record<string, unknown>;
  projectRaw: Record<string, unknown> | null;
  globalPath: string;
  projectPath: string | null;
}

export interface DesktopMeta {
  mode: 'electron' | 'mock';
  platform: string;
  hubHome: string;
  projectsDir: string;
  enrichedPath: string;
}

export interface OpenProjectResult {
  project: ProjectEntry;
  statuses: AgentSnapshot[];
  config: ConfigSnapshot;
  totalCostUsd: number;
  leadReady: boolean;
  leadError?: string;
}

export interface ActionFeedback {
  ok: boolean;
  message: string;
}

export type LiveTaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'merge-failed';

export interface LiveTaskRecord {
  task: PlannedTask;
  waveIndex: number;
  agent: AgentId;
  reason: string;
  status: LiveTaskStatus;
  output: string;
  error?: string;
  durationMs?: number;
  filesChanged: string[];
  keptBranch?: string;
  mergeDetail?: string;
  mergeOk?: boolean;
  startedAt?: number;
  text?: string;
}

export type PlanDecision = 'pending' | 'running' | 'executed' | 'revised' | 'cancelled';

export interface ChatMessage {
  id: string;
  role: 'user' | 'lead' | 'review' | 'system';
  content: string;
  timestamp: string;
  plan?: Plan;
  planErrors?: string[];
  planDecision?: PlanDecision;
  costUsd?: number;
  runId?: string;
  isError?: boolean;
}

export type NavTab = 'chat' | 'board' | 'projects' | 'accounts' | 'config';
