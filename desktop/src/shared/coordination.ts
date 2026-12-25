import type { AgentId, Plan } from './types.js';
import type { WorkMember, WorkCombination, WorkRound } from './workSessions.js';
import type { ConsultationMember } from './consultations.js';

export interface TaskChoice {
  taskId: string;
  title: string;
  member: AgentId;
  sessionId?: string; // empty = create a new, independent worker
  liveInput?: boolean;
}
export interface CoordinationChoice {
  tokenAlert?: number; // 0 or omitted = off, applies across workers in this delegation
  tasks: TaskChoice[]; // ordered as proposed, one or two
  afterFirst: boolean;
  combine: boolean;
  callLimit: number; // 1–12, at least task count
  minutes: number; // 5–180
}
export interface TaskGrant extends TaskChoice {
  fingerprint: string;
  label: string;
  prompt: string;
  lastId?: string;
  candidateId?: string;
  candidateHead?: string;
  reason: string;
}
export interface CoordinationGrant extends CoordinationChoice {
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
export interface CoordinatedTask {
  taskId: string;
  sessionId?: string;
  phase: 'queued' | 'blocked' | WorkRound['phase'];
  message: string;
  round?: WorkRound;
}
export interface CoordinationRecord {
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
  | { type: 'prepare' }
  | { type: 'start' | 'draft'; revision: string; choice: CoordinationChoice }
  | { type: 'status' | 'stop'; id: string; taskId?: string }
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
  dir: string;
  conversationId: string;
  messageId: string;
  plan: Plan;
  client: CoordinationClient;
  coordinationId?: string; // persisted after start or draft
  reviewers: ConsultationMember[];
  repairDrafts?: string[]; // task IDs already sent to the work draft
  onOpenWork: (sessionId: string) => void;
  onReview: (runId: string) => void;
  onPreview: (runId: string) => void;
  onAssistance: (runId: string) => void;
  onConsultDraft: (member: AgentId, text: string, fingerprint: string) => Promise<void>;
  onBack: () => void; // go back to existing plan without dispatch
}
