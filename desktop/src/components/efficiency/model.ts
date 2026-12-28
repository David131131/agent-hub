import type { ValidationProgress, ValidationSummary } from '../../../../src/core/validationPolicy.js';
import type { WorkRound } from '../../shared/workSessions.js';
import { inputTrend } from '../workSessions/inputTrend.js';

export function suggestFork(round:WorkRound, history?:readonly WorkRound[]) {
  if (!history || !round.canReview || !round.head || round.phase!=='pending' || !round.ended || round.revalidatedFrom) return false;
  const end=history.findIndex(r=>r.id===round.id);
  if (end<2 || history[end].head!==round.head || history[end].inputTokens!==round.inputTokens) return false;
  const recent=history.slice(0,end+1).filter(r=>!r.revalidatedFrom).slice(-3);
  return recent.slice(1).every(r=>r.continuity==='verified') && !!inputTrend(recent);
}

function valid(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

// No timing heuristic or command parsing in the renderer. A missing observation
// is not evidence of repetition, even when the worker has gone quiet.
export function repetition(summary: ValidationSummary): ValidationProgress | undefined {
  const p = summary.repeat;
  if (!p || !['repeat','wrap'].includes(p.level) ||
      !['test','typecheck','build','lint'].includes(p.kind) ||
      !['passed','failed'].includes(p.result) || (p.level==='wrap' && p.result!=='passed') ||
      (p.period != null && (!valid(p.period) || p.period<2 || p.period>4 || p.count<p.period*3 || p.result!=='passed')) ||
      !valid(summary.checks) || !valid(p.count) || p.count < 2 || p.count > summary.checks) return;
  return p;
}

export function reminder(round: WorkRound) {
  if (round.phase !== 'running' || round.ended != null || round.awaitingApproval ||
      round.live?.stage!=='executing' || round.guidance?.some(item=>item.status==='sending') ||
      !round.validation || !['economy','smart','deep'].includes(round.validation.mode)) return;
  return repetition(round.validation);
}

// Only compare a phase with its own denominator. Provider receipts can differ
// in what they include and must not be combined into a fabricated percentage.
export function selfUsage({self}: ValidationSummary) {
  if (!self || !valid(self.tokens) || !valid(self.total) || self.tokens > self.total ||
      (self.method !== 'reported' && self.method !== 'estimated')) return;
  return { ...self, fraction: self.total > 0 ? self.tokens / self.total : undefined };
}
