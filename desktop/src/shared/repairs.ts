import type { AgentId } from './types.js';
import type { DesktopCheck } from './desktopChecks.js';

export interface RepairScope {
  dir: string;
  conversationId?: string; // defaults to the active conversation, independently verified in main
}
export interface RepairSelection extends RepairScope {
  checkId: string;
  selected: number[]; // zero-based failed step indices, at least one
}
/** Local readiness only. Permission to dispatch is checked separately. */
export interface RepairPreflight {
  mode: 'automatic' | 'manual' | 'stale';
  message: string;
  entry?: string;
  electronVersion?: string;
  dependencyCount?: number;
  issues?: string[];
}
export interface ReplayAttempt {
  startedAt: number;
  endedAt: number;
  phase: 'passed' | 'failed' | 'stopped' | 'incomplete';
  stage: 'preflight' | 'launch' | 'window' | 'check' | 'cancelled';
  partial: boolean;
  passed: number;
  total: number;
  message: string;
}
export interface RepairOffer {
  preflight?: RepairPreflight;
  token: string;
  sourceRunId?: string;
  sourceHead: string;
  agents: { id: AgentId; images: boolean; label: string }[];
  remaining?: number; // omitted for unlimited
  reason?: string;
}
export interface RepairRequest extends RepairScope {
  manualOnly?: boolean; // explicit consent to repair without automatic verification
  token: string; // one-use offer, binds report, indices, version and recipients
  agent: AgentId;
  attachIndex?: number; // optional selected failed step with a previewed shot
}
export type RepairPhase =
  'confirming' | 'repairing' | 'ready' | 'launching' | 'checking' | 'passed' | 'failed' | 'stopped' | 'incomplete';
export interface RepairRecord extends RepairScope {
  preflight?: RepairPreflight; // updated for the candidate once created
  manualOnly?: boolean;
  attempts?: ReplayAttempt[]; // last six completed replays, oldest first, no image handles
  id: string; // unique run ID, even before candidate creation
  phase: RepairPhase;
  message: string;
  startedAt: number;
  updatedAt: number;
  agent: AgentId;
  selected: number[];
  sourceHead: string;
  before: DesktopCheck; // no screenshot identifiers
  after?: DesktopCheck;
  candidateId?: string;
  head?: string;
  files: string[]; // changed vs source, review compares vs original project
  calls?: number;
  tokens?: number;
  partial?: boolean;
  canReplay: boolean;
  canReview: boolean;
}
export interface RepairClient {
  prepareDesktopRepair?(request: RepairSelection): Promise<RepairOffer>;
  startDesktopRepair?(request: RepairRequest): Promise<RepairRecord>;
  desktopRepairs?(scope: RepairScope): Promise<RepairRecord[]>; // latest first, active conversation
  replayDesktopRepair?(scope: RepairScope, id: string, failedOnly: boolean): Promise<RepairRecord>;
  controlDesktopRepair?(
    scope: RepairScope,
    id: string,
    command: 'pause' | 'resume' | 'takeover' | 'stop' | 'clear',
  ): Promise<void>;
}
