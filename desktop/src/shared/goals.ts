import type { AgentId } from './types.js';
export interface GoalPolicy {
  mode: 'confirm' | 'smart' | 'auto';
  repairs: number; // 0–2
  handoffs: number; // 0–1
  adjustments: number; // 0–3
  backups: AgentId[]; // explicitly allowed, 0–3
}
export type GoalEventKind =
  | 'start'
  | 'stage'
  | 'repair'
  | 'handoff'
  | 'pause'
  | 'resume'
  | 'wait'
  | 'stop'
  | 'review'
  | 'recover'
  | 'decision';
export interface GoalEvent {
  at: number;
  kind: GoalEventKind;
  taskId?: string;
  member?: AgentId;
  sessionId?: string;
  roundId?: string;
  head?: string;
  message: string;
}
export interface GoalProgress {
  revision: number;
  state: 'running' | 'pausing' | 'paused' | 'waiting' | 'interrupted' | 'review' | 'stopped' | 'failed';
  current: number; // zero based
  done: string[]; // task IDs
  repairs: number;
  handoffs: number;
  adjustments: number;
  events: GoalEvent[];
  reason: string;
  canResume?: boolean;
  canRecover?: boolean;
  decision?: 'stage' | 'repair' | 'handoff' | 'unchecked' | 'blocked' | 'budget';
}
export type GoalAction = {
  type: 'goal';
  id: string;
  revision: number;
  action: 'pause' | 'takeover' | 'resume' | 'recover' | 'stop';
};
export interface GoalNotice {
  id: string;
  dir: string;
  projectKey: string;
  conversationId: string;
  messageId: string;
  title: string;
  message: string;
  at: number;
  kind: 'quiet' | 'decision' | 'assistance' | 'approval' | 'blocked' | 'review' | 'interrupted' | 'budget';
  sessionId?: string;
  runId?: string;
}
export interface GoalInboxState {
  items: GoalNotice[];
  muted: boolean;
}
export type GoalInboxAction =
  { type: 'list' } | { type: 'mute'; muted: boolean } | { type: 'snooze' | 'dismiss'; id: string };
export interface GoalInboxClient {
  goalInbox(action: GoalInboxAction): Promise<GoalInboxState>;
  onGoalInbox(fn: (state: GoalInboxState) => void): () => void;
  onOpenGoal(fn: (notice: GoalNotice) => void): () => void;
}
