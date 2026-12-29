import type { ReviewSource } from './consultations.js';
import type { AgentId, AgentSnapshot, WorkspaceState } from './types.js';
import type { Check, CheckProgress, Verification } from '../../../src/core/verification.js';

export interface WorkMember {
  id: AgentId;
  label: string;
  engine: 'native' | 'hub';
  fingerprint: string;
  resume: 'native' | 'history';
  images?: boolean;
  liveInput?: boolean; // opt-in for a supported native worker
  note?: string;
  blocked?: string;
}
export type WorkPhase =
  | 'confirming'
  | 'running'
  | 'waiting'
  | 'checking'
  | 'stopping'
  | 'pending'
  | 'published'
  | 'discarded'
  | 'reverted'
  | 'failed'
  | 'stopped'
  | 'interrupted';
export interface WorkRound {
  validation?: import('../../../src/core/validationPolicy.js').ValidationSummary;
  referenceNames?: string[];
  goalStage?: { id: string; index: number }; // Display grouping only, never a grant or review permission.
  awaitingApproval?: boolean; // transient, never a new permission
  id: string; // runId, also the request identifier
  taskId: string;
  prompt: string;
  phase: WorkPhase;
  message: string;
  started: number;
  approvedAt?: number;
  ended?: number;
  from?: string; // exact source commit
  head?: string; // resulting candidate commit
  continuity?: 'new' | 'verified' | 'unverified' | 'history';
  answer?: string;
  answerTruncated?: boolean;
  activity: string[]; // bounded safe labels, oldest first
  checkProgress?: CheckProgress & { candidateFiles?: number };
  // Observations from this run only. Do not persist them or use them for authorization.
  live?: {
    stage: 'preparing' | 'queued' | 'dispatching' | 'executing' | 'finishing';
    since: number;
    lastOutputAt?: number;
    lastFileAt?: number;
  };
  lastToolAt?: number; // last observed tool event, not a progress estimate
  files: string[]; // changes for this round
  checks: Check[];
  checkPlan?: string;
  revalidatedFrom?: string;
  recheck?: { head: string; at: number; checks: Check[] };
  verification?: Verification['status'];
  calls?: number;
  tokens?: number;
  includedCacheRead?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheRead?: number;
  canReview?: boolean;
  liveInput?: boolean; // explicitly requested for this round
  canSteer?: boolean; // ephemeral, only while the exact native turn is active
  guidance?: { id: string; text: string; at: number; status: 'sending' | 'received' | 'unknown' | 'rejected' }[];
}
export interface WorkSession {
  id: string;
  member: WorkMember;
  forkedFrom?: { sessionId: string; candidateId: string; head: string };
  // Navigation only. Never a source of content, authority or native thread IDs.
  followUpOf?: ResolvedWork;
  title: string;
  draft: string;
  updated: number;
  rounds: WorkRound[]; // oldest first
  candidateId?: string; // latest pending run, preserved on failure
  blocked?: string;
}
export interface ResolvedWork {
  sessionId: string;
  runId: string;
  head: string;
  phase: 'published' | 'discarded' | 'reverted';
}
export type WorkPair = [string, string];
export type WorkVersions = [string | null, string | null]; // candidate run IDs, ordered like ids
export interface WorkCombination {
  awaitingApproval?: boolean;
  id: string; // run ID
  inputs: WorkPair;
  heads: WorkPair;
  phase: 'checking' | 'pending' | 'conflict' | 'failed' | 'stopped' | 'published' | 'discarded' | 'reverted';
  message: string;
  stale?: boolean;
  head?: string;
  files: string[];
  overlaps: string[];
  checks: Check[];
  verification?: Verification['status'];
  canReview?: boolean;
}
export interface WorkGroup {
  id: string;
  ids: WorkPair; // inviter, peer
  tasks: WorkPair;
  starting: WorkVersions;
  afterFirst: boolean;
  transfer?: { from: string; text: string; accepted: boolean; candidateId: string };
  combination?: WorkCombination;
  blocked?: string; // combination only
}
export type GroupCommand = { projectKey: string; id: string; versions: WorkVersions } & (
  | { type: 'invite'; peerId: string; tasks: WorkPair; afterFirst: boolean }
  | ({ groupId: string } & (
      | { type: 'reference' | 'offer'; text: string }
      | { type: 'answer'; accept: boolean; candidateId: string }
      | { type: 'combine' | 'disband' }
    ))
);
export interface WorkState {
  rechecking?: { candidateId: string; head: string; stage: string; started: number; checkProgress?: CheckProgress };
  groups?: WorkGroup[];
  projectKey: string;
  revision: number;
  members: WorkMember[];
  sessions: WorkSession[]; // most recently active first
  warning?: string;
  remaining?: number; // undefined = no daily limit
  busy?: string; // blocks new runs, not reading, drafting or stopping
}
export type WorkCommand =
  | GroupCommand
  | { type: 'list' }
  | ({ projectKey: string } & (
      | { type: 'create'; member: AgentId; fingerprint: string;
          suggestion?: { topicId: string; messageId: string; text: string } }
      | { type: 'followUp'; source: ResolvedWork; fingerprint: string; expectedNote?: string }
      | { type: 'recheck'; id: string; candidateId: string; head: string }
      | { type: 'revalidate'; id: string; candidateId: string; head: string }
      | { type: 'pinReview'; id: string; candidateId: string; head: string }
      | { type: 'fork'; id: string; candidateId: string; head: string; fingerprint: string; notes?: string }
      | { type: 'appendReview'; id: string; topicId: string; messageId: string; text: string;
          candidateId: string; head: string; fingerprint: string; expectedDraft: string }
      | { type: 'draft'; id: string; text: string }
      | { type: 'rename'; id: string; title: string }
      | {
          type: 'run';
          allowResources?: true;
          files?: import('../../../src/core/mediaTypes.js').Upload[];
          liveInput?: boolean;
          id: string;
          text: string;
          fingerprint: string;
          lastId?: string;
          candidateId?: string;
          groupId?: string;
          evidence?: { runId: string; head: string; bytes: Uint8Array };
        }
      | { type: 'steer'; id: string; requestId: string; text: string; guidanceId: string; fingerprint: string }
      | { type: 'stop'; id: string; requestId: string }
    ));
export interface WorkProgress {
  others?: WorkProgress[];
  id: string;
  title: string;
  member: AgentId;
  message: string;
  requestId: string;
}
export interface WorkClient {
  filePatch?(id: string, name: string): Promise<{ text: string; truncated: boolean }>;
  workSessions(dir: string, command: WorkCommand): Promise<WorkState>;
  onWorkSessions(fn: (dir: string, progress?: WorkProgress) => void): () => void;
  currentWork?(): Promise<Record<string, WorkProgress>>;
}
export interface WorkSessionProps {
  dir: string;
  client: WorkClient;
  workspace: WorkspaceState;
  statuses: AgentSnapshot[];
  onReview: (runId: string) => void;
  onAssistance: (requestId?: string) => void; // work round id
  onLeadDraft?: (text: string) => void | Promise<void>;
  onConsultDraft?: (member: AgentId, text: string, fingerprint?: string, projectKey?: string, reviewSource?: ReviewSource) => Promise<void>;
  onPreview?: (runId: string) => void;
  evidence?: { id: string; file: File; runId: string; projectKey: string; head: string };
  onClearEvidence?: (file: File) => void;
  focus?: { id: string; nonce: number };
}
