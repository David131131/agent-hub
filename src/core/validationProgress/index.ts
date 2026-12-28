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

  // Recognize a serial sequence like typecheck → test → build. Compare
  // exact opaque receipts, not a list of similarly named commands. Never
  // include an identifier in a persisted summary or carry it across a reset.
  type Item = Pick<NativeCheckEvent,'key'|'kind'>;
  let sequence: Item[] = [];
  let position = 0;
  let since = 0;

  function pattern(event: NativeCheckEvent, now: number): ValidationProgress | undefined {
    if (!policy || event.result !== 'passed') {
      sequence = [];
      position = 0;
      return;
    }
    const {kind,key} = event;
    const expected = sequence[position % (sequence.length || 1)];
    if (position === sequence.length && sequence.length < 4 &&
        !sequence.some(item => item.kind === kind || item.key === key)) {
      if (!position) since = now;
      sequence.push({kind,key});
      position++;
      return;
    }
    if (sequence.length < 2 || expected?.kind !== kind || expected.key !== key) {
      sequence = [{kind,key}];
      position = 1;
      since = now;
      return;
    }
    const period = sequence.length;
    const cycles = Math.floor(++position / period);
    for (const level of ['wrap','repeat','observe'] as const) {
      const [required,duration] = policy[level];
      if (cycles >= Math.max(3,required - 1) && now - since >= duration) {
        return {level,kind:sequence[0].kind,result:'passed',count:position,period};
      }
    }
  }

  function reset() {
    sequence = [];
    position = 0;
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
    if (streak && now - streak.last > 120_000) reset();
    const cycle = pattern(event,now);
    const { kind, result, key } = event;
    if (!streak || streak.key !== key || streak.kind !== kind || streak.result !== result) {
      streak = { kind, result, key, first: now, last: now, count: 1 };
      return cycle;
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
