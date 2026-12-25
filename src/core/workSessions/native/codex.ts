import type { NativeTurn } from '../contract.js';
import type { AgentRunOptions } from '../../types.js';

// A bound work turn opts into Codex thread handling. A resumeId alone is
// insufficient: ordinary jobs, consultations and Lead calls keep exec semantics.
const work = Symbol('codex-work-turn');
const steering = Symbol('codex-live-turn');
export function codexWorkOptions(options: AgentRunOptions, onSteer?: NativeTurn['onSteer']) {
  return { ...options, [work]: true as const, [steering]: onSteer };
}
export function steeringListener(options: AgentRunOptions) {
  return isCodexWork(options) ? (options as ReturnType<typeof codexWorkOptions>)[steering] : undefined;
}
export function isCodexWork(options: AgentRunOptions) {
  return (options as Partial<ReturnType<typeof codexWorkOptions>>)[work] === true;
}

// Codex also accepts thread names. Never let a name, prefix or --last select
// a different conversation when the exact saved thread has disappeared.
export function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) &&
    !/^0{8}-(?:0{4}-){3}0{12}$/.test(value)
  );
}

export function codexReceipt(expected: string | undefined) {
  const controller = new AbortController();
  let id: string | undefined,
    completed = false,
    failed = false;
  return {
    signal: controller.signal,
    observe(type: string, value: unknown) {
      if (type === 'thread.started') {
        if (id !== undefined || completed || !uuid(value) || (expected !== undefined && value !== expected)) {
          controller.abort();
          return;
        }
        id = value;
      }
      if (expected && !id && (type === 'turn.started' || type === 'item.started')) controller.abort();
      if (type === 'turn.failed') failed = true;
      if (type === 'turn.completed') {
        if (completed) failed = true;
        completed = true;
      }
    },
    contradicted() {
      return failed;
    },
    sessionId() {
      return !controller.signal.aborted && completed && !failed ? id : undefined;
    },
  };
}
