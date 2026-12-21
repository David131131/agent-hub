import type { DesktopCase } from './desktopChecks.js';

export const MAX_SAVED_CASES = 32;
export const MAX_CASE_NAME = 48;
export function validCaseName(name: string) {
  // Reject invisible names, directional overrides and non-canonical aliases.
  return (
    name === name.trim() &&
    name === name.normalize('NFC') &&
    name.length <= MAX_CASE_NAME &&
    /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) &&
    !/[\p{C}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]/u.test(name)
  );
}

export interface SavedCase {
  name: string;
  steps: DesktopCase[];
  updatedAt: number;
}

// Creating an entry never overwrites another one. Only the version that was
// shown when the user confirmed an edit or deletion may be replaced.
export type DesktopCaseChange =
  | { name: string; steps: DesktopCase[]; expectedUpdatedAt?: number }
  | { name: string; remove: true; expectedUpdatedAt: number };

export interface DesktopCasesClient {
  desktopCases?(dir: string, change?: DesktopCaseChange): Promise<SavedCase[]>;
}
