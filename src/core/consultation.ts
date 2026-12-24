import type { AgentAdapter } from './adapters/index.js';
import type { AgentId, AgentRunResult } from './types.js';

export interface ConsultationTurn {
  adapter: AgentAdapter;
  agent: AgentId;
  cwd: string;
  topicId: string;
  text: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  resumeId?: string;
  images?: string[];
  signal: AbortSignal;
  timeoutMs: number;
}
export type RunConsultation = (options: ConsultationTurn) => Promise<AgentRunResult>;
