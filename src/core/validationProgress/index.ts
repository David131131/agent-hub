import type { NativeCheckEvent, ValidationMode, ValidationProgress } from '../validationPolicy.js';

// Both a count and elapsed time are required. The clock is only sampled
// on a completed check; waiting, silence and partial output never advance it.
const thresholds = {
  economy: { observe: [3, 5_000], repeat: [4, 15_000], wrap: [5, 30_000] },
  smart: { observe: [3, 10_000], repeat: [4, 30_000], wrap: [6, 60_000] },
  deep: { observe: [4, 30_000], repeat: [6, 60_000], wrap: [8, 120_000] },
} as const;

function valid(event: NativeCheckEvent) {
  return event && (event.kind === 'test' || event.kind === 'typecheck' || event.kind === 'build' || event.kind === 'lint')
    && (event.result === 'passed' || event.result === 'failed')
    && typeof event.key === 'string' && /^[0-9a-f]{32,64}$/.test(event.key);
}

/**
 * One detector per active round. The host supplies only trusted, serial
 * completions and resets on a file change, new instruction, authorization,
 * pause, competing operation or loss of evidence. Never persist the key.
 */
export function createValidationProgress(opts: { mode: ValidationMode; repeatExpected: boolean }) {
  const policy = opts.repeatExpected === false && Object.hasOwn(thresholds, opts.mode) && opts.mode !== 'native'
    ? thresholds[opts.mode] : undefined;
  let streak: (NativeCheckEvent & { first: number; last: number; count: number }) | undefined;

  function reset() {
    streak = undefined;
  }

  function record(event: NativeCheckEvent, now: number): ValidationProgress | undefined {
    if (!policy || !valid(event) || !Number.isSafeInteger(now) || now < 0) {
      reset();
      return;
    }
    // Simultaneous completions and replayed or out-of-order events do not
    // provide evidence of separate, sequential tests.
    if (streak && now - streak.last < 1_000) {
      reset();
      return;
    }
    const { kind, result, key } = event;
    if (!streak || now - streak.last > 120_000 || streak.key !== key || streak.kind !== kind || streak.result !== result) {
      streak = { kind, result, key, first: now, last: now, count: 1 };
      return;
    }
    streak.last = now;
    const count = ++streak.count;
    for (const level of ['wrap', 'repeat', 'observe'] as const) {
      if (level === 'wrap' && result !== 'passed') continue;
      const [required, duration] = policy[level];
      if (count >= required && now - streak.first >= duration) return { level, kind, result, count };
    }
  }

  return { record, reset };
}
