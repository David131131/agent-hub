import { describe, expect, it } from 'vitest';
import type { GoalUsage } from '../desktop/src/shared/coordination.js';
import { usageSummary } from '../desktop/src/components/leadRouting/usage.js';

function receipt(fields: Partial<GoalUsage> = {}): GoalUsage {
  return {
    calls: 1, reported: 0, tokens: 0, planningCalls: 1, planningTokens: 0,
    durationMs: 0, failedCalls: 1, incomplete: false,
    rows: [{ agent: 'gemini', kind: 'lead', status: 'failed' }],
    ...fields,
  };
}

describe('Lead decision and request usage', () => {
  it('does not turn missing usage or missing timing into a zero', () => {
    expect(usageSummary(receipt())).toMatchObject({
      local: false, tokens: undefined, planning: undefined, duration: undefined,
      failedTokens: undefined, missing: 1, incomplete: true,
    });
  });
  it('distinguishes a local plan from a legacy record with no planning information', () => {
    const worker = receipt({
      reported: 1, tokens: 700, planningCalls: 0, failedCalls: 0,
      rows: [{ agent: 'codex', kind: 'task', status: 'ok', tokens: 700 }],
    });
    expect(usageSummary(worker).planning).toBeUndefined();
    expect(usageSummary({ ...worker, localPlan: true })).toMatchObject({
      local: true, planning: 0, tokens: 700, missing: 0,
    });
  });
  it('keeps prior paid attempts visible when the latest recommendation was local', () => {
    const u = receipt({
      localPlan: true, calls: 3, reported: 2, tokens: 21700, cacheRead: 12000,
      planningTokens: 4220, durationMs: 39000, elapsedMs: 33000, overheadMs: 2000,
      rows: [
        { agent: 'gemini', kind: 'lead', status: 'failed', tokens: 4220, cacheRead: 3000 },
        { agent: 'codex', kind: 'task', status: 'ok', tokens: 17480, cacheRead: 9000 },
        { agent: 'codex', kind: 'task', status: 'started' },
      ],
    });
    expect(usageSummary(u)).toMatchObject({
      local: false, tokens: 21700, planning: 4220, duration: 39000,
      failedTokens: 4220, missing: 1, incomplete: true,
    });
  });
  it('keeps explicit zeroes and host flags even when all matched calls reported', () => {
    expect(usageSummary(receipt({
      reported: 1, incomplete: true,
      rows: [{ agent: 'gemini', kind: 'lead', status: 'failed', tokens: 0, durationMs: 0 }],
    }))).toMatchObject({
      tokens: 0, duration: 0, planning: 0, failedTokens: 0, missing: 0, incomplete: true,
    });
  });
  it('does not estimate time or planning tokens from the remaining execution records', () => {
    const s = usageSummary(receipt({
      calls: 2, tokens: 600, reported: 1, overheadMs: 21, elapsedMs: 1200,
      rows: [
        { agent: 'gemini', kind: 'lead', status: 'failed' },
        { agent: 'gemini', kind: 'task', status: 'ok', tokens: 600 },
      ],
    }));
    expect(s).toMatchObject({ tokens: 600, duration: undefined, planning: undefined, failedTokens: undefined });
  });
});
