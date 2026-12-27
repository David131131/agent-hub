import type { UsageRecord } from '../usage.js';
import type { ValidationSummary } from '../validationPolicy.js';

/** The request counts are reported. Splitting implementation from subsequent
 * validation, adjustments and the closing answer is an estimate, never billing. */
export function hubStageUsage(records: readonly UsageRecord[], total?: number): ValidationSummary['self'] {
  if (!total || !Number.isSafeInteger(total) || records.length < 2) return;
  let all = 0, after = 0, found = false;
  const first=records[0];
  if (!first.runId || first.afterHubCheck) return;
  for (const r of records) {
    if (r.runId !== first.runId || r.agent !== first.agent || r.kind !== first.kind ||
        r.result === 'started' || r.inFlight || r.tokenUsage?.scope !== 'request' ||
        r.tokens == null || !Number.isSafeInteger(r.tokens) || r.tokens < 0 || (found && !r.afterHubCheck)) return;
    all += r.tokens;
    if (r.afterHubCheck) {
      after += r.tokens;
      found = true;
    }
  }
  if (found && all === total) return {total,tokens:after,method:'estimated'};
}
