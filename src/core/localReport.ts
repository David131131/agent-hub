import type { Plan } from './types.js';
import type { RunResult } from './executor.js';

/** A user-selected fast path. Keep the separate reviewer on uncertain, recovered
 * or multi-task deliveries. Never skip execution, verification or acceptance. */
export function reportSuffices(plan: Plan, run: RunResult): boolean {
  // The executor's ok flag includes publication. Desktop candidates are
  // intentionally unpublished until the user accepts them.
  const pending = run.delivery?.outcome==='pending' && !!run.delivery.comparison?.head;
  if ((!run.ok && !pending) || plan.tasks.length !== 1 || run.results.length !== 1 || run.retryOf ||
      run.effectivePlan || run.planReviews?.length) return false;
  const [r] = run.results;
  if (r.task.id !== plan.tasks[0].id || r.status !== 'done' || !r.ok || r.error || r.keptBranch ||
      r.keptWorktree || r.electronIssue || r.retries?.length || r.handoffHistory?.length ||
      (r.check && r.check.state !== 'passed')) return false;
  const d = run.delivery;
  if (!d || d.error || d.cleanupWarning || d.reviewTaskIds?.length || d.comparison?.incomplete ||
      d.recovery?.incomplete || !((pending && !d.published) ||
        (d.outcome === 'completed' && d.published))) return false;
  const v = d.verification;
  return v.status === 'passed' && v.checks.length > 0 && v.checks.every(c => c.state === 'passed') &&
    !v.repairs.length && !v.baseline.some(c => c.state !== 'passed');
}
