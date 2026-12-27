import type { AgentId, Plan } from './types.js';
import type { WorkMember, WorkCombination, WorkRound } from './workSessions.js';
import type { ConsultationMember } from './consultations.js';

export type LeadStrategy = 'solo' | 'continue' | 'review' | 'parallel';
export interface StrategyAdvice {
  recommended: LeadStrategy | 'manual';
  reason: 'one' | 'linked' | 'supporting' | 'independent' | 'review' | 'assigned' | 'uncertain';
  primary?: AgentId;
  skills: string[];
}
export interface GoalUsage {
  validation?: (import('../../../src/core/validationPolicy.js').ValidationSummary & {
    member?: AgentId; priorAttempt?: boolean;
  })[];
  localPlan?: boolean; elapsedMs?: number; overheadMs?: number;
  calls:number; reported:number; tokens:number; input?:number; output?:number; cacheRead?:number;
  durationMs:number; planningTokens:number; planningCalls:number; failedCalls:number; incomplete:boolean;
  /** Only rows with an explicit overlap convention contribute. */
  uncachedInput?:number; reasoning?:number;
  /** Completed host checks do not start a model. */
  localChecks?:number;
  handoffMs?:number;
  rows:{
    agent:AgentId; kind:string; status:string; tokens?:number; durationMs?:number; cacheRead?:number;
    stage?:'planning'|'media'|'execution';
    /** Only set for a live reservation in the current process, never restored from the ledger. */
    inFlight?:true;
    input?:number; output?:number; cacheInInput?:boolean; promptChars?:number;
    uncachedInput?:number; reasoning?:number;
    phase?:'repair'|'verification'|'development';
  }[];
}
export interface TaskChoice {
  taskId: string;
  title: string;
  member: AgentId;
  sessionId?: string; // empty = create a new, independent worker
  liveInput?: boolean;
}
export interface CoordinationChoice {
  strategy?: LeadStrategy; // absent = original manual orchestration
  autonomy?: import('./goals.js').GoalPolicy;
  tokenAlert?: number; // 0 or omitted = off, applies across workers in this delegation
  tasks: TaskChoice[]; // ordered as proposed, one or two
  afterFirst: boolean;
  combine: boolean;
  callLimit: number; // 1–12, at least task count
  minutes: number; // 5–180
}
export interface TaskGrant extends TaskChoice {
  acceptance?: string; // frozen when approved, separate from the worker prompt
  fingerprint: string;
  label: string;
  prompt: string;
  lastId?: string;
  candidateId?: string;
  candidateHead?: string;
  reason: string;
}
// A read-only final check stays visible on the authorized record. It cannot
// supply a command, invoke another worker or attest that an item passed.
export interface JoinCheck {
  taskId:string;
  title:string;
  instructions:string;
  acceptance?:string;
}
export interface CoordinationGrant extends CoordinationChoice {
  joinCheck?:JoinCheck;
  backupMembers?: WorkMember[];
  authorization?: string;
  id: string;
  revision: string;
  projectKey: string;
  conversationId: string;
  messageId: string;
  base: string;
  ref: string;
  goal: string;
  tasks: TaskGrant[];
  expiresAt: number;
}
export type LeadSignalKind = 'confirmation' | 'duplicate' | 'overlap' | 'noCriteria' | 'waiting' | 'quiet' | 'blocked' |
  'conflict' | 'failed' | 'stale' | 'unverified' | 'budget' | 'unknownUsage' | 'interrupted' |
  'noChange' | 'stopped' | 'review' | 'running' | 'draft' | 'deliveryUnknown' | 'separate';
export interface LeadSignal {
  kind: LeadSignalKind;
  taskId?: string;
  files?: string[];
}
export interface LeadAdvice {
  strategy: 'single' | 'parallel' | 'sequence';
  signals: LeadSignal[]; // first = highest priority. Local observations only.
  criteria: { taskId: string; acceptance?: string; state: 'planned' | 'waiting' | 'failed' |
    'outdated' | 'unchecked' | 'checksPassed' | 'manual'; head?: string; passed: number; total: number }[];
  // An offer never implies permission to dispatch. Only the host creates the text.
  offers?: {taskId:string; revision:string; members:WorkMember[]; text:string}[];
}
export interface Reassignment {
  id:string; taskId:string; projectKey:string; member:AgentId; fingerprint:string; text:string;
}
export interface CoordinatedTask {
  evidence?: 'current' | 'stale' | 'unknown'; // version matched to this task
  reassigned?: { sessionId:string; member:AgentId }; // independent draft only
  taskId: string;
  sessionId?: string;
  phase: 'queued' | 'blocked' | WorkRound['phase'];
  message: string;
  round?: WorkRound;
}
export interface CoordinationRecord {
  usage?: GoalUsage;
  progress?: import('./goals.js').GoalProgress;
  advice?: LeadAdvice;
  reportedTokens?: number;
  unreportedCalls?: number;
  grant: CoordinationGrant;
  phase: 'running' | 'combining' | 'stopped' | 'interrupted' | 'failed' | 'completed' | 'draft';
  message: string;
  tasks: CoordinatedTask[];
  combination?: WorkCombination;
  calls: number;
  started: number;
  ended?: number;
}
export interface CoordinationSetup {
  joinCheck?:JoinCheck;
  strategy?: StrategyAdvice;
  advice?: LeadAdvice;
  projectKey: string;
  revision: string; // opaque preflight, required to confirm
  base: string;
  ref: string;
  members: WorkMember[];
  sessions: {
    id: string;
    member: AgentId;
    title: string;
    candidateId?: string;
    candidateHead?: string;
    lastId?: string;
    blocked?: string;
  }[];
  suggested: CoordinationChoice;
  reasons: Record<string, string>;
  blocked?: string;
  draftOnly?: boolean;
  remaining?: number;
  forcedSequence?: string;
  permission: string;
}
export type CoordinationAction =
  | import('./goals.js').GoalAction
  | { type: 'prepare' }
  | { type: 'start' | 'draft'; revision: string; choice: CoordinationChoice }
  | { type: 'status' | 'stop'; id: string; taskId?: string }
  | { type: 'reassign'; id: string; taskId: string; revision:string; member:AgentId; fingerprint:string }
  | { type: 'repair'; id: string; taskId: string };
export interface CoordinationClient {
  coordinate(
    dir: string,
    conversationId: string,
    messageId: string,
    command: CoordinationAction,
  ): Promise<CoordinationSetup | CoordinationRecord>;
  onWorkSessions(fn: (dir: string) => void): () => void;
}
export interface CoordinationProps {
  preferAutonomy?: boolean;
  onLeadDraft?:(text:string)=>void;
  dir: string;
  conversationId: string;
  messageId: string;
  plan: Plan;
  client: CoordinationClient;
  coordinationId?: string; // persisted after start or draft
  reviewers: ConsultationMember[];
  refreshRequest?: number; // explicit local progress request
  repairDrafts?: string[]; // task IDs already sent to the work draft
  onOpenWork: (sessionId: string) => void;
  onReview: (runId: string) => void;
  onPreview: (runId: string) => void;
  onAssistance: (runId: string) => void;
  onConsultDraft: (member: AgentId, text: string, fingerprint: string) => Promise<void>;
  onBack: () => void; // go back to existing plan without dispatch
}
