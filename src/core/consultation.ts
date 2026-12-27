import type { CodexMeter } from './workSessions/native/codexUsage.js';
import type { AgentAdapter } from './adapters/index.js';
import type { AgentId, AgentRunResult } from './types.js';

export interface ConsultationTurn {
  referenceFiles?: string[];
  adapter: AgentAdapter;
  agent: AgentId;
  cwd: string;
  topicId: string;
  text: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  resumeId?: string;
  /** Opt in only for a verified read-only Codex binding. Persist this per-topic
   * snapshot only after a successful reply with the matching sessionId. */
  codexMeter?: CodexMeter;
  images?: string[];
  signal: AbortSignal;
  timeoutMs: number;
}
export type RunConsultation = (options: ConsultationTurn) => Promise<AgentRunResult>;
