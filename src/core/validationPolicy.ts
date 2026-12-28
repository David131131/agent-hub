/** A preference for dividing verification work. Never an authorization or a tool restriction. */
export const validationModes = ['economy', 'smart', 'deep', 'native'] as const;
export type ValidationMode = (typeof validationModes)[number];

/** Excludes modes that avoid extra tools. Enabling a tool also needs a grant. */
export function canOfferPageTool(mode: ValidationMode = 'smart') {
  return mode === 'smart' || mode === 'deep';
}

/** Process-local correlation only. Neither the key nor tool arguments belong in a work record. */
export interface NativeCheckEvent {
  kind: 'test' | 'typecheck' | 'build' | 'lint';
  key: string;
  result: 'passed' | 'failed';
}

export interface ValidationProgress {
  level: 'observe' | 'repeat' | 'wrap';
  kind: NativeCheckEvent['kind'];
  count: number;
  /** Number of different checks per repeated sequence. Count includes the partial last sequence. */
  period?: number;
  result: NativeCheckEvent['result'];
}

/** Display-only, never a substitute for an independently verified candidate. */
export interface ValidationSummary {
  mode: ValidationMode;
  scope: 'focused' | 'standard' | 'investigation';
  checks: number; // completed native checks observed, not a total across all tools
  local?: number;
  /** Opted-in pre-delivery observations. Never treated as delivery checks or model calls. */
  livePage?: {
    runs: number;
    reads: number;
    unchanged: number;
    failures: number;
    incomplete: number;
  };
  /** Host observed suspension during this round. Duration and usage are unchanged. */
  sleepObserved?: boolean;
  repeat?: ValidationProgress;
  extended?: boolean;
  self?: { tokens: number; method: 'reported' | 'estimated'; total: number };
}
