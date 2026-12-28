import { expect, it, vi } from 'vitest';
import { createValidationProgress } from '../src/core/validationProgress/index.js';
import type { NativeCheckEvent as E } from '../src/core/validationPolicy.js';
import { observeChecks } from '../desktop/electron/workSessions/validationMonitor.js';
import { measuredContext } from '../desktop/src/components/efficiency/context.js';
import { repetition } from '../desktop/src/components/efficiency/model.js';
import { continuationAdvice } from '../desktop/electron/workSessions/continuationAdvice.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';

const items: E[] = (['typecheck', 'test', 'build', 'lint'] as const).map((kind, i) => ({
  kind,
  key: String(i + 1).repeat(64),
  result: 'passed',
}));
const make = () => createValidationProgress({ mode: 'smart', repeatExpected: false });
it.each([2, 3, 4])(
  'detects at least three closed cycles of %i distinct exact checks without disclosing keys',
  (size) => {
    const d = make();
    const events = Array.from({ length: size * 5 }, (_, i) => d.record(items[i % size], i * 8_000));
    expect(events.slice(0, 3 * size - 1).every((v) => !v)).toBe(true);
    expect(events[3 * size - 1]).toEqual({
      level: 'repeat',
      result: 'passed',
      kind: 'typecheck',
      period: size,
      count: 3 * size,
    });
    expect(events.at(-1)).toEqual({
      level: 'wrap',
      result: 'passed',
      kind: 'typecheck',
      period: size,
      count: 5 * size,
    });
    expect(events[3 * size]?.count).toBe(3 * size + 1);
    expect(d.record({ ...items[0], key: 'f'.repeat(64) }, size * 5 * 8_000)).toBeUndefined();
  },
);
it('does not infer a repeated sequence from a name, a failure, reordering, or a long pause', () => {
  const a = items[0],
    b = items[1];
  for (const event of [{ ...a, key: 'e'.repeat(64) }, { ...a, result: 'failed' as const }, b]) {
    const d = make();
    const results = [a, b, a, b, event, b].map((e, i) => d.record(e, i * 15_000));
    // The final three independent b's may legitimately start a single-item observation.
    expect(results.some((r) => r?.period || r?.level === 'repeat' || r?.level === 'wrap')).toBe(false);
  }
  const d = make();
  for (let i = 0; i < 7; i++) expect(d.record(items[i % 2], i * 8_000 + (i >= 4 ? 500_000 : 0))).toBeUndefined();
  for (const mode of ['smart', 'native'] as const) {
    const disabled = createValidationProgress({ mode, repeatExpected: mode === 'smart' });
    for (let i = 0; i < 20; i++) expect(disabled.record(items[i % 3], i * 8_000)).toBeUndefined();
  }
});
it('discards in-flight evidence across command gaps, user intervention, revision change and loss of observation', () => {
  const r = {
    phase: 'running',
    live: { stage: 'executing' },
    validation: { mode: 'smart', scope: 'standard', checks: 0 },
  } as WorkRound;
  const observed = observeChecks(r, true, () => {});
  observed.watch(true);
  let now = 0;
  const time = vi.spyOn(Date, 'now').mockImplementation(() => (now += 10_000));
  try {
    const run = () => {
      for (let i = 0; i < 6; i++) {
        observed.tool('command');
        observed.complete(items[i % 2]);
      }
    };
    for (const fn of [
      () => observed.reset(),
      () => observed.tool('read'),
      () => {
        observed.tool('command');
        observed.tool('command');
      },
      () => observed.watch(false),
      () => {
        r.awaitingApproval = true;
        observed.tool('command');
        r.awaitingApproval = false;
      },
      () => {
        r.guidance = [
          { id: '1', at: 1, status: 'sending', text: '' },
          { id: '2', at: 2, status: 'received', text: '' },
        ];
        observed.tool('command');
      },
    ]) {
      observed.watch(true);
      observed.reset();
      run();
      expect(r.validation?.repeat?.period).toBe(2);
      fn();
      expect(r.validation?.repeat).toBeUndefined();
    }
    expect(r.validation?.checks).toBe(36);
  } finally {
    time.mockRestore();
  }
});
it('ignores invalid sequence metadata', () => {
  for (const period of [1, 5, 2.5, NaN, 3])
    expect(
      repetition({
        checks: 6,
        scope: 'standard',
        mode: 'smart',
        repeat: { period, result: 'passed', count: 6, kind: 'test', level: 'repeat' },
      }),
    ).toBeUndefined();
});
const rounds = Array.from(
  { length: 10 },
  (_, i) =>
    ({
      id: String(i),
      phase: 'pending',
      started: i,
      ended: i + 1,
      head: 'abc' + i,
      continuity: i === 0 ? 'new' : 'verified',
      inputTokens: 10000 + 1000 * i,
      outputTokens: 500,
      includedCacheRead: 9000,
      cacheRead: 9000,
    }) as WorkRound,
);
it('uses only the selected session up to the displayed turn, excludes local checks and counts verified resumes', () => {
  const history = [
    ...rounds.slice(0, 9),
    { ...rounds[6], id: 'offline', revalidatedFrom: '6', continuity: undefined },
    rounds[9],
  ];
  expect(measuredContext(rounds[9], history)).toEqual({ verified: 9, net: 10500, growth: 12 });
  expect(measuredContext(rounds[2], history)).toEqual({ verified: 2, net: 3500, growth: 20 });
  expect(measuredContext(history[9], history)).toBeUndefined();
  expect(measuredContext(rounds[9], history.slice(0, -1))).toEqual({ verified: 0, net: 10500 });
});
it('avoids invalid net counts, unknown cache relationships and incomplete trend evidence', () => {
  let current = rounds[9];
  for (const change of [
    { includedCacheRead: undefined },
    { outputTokens: undefined },
    { includedCacheRead: 24000 },
    { inputTokens: undefined },
  ])
    expect(measuredContext({ ...current, ...change })).toBeUndefined();
  for (const change of [
    { validation: { sleepObserved: true } },
    { inputTokens: undefined },
    { continuity: 'history' },
    { ended: undefined },
  ]) {
    const history = [...rounds.slice(0, 8), { ...rounds[8], ...change } as WorkRound, current];
    expect(measuredContext(current, history)?.growth).toBeUndefined();
  }
});
it('only elides identical optional notes in the acknowledged checkout, never an untrusted or replaced binding', () => {
  const owner = {};
  const note =
    'This optional pacing advice has already been delivered to the same native worker on a confirmed branch.';
  const advice = (id?: string, agent = 'a', text = note, checkout = owner, allowed = true) =>
    continuationAdvice(checkout, agent, text, allowed, id);
  const first = advice();
  expect(first.text).toBe(note);
  expect(advice('1').abbreviated).toBe(false);
  first.commit('1');
  expect(advice('1').abbreviated).toBe(true);
  for (const test of [
    advice('2'),
    advice(),
    advice('1', 'b'),
    advice('1', 'a', note + '!'),
    advice('1', 'a', note, {}),
    advice('1', 'a', note, owner, false),
  ])
    expect(test.abbreviated).toBe(false);
  advice('1').commit('2');
  expect(advice('1').text).toBe(note);
});
