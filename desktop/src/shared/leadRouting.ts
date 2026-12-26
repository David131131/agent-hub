import type {AgentId} from './types.js';

import { LEAD_MODES as leadModes } from '../../../src/core/usage.js';
export { leadModes };
export type LeadMode = typeof leadModes[number];

/** A recommendation never grants permission to run an agent. */
export interface LeadRoute {
  level: 'local' | 'light' | 'deep';
  reason: 'specified' | 'document' | 'edit' | 'uncertain' | 'complex' | 'manual';
  member?: AgentId;
  request: string;
}
