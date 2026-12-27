import { expect, it } from 'vitest';
import type { NativeCheckEvent, ValidationMode } from '../src/core/validationPolicy.js';
import { createValidationProgress } from '../src/core/validationProgress/index.js';

const key = 'ab84'.repeat(12);
const test: NativeCheckEvent = { kind: 'test', key, result: 'passed' };

function detector(mode: ValidationMode = 'smart', repeatExpected = false) {
  return createValidationProgress({ mode, repeatExpected });
}

it.each([
  ['economy', [0, 2, 5, 15, 30], [undefined, undefined, 'observe', 'repeat', 'wrap']],
  ['smart', [0, 5, 10, 30, 45, 60], [undefined, undefined, 'observe', 'repeat', 'repeat', 'wrap']],
  ['deep', [0, 10, 20, 30, 45, 60, 90, 120],
    [undefined, undefined, undefined, 'observe', 'observe', 'repeat', 'repeat', 'wrap']],
] as const)('requires elapsed time as well as matching checks in %s', (mode, seconds, levels) => {
  const tracker = detector(mode);
  expect(seconds.map(t => tracker.record(test, t * 1000)?.level)).toEqual(levels);
});

it('does not escalate from silence, output volume or an isolated long check', () => {
  const tracker = detector();
  expect(tracker.record(test, 0)).toBeUndefined();
  expect(tracker.record(test, 90_000)).toBeUndefined();
  expect(tracker.record(test, 220_000)).toBeUndefined();
  expect(tracker.record(test, 230_000)).toBeUndefined();
  expect(tracker.record(test, 240_000)).toEqual({ level: 'observe', count: 3, kind: 'test', result: 'passed' });
  tracker.reset();
  for (let i = 0; i < 10_000; i++) expect(tracker.record(test, 501 * i)).toBeUndefined();
});

it('reserves wrap-up for a stable pass and does not carry failures into the new streak', () => {
  const tracker = detector('economy');
  const failed = { ...test, result: 'failed' } as const;
  for (let i = 0; i < 12; i++) expect(tracker.record(failed, i * 10_000)?.level).not.toBe('wrap');
  expect(tracker.record(failed, 120_000)).toEqual({ kind: 'test', count: 13, result: 'failed', level: 'repeat' });
  expect(tracker.record(test, 130_000)).toBeUndefined();
  expect(tracker.record(test, 140_000)).toBeUndefined();
  expect(tracker.record(test, 150_000)?.count).toBe(3);
});

it.each(['test', 'typecheck', 'build', 'lint'] as const)('accepts only uninterrupted matching %s receipts', kind => {
  const tracker = detector();
  const event = { ...test, kind };
  const changed = { ...event, key: 'c'.repeat(64) };
  const other = { ...event, kind: kind === 'lint' ? 'test' : 'lint' } as const;
  const results = [event, event, changed, event, event, other, event, event, event]
    .map((value, i) => tracker.record(value, 6000 * i));
  expect(results.slice(0, 8).every(r => !r)).toBe(true);
  expect(results[8]).toEqual({ level: 'observe', count: 3, kind, result: 'passed' });
});

it('resets at explicit version, dispatch, guidance, waiting, approval, pause and overlap boundaries', () => {
  const tracker = detector();
  for (let i = 0; i < 7; i++) {
    expect(tracker.record(test, 60_000 * i)).toBeUndefined();
    expect(tracker.record(test, 60_000 * i + 10_000)).toBeUndefined();
    expect(tracker.record(test, 60_000 * i + 20_000)?.count).toBe(3);
    tracker.reset();
    tracker.reset();
  }
});

it('rejects malformed identifiers, categories, unknown results and missing evidence, clearing prior state', () => {
  for (const bad of [
    undefined, null, {}, 'npm test', { ...test, kind: 'command' }, { ...test, result: 'skipped' },
    { ...test, result: 'pending' }, { ...test, result: true },
    ...[undefined, 3, '', 'a'.repeat(31), '0'.repeat(65), 'a'.repeat(31) + 'z', key.toUpperCase(), key + '\n',
      'local-private-project/test --token=do-not-copy'].map(value => ({ ...test, key: value })),
  ]) {
    const tracker = detector();
    [0, 10_000].forEach(t => tracker.record(test, t));
    expect(tracker.record(bad as NativeCheckEvent, 20_000)).toBeUndefined();
    expect(tracker.record(test, 30_000)).toBeUndefined();
  }
});

it('discards coincident, reversed, missing and non-finite observation times', () => {
  for (const t of [10_000, 10_010, 100, -1, NaN, Infinity, 1e19, 20_000.2]) {
    const tracker = detector();
    tracker.record(test, 0);
    tracker.record(test, 10_000);
    expect(tracker.record(test, t)).toBeUndefined();
    expect(tracker.record(test, 30_000)).toBeUndefined();
  }
});

it('remains silent in native mode, repeated investigations or unknown modes', () => {
  for (const tracker of [detector('native'), detector('economy', true), detector('smart', true),
    detector('deep', true), detector('invalid' as ValidationMode)]) {
    for (let i = 0; i < 100; i++) expect(tracker.record(test, i * 60_000)).toBeUndefined();
  }
});

it('keeps simultaneous rounds separate and never returns or holds a mutable event as a hint', () => {
  const first = detector();
  const second = detector();
  const event = { ...test, raw: 'private output' };
  const safe = { ...test, key: '9'.repeat(32) };
  const third = detector();
  first.record(event, 0);
  event.key = 'f'.repeat(40);
  event.kind = 'lint';
  first.record(test, 10_000);
  second.record(test, 10_000);
  const hint = first.record(test, 20_000)!;
  expect(hint).toEqual({ count: 3, kind: 'test', result: 'passed', level: 'observe' });
  expect(JSON.stringify(hint)).not.toContain(key);
  expect(second.record(test, 20_000)).toBeUndefined();
  hint.count = 99;
  expect(first.record(test, 30_000)?.count).toBe(4);
  for (const t of [0, 5_000]) third.record(safe, t);
  expect(third.record(safe, 10_000)?.level).toBe('observe');
});
