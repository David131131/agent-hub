import { expect, it } from 'vitest';
import { goalTotals, usageTiming } from '../desktop/electron/strategy.js';
import type { UsageRecord } from '../src/core/usage.js';

function call(fields: Partial<UsageRecord>): UsageRecord {
  return { kind: 'task', agent: 'codex', result: 'ok', start: 100, duration: 2, tokens: 7, ...fields };
}

it('links by demand, grant or verified run exactly once and retains independent simultaneous requests', () => {
  const linked = call({ grantId: 'g', demandId: 'd', runId: 'r' });
  const rows = [
    linked, linked, { ...linked },
    call({ grantId: 'g' }),
    call({ demandId: 'd', kind: 'lead', start: 10 }),
    call({ runId: 'r', kind: 'repair', start: 260 }),
    call({ grantId: 'foreign', demandId: 'd', runId: 'r' }),
    call({ grantId: 'g', demandId: 'foreign', runId: 'r' }),
    call({ demandId: 'foreign', runId: 'r' }),
    call({ runId: 'foreign' }),
    call({}),
  ];
  const summary = goalTotals(rows, 'g', 'd', false, 4, { runIds: ['r', 'r'] });
  expect(summary).toMatchObject({ calls: 5, reported: 5, tokens: 35, planningCalls: 1, incomplete: false });
  expect(summary.rows.map(r => r.phase ?? r.stage)).toEqual([
    'planning', 'development', 'development', 'development', 'repair',
  ]);
});

it('does not treat empty IDs as bindings or override a known owner with a run-only match', () => {
  const rows = [
    call({ grantId: '', demandId: '', runId: '' }),
    call({ grantId: '', runId: 'r' }),
    call({ grantId: 'other', runId: 'r', demandId: 'd' }),
    call({ demandId: 'other', runId: 'r' }),
    call({ demandId: 'd', runId: 'r' }),
  ];
  expect(goalTotals(rows, '', '', false, 0, { runIds: [''] }).calls).toBe(0);
  expect(goalTotals(rows, '', undefined, false, 0, { runIds: ['r'] })).toMatchObject({ calls: 1, incomplete: true });
  expect(goalTotals(rows, '', 'd', false, 0, { runIds: ['r'] })).toMatchObject({ calls: 2, planningCalls: 0 });
});

it('retains failed planning and recovery, distinguishes media, authorized repair and model verification', () => {
  const rows = [
    call({ demandId: 'd', kind: 'lead', result: 'failed', tokens: 5, start: 1 }),
    call({ demandId: 'd', kind: 'meeting', tokens: 3, start: 3 }),
    call({ demandId: 'd', kind: 'lead', retry: true, tokens: 4, start: 4 }),
    call({ demandId: 'd', kind: 'media', tokens: 11, start: 5 }),
    call({ runId: 'r', start: 700 }),
    call({ runId: 'r', kind: 'repair', result: 'failed', start: 800 }),
    call({ runId: 'r', phase: 'repair', retry: true, handoff: true, start: 820 }),
    call({ runId: 'r', kind: 'review', start: 855 }),
    call({ runId: 'r', phase: 'verification', start: 870 }),
  ];
  const summary = goalTotals(rows.reverse(), '', 'd', false, 5, { runIds: ['r'], verifiedAt: 150 });
  expect(summary).toMatchObject({
    calls: 9, reported: 9, failedCalls: 2, planningCalls: 3, planningTokens: 12,
    tokens: 58, handoffMs: 550, incomplete: false,
  });
  expect(summary.rows.map(r => r.phase ?? r.stage)).toEqual([
    'planning', 'planning', 'planning', 'media', 'development', 'repair', 'repair', 'verification', 'verification',
  ]);
});

it('only derives uncached input for a known convention, and never adds reasoning or reads to reported totals', () => {
  const rows = [
    call({ grantId: 'g', tokens: 25, tokenUsage: {
      scope: 'turn', input: 20, output: 5, cacheRead: 10, cacheInInput: true, reasoning: 4, reasoningInOutput: true,
    } }),
    call({ grantId: 'g', tokens: 23, tokenUsage: {
      scope: 'delta', input: 4, output: 3, cacheRead: 16, cacheInInput: false, reasoning: 0,
    } }),
    call({ grantId: 'g', tokens: 18, tokenUsage: {
      scope: 'request', input: 12, output: 6, cacheRead: 42, reasoning: 3,
    } }),
    call({ grantId: 'g', tokens: 0, tokenUsage: { scope: 'turn', input: 0, cacheRead: 0, cacheInInput: true } }),
    call({ grantId: 'g', tokens: 8, tokenUsage: { scope: 'turn', input: 5, cacheRead: 6, cacheInInput: true } }),
    call({ grantId: 'g', tokens: 2, tokenUsage: { scope: 'turn', input: 2, cacheInInput: true } }),
    call({ grantId: 'g', tokens: 999, tokenUsage: {
      scope: 'unknown', input: 850, cacheRead: 20, cacheInInput: true, output: 149, reasoning: 147,
    } }),
  ];
  const summary = goalTotals(rows, 'g', 'd');
  expect(summary).toMatchObject({
    calls: 7, reported: 6, tokens: 76, input: 43, output: 14, cacheRead: 74,
    uncachedInput: 14, reasoning: 7, incomplete: true,
  });
  expect(summary.rows.map(r => r.uncachedInput)).toEqual([10, 4, undefined, 0, undefined, undefined, undefined]);
  expect(summary.rows[6].tokens).toBeUndefined();
  expect(rows[6].tokens).toBe(999);
});

it('preserves individually reported counters when the total or conventions are unavailable', () => {
  const summary = goalTotals([
    call({ demandId: 'd', tokens: undefined, tokenUsage: { scope: 'request', input: 12, cacheRead: 3 } }),
    call({ demandId: 'd', tokens: undefined, result: 'cancelled' }),
  ], '', 'd');
  expect(summary).toMatchObject({ input: 12, cacheRead: 3, incomplete: true, reported: 0, failedCalls: 0 });
  expect(summary.uncachedInput).toBeUndefined();
  expect(summary.reasoning).toBeUndefined();
  expect(summary.output).toBeUndefined();
});

it('uses the first actual task after verification, without counting steering, repair, review or time before approval', () => {
  const rows = [
    call({ grantId: 'g', continuation: 'steer', start: 2 }),
    call({ grantId: 'g', phase: 'repair', start: 3 }),
    call({ grantId: 'g', kind: 'review', start: 4 }),
  ];
  const context = { verifiedAt: 30 };
  expect(goalTotals(rows, 'g', 'd', false, 0, context).handoffMs).toBeUndefined();
  const first = call({ grantId: 'g', start: 40, result: 'failed', tokens: undefined });
  rows.push(call({ grantId: 'g', start: 41 }), first);
  expect(goalTotals(rows, 'g', 'd', false, 0, context).handoffMs).toBe(10);
  expect(goalTotals(rows, 'g', 'd', false, 0, { verifiedAt: 40 }).handoffMs).toBe(0);
  expect(goalTotals(rows, 'g', 'd', false, 0, { verifiedAt: 41 }).handoffMs).toBeUndefined();
  expect(goalTotals(rows, 'g', 'd', true, 0, context).handoffMs).toBeUndefined();
  expect(goalTotals(rows, 'g', 'd', false, 6, context).handoffMs).toBeUndefined();
  first.result = 'started';
  expect(goalTotals(rows, 'g', 'd', false, 0, context).handoffMs).toBeUndefined();
});

it('counts only completed host checks without synthesizing a model reservation', () => {
  const summary = goalTotals([], '', 'd', false, 0, { checks: [
    { name: 'file', state: 'passed' }, { name: 'build', state: 'failed' },
    { name: 'baseline', state: 'existing' }, { name: 'test', state: 'skipped' },
  ] });
  expect(summary).toMatchObject({ calls: 0, rows: [], localChecks: 3, reported: 0 });
  expect(goalTotals([], '', 'd').localChecks).toBeUndefined();
});

it('subtracts only the union of overlapping calls and drops overhead when timing is not trustworthy', () => {
  const rows = [
    call({ start: 35, duration: 30 }), call({ start: 52, duration: 2 }), call({ start: 10, duration: 35 }),
    call({ start: 80, duration: 9 }),
  ];
  expect(usageTiming(rows, 1, 101)).toEqual({ elapsedMs: 100, overheadMs: 36 });
  for (const invalid of [
    call({ result: 'started' }), call({ duration: undefined }), call({ start: NaN }),
    call({ duration: -1 }), call({ duration: NaN }), call({ start: 0 }),
  ]) expect(usageTiming([...rows, invalid], 1, 101)).toEqual({ elapsedMs: 100 });
});

it('does not use an earlier execution or a review to fill a missing worker reservation', () => {
  const context = { runIds: ['current'], verifiedAt: 30 };
  const rows = [
    call({ grantId: 'g', runId: 'current' }),
    call({ demandId: 'd', runId: 'prior' }),
    call({ kind: 'review', runId: 'current' }),
  ];
  expect(goalTotals(rows, 'g', 'd', false, 2, context)).toMatchObject({ calls: 3, incomplete: true });
  rows.push(call({ runId: 'current' }));
  expect(goalTotals(rows, 'g', 'd', false, 2, context)).toMatchObject({ calls: 4, incomplete: false });
});
