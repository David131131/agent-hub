import type {AgentId} from './types.js';

export const leadModes = ['smart', 'economy', 'deep', 'manual'] as const;
export type LeadMode = typeof leadModes[number];

/** A recommendation never grants permission to run an agent. */
export interface LeadRoute {
  level: 'local' | 'light' | 'deep';
  reason: 'specified' | 'document' | 'edit' | 'uncertain' | 'complex' | 'manual';
  member?: AgentId;
  request: string;
}
