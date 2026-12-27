import type { GoalUsage } from '../../shared/coordination.js';
type Row = GoalUsage['rows'][number];

function reportedSum(rows: Row[]) {
  const known = rows.filter(r => r.tokens != null);
  return known.length ? known.reduce((total, r) => total + r.tokens!, 0) : undefined;
}

// Always use the host's assignment. A legacy Lead request can attest an
// explicit zero for planning but cannot establish the rest of the breakdown.
export function usageSummary(usage: GoalUsage) {
  const { calls, reported, planningCalls, planningTokens, rows } = usage;
  const local = usage.localPlan === true && planningCalls === 0;
  const planningReported = planningCalls > 0 &&
    (planningTokens > 0 || rows.some(r => (r.stage === 'planning' || (!r.stage && r.kind === 'lead')) && r.tokens != null));
  const pending = rows.filter(r => r.stage === 'execution' && r.status === 'started' && r.inFlight && r.tokens == null).length;
  const missing = Math.max(0, calls - reported - pending);
  const timed = usage.durationMs > 0 || rows.some(r => r.durationMs != null);
  const media = rows.filter(r => r.stage === 'media');
  const executions = rows.filter(r => r.stage === 'execution');
  const cacheRows = rows.filter(r => r.cacheRead != null);
  const cacheInInput = cacheRows.length > 0 && cacheRows.every(r => r.cacheInInput === true) &&
    cacheRows.reduce((total, r) => total + r.cacheRead!, 0) === usage.cacheRead;
  return {
    local,
    tokens: reported > 0 ? usage.tokens : undefined,
    planning: local ? 0 : planningReported ? planningTokens : undefined,
    ...(media.length ? { mediaCalls: media.length, media: reportedSum(media) } : {}),
    executionCalls: executions.length,
    execution: reportedSum(executions),
    cacheInInput,
    duration: timed ? usage.durationMs : undefined,
    failedTokens: reportedSum(rows.filter(r => r.status === 'failed')),
    pending,
    missing,
    incomplete: usage.incomplete || missing > 0,
  };
}
