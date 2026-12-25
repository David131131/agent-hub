import type { AgentAdapter } from '../adapters/base.js';
import type { AgentId, AgentRunOptions, AgentRunResult } from '../types.js';

export interface NativeCapabilities {
  resume: 'native' | 'history';
  steer: 'available' | 'experimental' | 'unsupported';
  note?: string;
}
export type NativeCapabilitiesFor = (member: AgentId, cliVersion?: string) => NativeCapabilities;

export type NativeSteer = (text: string) => Promise<{ ok: boolean; dispatched: boolean; message: string }>;

// Internal to the main process. The caller verifies ownership of the checkout
// and conversation and supplies a single, authorized and metered worker.
export interface NativeTurn {
  adapter: AgentAdapter;
  member: AgentId;
  requestId: string;
  prompt: string;
  options: AgentRunOptions; // includes cwd, signal and any strictly bound resumeId
  cliVersion?: string;
  /** Explicit opt-in per invocation. Host rechecks authorization and meters each send. */
  onSteer?: (handle: NativeSteer | undefined) => void;
}
export type RunNativeTurn = (turn: NativeTurn) => Promise<
  AgentRunResult & {
    continuity: 'new' | 'verified' | 'unverified';
  }
>;
