import type { DesktopCase } from '../../src/shared/desktopChecks.js';

export interface DesktopResult {
  state: 'passed' | 'failed' | 'manual' | 'unsupported';
  actual: string; // safe summary only, never raw content, input or credentials
}
export interface DesktopProbe {
  readonly signal: AbortSignal;
  // On resume check the postcondition only. Never replay an interrupted action.
  check(step: DesktopCase, verifyOnly: boolean, signal: AbortSignal): Promise<DesktopResult>;
  capture(signal: AbortSignal): Promise<Uint8Array>;
  takeover(manual: boolean): Promise<void>;
}
