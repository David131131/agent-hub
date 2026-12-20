import { expect, it } from 'vitest';
import { USAGE_KINDS, usageStages, usageTotals, type UsageRecord } from '../src/core/usage.js';

const task: UsageRecord = { kind: 'task', taskId: 'api', runId: 'run', agent: 'codex', start: 1, result: 'ok' };

it('counts a retry after handoff exactly once and computes shares from reported usage alone', () => {
  const rows: UsageRecord[] = [
    { ...task, tokens: 60 },
    { ...task, result: 'failed' },
    { ...task, tokens: 30, handoff: true, result: 'failed' },
    { ...task, tokens: 10, handoff: true, retry: true },
    { ...task, kind: 'review', result: 'started' },
    { ...task, kind: 'lead', result: 'cancelled', tokens: 0 },
  ];
  const stages = usageStages(rows);
  expect(stages).toEqual([
    { stage: 'task', calls: 2, reported: 1, tokens: 60, share: 0.6 },
    { stage: 'handoff', calls: 1, reported: 1, tokens: 30, share: 0.3 },
    { stage: 'retry', calls: 1, reported: 1, tokens: 10, share: 0.1 },
    { stage: 'lead', calls: 1, reported: 1, tokens: 0, share: 0 },
    { stage: 'review', calls: 1, reported: 0, tokens: undefined, share: undefined },
  ]);
  const totals = usageTotals(rows);
  for (const key of ['calls', 'tokens', 'reported'] as const)
    expect(stages.reduce((total, item) => total + (item[key] ?? 0), 0)).toEqual(totals[key]);
});

it('never invents tokens or a percentage for missing or zero totals', () => {
  expect(usageStages([])).toEqual([]);
  expect(usageStages([{ ...task, tokens: 0 }])[0]).toEqual({
    stage: 'task', calls: 1, reported: 1, tokens: 0, share: undefined,
  });
  const stages = usageStages(USAGE_KINDS.map((kind) => ({ ...task, kind })));
  expect(stages.map((s) => s.stage)).toEqual(USAGE_KINDS);
  expect(stages.every((s) => s.share === undefined && s.tokens === undefined)).toBe(true);
});
