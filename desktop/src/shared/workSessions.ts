import type { AgentId, AgentSnapshot, WorkspaceState } from './types.js';
import type { Check, Verification } from '../../../src/core/verification.js';

export interface WorkMember {
  id: AgentId;
  label: string;
  engine: 'native' | 'hub';
  fingerprint: string;
  resume: 'native' | 'history';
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
  activity: string[]; // bounded safe labels, oldest first
  files: string[]; // changes for this round
  checks: Check[];
  verification?: Verification['status'];
  calls?: number;
  tokens?: number;
  canReview?: boolean;
}
export interface WorkSession {
  id: string;
  member: WorkMember;
  title: string;
  draft: string;
  updated: number;
  rounds: WorkRound[]; // oldest first
  candidateId?: string; // latest pending run, preserved on failure
  blocked?: string;
}
export interface WorkState {
  projectKey: string;
  revision: number;
  members: WorkMember[];
  sessions: WorkSession[]; // most recently active first
  warning?: string;
  remaining?: number; // undefined = no daily limit
  busy?: string; // blocks new runs, not reading, drafting or stopping
}
export type WorkCommand =
  | { type: 'list' }
  | ({ projectKey: string } & (
      | { type: 'create'; member: AgentId; fingerprint: string }
      | { type: 'draft'; id: string; text: string }
      | { type: 'rename'; id: string; title: string }
      | { type: 'run'; id: string; text: string; fingerprint: string; lastId?: string; candidateId?: string }
      | { type: 'stop'; id: string; requestId: string }
    ));
export interface WorkProgress {
  id: string;
  title: string;
  member: AgentId;
  message: string;
  requestId: string;
}
export interface WorkClient {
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
  onAssistance: () => void;
  focus?: { id: string; nonce: number };
}
