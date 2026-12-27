/** A preference for dividing verification work. Never an authorization or a tool restriction. */
export const validationModes = ['economy', 'smart', 'deep', 'native'] as const;
export type ValidationMode = (typeof validationModes)[number];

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
  result: NativeCheckEvent['result'];
}

/** Display-only, never a substitute for an independently verified candidate. */
export interface ValidationSummary {
  mode: ValidationMode;
  scope: 'focused' | 'standard' | 'investigation';
  checks: number; // completed native checks observed, not a total across all tools
  local?: number;
  /** Host observed suspension during this round. Duration and usage are unchanged. */
  sleepObserved?: boolean;
  repeat?: ValidationProgress;
  extended?: boolean;
  self?: { tokens: number; method: 'reported' | 'estimated'; total: number };
}
