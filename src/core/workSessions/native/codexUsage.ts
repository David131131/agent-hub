import type { AgentRunOptions } from '../../types.js';
import type { TokenUsage } from '../../usage.js';
import { usageReportFor, type UsageReport } from '../../adapters/usage.js';
import { uuid } from './codex.js';

const counters = ['input', 'output', 'cacheRead', 'reasoning'] as const;
export type CodexTotals = { tokens: number } & Partial<Record<(typeof counters)[number], number>>;
export type CodexMeter = { version?: string; thread?: string; total?: CodexTotals };
// Kept out of prompts, usage tags and raw process arguments. Native option
// wrappers use object spread, so the private key survives named adapters.
const meter = Symbol('codex-usage');
type Metered = AgentRunOptions & { [meter]?: CodexMeter };
export function trackCodex(options: AgentRunOptions, history: CodexMeter): AgentRunOptions {
  const bound: Metered = { ...options, [meter]: history };
  return bound;
}
// A bare resumeId or usage tag must never turn an ordinary call into a resume.
// The host attaches the private meter only for the authorized consultation.
export function isCodexConsultation(options: AgentRunOptions): boolean {
  const state = (options as Metered)[meter];
  return (
    process.platform === 'darwin' &&
    options.mode === 'readonly' &&
    options.usageTag?.kind === 'consultation' &&
    !options.isolatedMedia &&
    !!state &&
    supportedExecVersion(state.version) &&
    state.thread === options.resumeId &&
    (options.resumeId === undefined || uuid(options.resumeId))
  );
}

export function supportedExecVersion(version?: string) {
  return typeof version === 'string' && /^(?:codex-cli )?0\.179\.0$/.test(version);
}

function totals(report: UsageReport) {
  if (report.tokens === undefined) return;
  const result: CodexTotals = { tokens: report.tokens };
  for (const field of counters) {
    const n = report.tokenUsage?.[field];
    if (n !== undefined) result[field] = n;
  }
  return result;
}
export function validCodexTotals(n: CodexTotals) {
  if (!n || !Number.isSafeInteger(n.tokens)) return false;
  const { tokens, input, output, cacheRead, reasoning } = n;
  if (![tokens, ...counters.map((k) => n[k])].every((x) => x === undefined || (Number.isSafeInteger(x) && x >= 0)))
    return false;
  if (
    (input ?? 0) + (output ?? 0) > tokens ||
    (input !== undefined && output !== undefined && input + output !== tokens)
  )
    return false;
  return (cacheRead ?? 0) <= (input ?? tokens) && (reasoning ?? 0) <= (output ?? tokens);
}
function difference(current: CodexTotals, previous: CodexTotals): CodexTotals | undefined {
  const diff: CodexTotals = { tokens: current.tokens - previous.tokens };
  for (const key of counters) {
    const a = current[key],
      b = previous[key];
    if (a !== undefined && b !== undefined) diff[key] = a - b;
  }
  return validCodexTotals(diff) ? diff : undefined;
}
function project(c: CodexTotals): UsageReport {
  const { tokens, ...parts } = c;
  const tokenUsage: TokenUsage = { scope: 'delta', ...parts };
  if (parts.cacheRead !== undefined) tokenUsage.cacheInInput = true;
  if (parts.reasoning !== undefined) tokenUsage.reasoningInOutput = true;
  return { tokens, tokenUsage };
}
// A real 0.179.0 exec resume reports the whole thread in turn.completed.
// Only a verified receipt for the exact checkout thread can advance this
// baseline. Never attempt a subtraction after a counter reset/version change.
export function execUsage(opts: AgentRunOptions, session: string | undefined, usage: UsageReport): UsageReport {
  const state = (opts as Metered)[meter];
  const current = totals(usage);
  const resume = opts.resumeId;
  const consultation = isCodexConsultation(opts);
  // The ledger sums any numeric tokens, even with an unknown scope. Never put
  // a cumulative or unverified consultation total into a per-call record.
  const unknown: UsageReport = !usage.tokenUsage
    ? {}
    : consultation
      ? { tokenUsage: { scope: 'unknown' } }
      : { tokens: usage.tokens, tokenUsage: { ...usage.tokenUsage, scope: 'unknown' } };
  const trustworthy = current && validCodexTotals(current);
  const first = consultation && !trustworthy ? unknown : usage;
  if (!state || !supportedExecVersion(state.version) || !uuid(session) || (resume && resume !== session))
    return resume ? unknown : first;
  const prior = state.thread === session ? state.total : undefined;
  state.thread = session;
  state.total = trustworthy ? current : undefined;
  if (!resume) return first;
  if (!prior || !validCodexTotals(prior) || !state.total) return unknown;
  const delta = difference(state.total, prior);
  if (!delta) {
    state.total = undefined;
    return unknown;
  }
  return project(delta);
}

// app-server emits both a thread total and the latest request. Compute each
// field relative to the pre-turn snapshot, never by summing notifications.
export function codexTurnUsage() {
  let latest: CodexTotals | undefined;
  let baseline: CodexTotals | undefined;
  let report: UsageReport = {};
  return {
    update(raw: unknown) {
      if (!raw || typeof raw !== 'object') return;
      const { total, last } = raw as { total?: unknown; last?: unknown };
      const current = totals(usageReportFor(total, 'codex', 'delta'));
      const request = totals(usageReportFor(last, 'codex', 'request'));
      if (
        !current ||
        !request ||
        !validCodexTotals(current) ||
        !validCodexTotals(request) ||
        current.tokens < request.tokens
      )
        return;
      if (latest && current.tokens <= latest.tokens) return;
      if (!latest) {
        baseline = difference(current, request);
        if (!baseline) return;
        report = project(request);
      } else {
        const step = difference(current, latest);
        const delta = baseline && difference(current, baseline);
        if (!step || !delta || step.tokens < request.tokens) return;
        report = project(delta);
      }
      latest = current;
    },
    result() {
      return report;
    },
  };
}
