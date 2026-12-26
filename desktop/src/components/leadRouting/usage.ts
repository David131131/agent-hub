import type { GoalUsage } from '../../shared/coordination.js';

// A missing receipt is not a zero-token request. Use the host's linked totals,
// never infer execution cost by subtracting two possibly partial values.
export function usageSummary(usage: GoalUsage) {
  const { calls, reported, planningCalls, planningTokens, rows } = usage;
  const local = usage.localPlan === true && planningCalls === 0;
  const planningReported = planningCalls > 0 &&
    (planningTokens > 0 || rows.some(r => r.kind === 'lead' && r.tokens != null));
  const missing = Math.max(0, calls - reported);
  const failed = rows.filter(r => r.status === 'failed' && r.tokens != null);
  const timed = usage.durationMs > 0 || rows.some(r => r.durationMs != null);
  return {
    local,
    tokens: reported > 0 ? usage.tokens : undefined,
    planning: local ? 0 : planningReported ? planningTokens : undefined,
    duration: timed ? usage.durationMs : undefined,
    failedTokens: failed.length ? failed.reduce((n,r) => n + r.tokens!, 0) : undefined,
    missing,
    incomplete: usage.incomplete || missing > 0,
  };
}
