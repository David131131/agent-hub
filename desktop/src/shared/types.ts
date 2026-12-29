export type { HelpRecipient, HelpCard, HelpResponse, HelpVerification, HelpRecovery, AssistanceHistory, Participant, Question } from '../../../src/core/assistance.js';
import type { Check, Delivery, TaskStatus } from '../../../src/core/index.js';
export type { Check, Delivery, HubEvent, IsolationMode, RunResult, TaskHandoff, TaskResult, TaskStatus } from '../../../src/core/index.js';
import type { IsolationMode, RunResult, TaskHandoff } from '../../../src/core/index.js';

import type { AgentId, AgentStatus, PlannedTask, Plan } from '../../../src/core/types.js';
export * from '../../../src/core/registry.js';
export { TASK_TYPES } from '../../../src/core/types.js';
export type { AgentStatus, AuthState, TaskType, Plan, PlannedTask } from '../../../src/core/types.js';

export interface AgentInfo {
  id: AgentId;
  name: string;
  strengths: string;
  commandPrefix?: string;
  installCommand: string;
  loginHint: string;
  loginCommandText: string;
}

export interface AgentSnapshot extends AgentStatus, AgentInfo {
  /** This account is paused in the desktop app, including all of its named members. */
  disabled?: boolean;
}

export const CONNECTION_ACTIONS = ['inspect', 'enable', 'disable', 'install', 'login', 'cancel', 'dshKey'] as const;
export type ConnectionAction = (typeof CONNECTION_ACTIONS)[number];
export interface ConnectionProgress { message: string; code?: string }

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

export type HubConfig = import('../../../src/core/config.js').HubConfig;
export type TeamSettings = import('../../../src/core/config.js').TeamSettings;

export interface ModelOption {
  id: string;
  label: string;
}

export interface EffortOption {
  id: string;
  label: string;
}

export interface AgentModelCatalog {
  id: AgentId;
  models: ModelOption[];
  efforts: EffortOption[];
  allowCustomModel: boolean;
}

export interface MeetingEntry {
  agent: AgentId;
  role: string;
  status: 'ok' | 'failed' | 'skipped';
  message: string;
  durationMs: number;
  error?: string;
}

export interface MeetingResult {
  goal: string;
  proposalSummary: string;
  entries: MeetingEntry[];
  summary: string;
  plan: Plan | null;
  planErrors: string[];
  totalCostUsd?: number;
}

export type MeetingEvent =
  | { type: 'meeting-start'; goal: string; participants: AgentId[]; proposal: string }
  | { type: 'meeting-speaker-start'; agent: AgentId; role: string }
  | { type: 'meeting-speaker-done'; entry: MeetingEntry }
  | { type: 'meeting-synthesizing' }
  | { type: 'meeting-done'; result: MeetingResult };

export interface LeadHandoffInfo {
  fromAgent: AgentId;
  toAgent: AgentId;
  reason: string;
}

export type { Asset, MediaRequest } from '../../../src/core/mediaTypes.js';
import type { Asset, MediaMode } from '../../../src/core/mediaTypes.js';

export interface CreativeReceipt {
  agent: AgentId;
  status: 'generated' | 'declined' | 'failed';
  reason?: string;
  /** Display data only. A receipt never grants permission to start work. */
  flow?: {
    state: 'waiting' | 'ready' | 'recovered';
    recipients: AgentId[];
    tasks: number;
    finish?: 'completed' | 'early' | 'late-failure' | 'timeout';
    evidence?: 'workspace' | 'tool';
    verifiedAt?: number;
    authorizedAt?: number;
  };
}

/** Inert, recoverable proposal. No CLI sessions or authorization survive here. */
export interface PendingImagePlan {
  projectKey: string;
  conversationId: string;
  userId: string;
  plan: Plan;
  references: import('./references.js').ReferencePin[];
  binding: string;
}

export interface LeadTurnResponse {
  pendingImage?: PendingImagePlan;
  imageJob?: CreativeReceipt;
  references?: import('./references.js').ReferencePin[];
  artifact?: Asset;
  reply: string;
  plan: Plan | null;
  planErrors: string[];
  costUsd?: number;
  totalCostUsd: number;
  sessionId?: string;
  agent?: AgentId;
  handoff?: LeadHandoffInfo;
  meeting?: MeetingResult | null;
}

export interface PersistedLeadState {
  configuredLead?: AgentId;
  lastDelivery?: string;
  sessionId?: string;
  activeAgent?: AgentId;
  totalCostUsd?: number;
  history?: { role: 'user' | 'assistant'; agent?: AgentId; text: string }[];
}

export interface ConversationSummary {
  pendingAssistance?: number;
  interruptedAssistance?: number;
  id: string;
  title: string;
  updatedAt?: string;
  count: number;
  pending: number;
  snippet: string;
  matchId?: string;
}

export type PermissionMode = import('../../../src/core/permissions.js').PermissionMode;

export interface PersistedWorkspace {
  requests?: import('../../../src/core/assistance.js').HelpCard[];
  /** Only the restrictive preference can be restored from disk. */
  askBeforeRun?: boolean;
  conversationId?: string; // Missing in workspaces created before 0.2.5.
  conversationTitle?: string;
  messages: ChatMessage[];
  meetingEnabled: boolean;
  runId: string | null;
  runMode: IsolationMode | null;
  runStartSha?: string;
  runTitle?: string;
  runWarnings: string[];
  planReviews?: PlanReview[];
  liveTasks: LiveTaskRecord[];
  delivery?: Delivery;
  lastReview?: string;
  lastReviewer?: AgentId;
  lead?: PersistedLeadState;
}

export type InitialTeam = Pick<TeamSettings, 'enabledAgents' | 'lead'>;
export interface CreateProjectInput {
  name: string;
  existingDir?: string;
  context?: string;
  initGit?: boolean;
}

export interface ExecuteResponse {
  run: RunResult;
  review?: string;
  reviewer?: AgentId;
  totalCostUsd: number;
}

export interface OpeningDraft {
  conversationId: string;
  text: string;
  recent: Pick<ChatMessage, 'role' | 'content' | 'id'>[];
}

export type ProjectChanges =
  | { kind: 'repository'; files: {name: string; status: string}[]; clean: boolean; limited: boolean }
  | { kind: 'unavailable'; missingGit?: boolean }
  | { kind: 'folder' | 'timeout' };

export interface ProjectEntry {
  name: string;
  path: string;
  /** A previous overview at the same path might describe a different directory. */
  projectKey?: string;
  /** Advisory only. Writes always revalidate the actual project and revision. */
  gitState?: 'unchecked' | 'checking' | 'unavailable';
  isGit: boolean;
  isClean?: boolean;
  hasProjectMd: boolean;
  hasLocalConfig: boolean;
  lastOpenedAt?: string;
  runCount: number;
  lastRunAt?: string;
  source: 'projectsDir' | 'recent';
  context?: string;
}

export interface DeleteProjectResult {
  removed: boolean;
  trashed: boolean;
}

export interface UpdateProjectInput {
  dir: string;
  name?: string;
  context?: string;
}

export interface HistoricalRun {
  singleWork?: { member: AgentId; head: string };
  conversationId?: string;
  runId: string;
  cwd: string;
  projectName: string;
  goal: string;
  summary: string;
  mode: IsolationMode;
  startSha?: string;
  outcome?: Delivery['outcome'];
  verification?: Delivery['verification']['status'];
  ok: boolean | null;
  totalTasks: number;
  doneTasks: number;
  failedTasks: number;
  startedAt: string;
  logDir: string;
  hasReview: boolean;
  reviewer?: AgentId;
}

export interface HistoricalRunDetail {
  /** The stored candidate could not be confirmed as the current single-member result. */
  unconfirmedWork?: true;
  meta: HistoricalRun;
  plan: Plan;
  result?: RunResult;
  recoveryPath?: string;
  retryTasks?: string[];
  review?: string;
  logs: Record<string, string>;
}

export interface ConfigSnapshot {
  engines?: Partial<Record<AgentId, import('../../../src/core/registry.js').EngineView>>;
  projectTrust?: import('../../../src/core/configFiles.js').ProjectTrust;
  team?: TeamSettings;
  projectEffective?: HubConfig;
  globalEffective: HubConfig;
  effective: HubConfig;
  globalRaw: Record<string, unknown>;
  projectRaw: Record<string, unknown> | null;
  globalPath: string;
  projectPath: string | null;
}

export type NodeInfo =
  | {source: 'managed' | 'system'; node: string; npm: string}
  | {source: 'unavailable'; message: string; issue?: 'development' | 'space' | 'permissions' | 'archive' | 'setup'};

export interface DesktopMeta {
  nodeRuntime?: NodeInfo;
  mode: 'electron' | 'mock';
  platform: string;
  hubHome: string;
  projectsDir: string;
  enrichedPath: string;
}

export type ProjectNotice =
  '待审阅' | '已回滚' | '已丢弃' | '待确认' | '新回复' | '已完成' | '已取消' | '部分完成' | '需检查' | '失败';
export interface WorkspaceState extends Omit<PersistedWorkspace, 'lead'> {
  conversationId: string;
  path: string;
  revision: number;
  permissionMode: PermissionMode;
  activity: ProjectActivity;
  jobId?: string;
  jobStartedAt?: number;
  activeAgent?: AgentId;
  phase: string;
  notice?: ProjectNotice;
  totalCostUsd: number;
  saveError?: string;
}

export interface WorkspaceUpdate {
  completedActivity?: ProjectActivity;
  state: WorkspaceState;
  reason: 'change' | 'run-start' | 'finished' | 'assistance';
}

export type PlanReview = import('../../../src/core/adaptive.js').PlanReview;

export type WorkspaceAction =
  | { type: 'adaptive'; messageId: string; enabled: boolean }
  | { type: 'toggle-meeting' }
  | { type: 'assign'; messageId: string; taskId: string; agent?: AgentId }
  | { type: 'cancel-plan'; messageId: string }
  | { type: 'read'; revision: number }
  | { type: 'reset'; from?: string }
  | { type: 'switch-conversation'; from: string; id: string; hasDraft?: boolean }
  | { type: 'rename-conversation'; from: string; title: string }
  | { type: 'stop'; jobId: string };

export interface OpenProjectResult {
  pendingAccounts?: boolean;
  workspace: WorkspaceState;
  project: ProjectEntry;
  statuses: AgentSnapshot[];
  config: ConfigSnapshot;
  leadReady: boolean;
  leadError?: string;
}

export interface ActionFeedback {
  ok: boolean;
  message: string;
}

export type LiveTaskStatus = 'queued' | 'running' | 'merging' | TaskStatus;

export type { TaskCommand, TaskControlState, TaskAction } from '../../../src/core/taskControl.js';

export interface LiveTaskRecord {
  control?: import('../../../src/core/taskControl.js').TaskControlState;
  mergedRange?: { base: string; head: string };
  steps?: import('../../../src/core/journal.js').WorkStep[];
  workerId?: string;
  promptChars?: number;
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
  keptWorktree?: string;
  check?: Check;
  mergeDetail?: string;
  mergeOk?: boolean;
  startedAt?: number;
  lastOutputAt?: number;
  text?: string;
  handoffHistory?: TaskHandoff[];
  retries?: import('../../../src/core/retry.js').TaskRetry[];
}

export type PlanDecision = 'pending' | 'running' | 'executed' | 'revised' | 'cancelled';

export interface ChatMessage {
  pendingImage?: PendingImagePlan;
  imageJob?: CreativeReceipt;
  references?: import('./references.js').ReferencePin[];
  leadRoute?: Omit<import('./leadRouting.js').LeadRoute,'request'>;
  planningUsage?: import('./coordination.js').GoalUsage;
  /** Last classic run of this plan, used only to attribute resumed work. */
  executionRunId?: string;
  demandId?: string;
  leadSkills?: string[];
  assistance?: import('../../../src/core/assistance.js').AssistanceHistory;
  direct?: boolean;
  files?: Asset[];
  artifact?: Asset;
  mediaMode?: MediaMode;
  id: string;
  role: 'user' | 'lead' | 'review' | 'system' | 'meeting';
  content: string;
  timestamp: string;
  plan?: Plan;
  planErrors?: string[];
  planDecision?: PlanDecision;
  coordinationId?: string;
  repairDrafts?: string[];
  adaptive?: boolean;
  overrides?: Record<string, AgentId>;
  assignments?: Record<string, { agent: AgentId; reason: string }>;
  delivery?: Delivery;
  costUsd?: number;
  runId?: string;
  reviewer?: AgentId;
  agent?: AgentId;
  handoff?: LeadHandoffInfo;
  isError?: boolean;
  meeting?: MeetingResult;
  meetingLive?: {
    goal: string;
    participants: AgentId[];
    speaking: AgentId[];
    synthesizing: boolean;
    entries: MeetingEntry[];
  };
}

export type NavTab = 'chat' | 'board' | 'deliverables' | 'projects' | 'accounts' | 'config';

export type ProjectActivity = 'idle' | 'thinking' | 'meeting' | 'running' | 'reviewing';
