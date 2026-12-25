import { expect, it } from 'vitest';
import { compareRecheck } from '../desktop/src/shared/recheckComparison.js';
import type { Check } from '../src/core/verification.js';

const test = 'npm run test';
const timedTest = 'npm run test -- --testTimeout=60000';
const check = (name: string, state: Check['state'] = 'passed'): Check => ({ name, state });

it('compares states without copying details or changing either input', () => {
  const first = Object.freeze([Object.freeze({ ...check(test, 'failed'), detail: 'first' })]);
  const latest = Object.freeze([Object.freeze({ ...check(test), detail: 'latest', durationMs: 10 })]);
  expect(compareRecheck(first, latest)).toStrictEqual({
    samePlan: true,
    allPassed: true,
    rows: [{ name: test, oldState: 'failed', newState: 'passed', changedArgs: false }],
  });
});

it('requires a nonempty plan and a nonempty recheck', () => {
  expect(compareRecheck([], [])).toStrictEqual({ samePlan: false, allPassed: false, rows: [] });
  expect(compareRecheck([check(test)], [])).toStrictEqual({
    samePlan: false,
    allPassed: false,
    rows: [{ name: test, oldState: 'passed', changedArgs: false }],
  });
  expect(compareRecheck([], [check(test)])).toStrictEqual({
    samePlan: false,
    allPassed: true,
    rows: [{ name: test, newState: 'passed', changedArgs: false }],
  });
});

it.each(['failed', 'skipped', 'existing'] as const)('does not count %s as passed', (state) => {
  const first = [check('build'), check(test)];
  const result = compareRecheck(first, [check('build'), check(test, state)]);
  expect(result).toMatchObject({ samePlan: true, allPassed: false });
  expect(result.rows[1].newState).toBe(state);
});

it('matches reordered names in the original order but rejects the plan', () => {
  const first = [check('build', 'existing'), check(test, 'skipped')];
  expect(compareRecheck(first, [check(test), check('build')])).toStrictEqual({
    samePlan: false,
    allPassed: true,
    rows: [
      { name: 'build', oldState: 'existing', newState: 'passed', changedArgs: false },
      { name: test, oldState: 'skipped', newState: 'passed', changedArgs: false },
    ],
  });
});

it('keeps duplicate occurrences separate and rejects even identical duplicate plans', () => {
  expect(compareRecheck([check(test), check(test)], [check(test, 'failed'), check(test)])).toStrictEqual({
    samePlan: false,
    allPassed: false,
    rows: [
      { name: test, oldState: 'passed', newState: 'failed', changedArgs: false },
      { name: test, oldState: 'passed', newState: 'passed', changedArgs: false },
    ],
  });
});

it.each([
  [test, timedTest],
  [timedTest, test],
])('shows both commands when %s changes to %s', (before, after) => {
  expect(compareRecheck([check(before, 'failed')], [check(after)])).toStrictEqual({
    samePlan: false,
    allPassed: true,
    rows: [{ name: `${before} → ${after}`, oldState: 'failed', newState: 'passed', changedArgs: true }],
  });
});

it('reserves exact matches before considering argument changes', () => {
  expect(compareRecheck([check(test), check(timedTest)], [check(timedTest)]).rows).toStrictEqual([
    { name: test, oldState: 'passed', changedArgs: false },
    { name: timedTest, oldState: 'passed', newState: 'passed', changedArgs: false },
  ]);
});

it('keeps other argument changes as missing and added rows, preserving addition order', () => {
  const other = 'npm run test -- --testTimeout=30000';
  const latest = [check(other), check('build'), check('lint', 'skipped')];
  expect(compareRecheck([check(test), check('build')], latest)).toStrictEqual({
    samePlan: false,
    allPassed: false,
    rows: [
      { name: test, oldState: 'passed', changedArgs: false },
      { name: 'build', oldState: 'passed', newState: 'passed', changedArgs: false },
      { name: other, newState: 'passed', changedArgs: false },
      { name: 'lint', newState: 'skipped', changedArgs: false },
    ],
  });
});

it('never treats a missing or duplicated successful subset as the complete original plan', () => {
  const first = ['A', 'B'].map(name => ({name, state:'failed' as const}));
  for (const latest of [['B'], ['A','A'], ['B','A']]) {
    expect(compareRecheck(first, latest.map(name => ({name,state:'passed'}))))
      .toMatchObject({samePlan:false, allPassed:true});
  }
});
