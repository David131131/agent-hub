import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { goalUsage, goalUsageForRun } from '../desktop/electron/strategy.js';
import type { CoordinationRecord } from '../desktop/src/shared/coordination.js';
import { demand } from '../src/core/leadSkills/index.js';
import type { AgentRunResult } from '../src/core/types.js';
import type { UsageTag } from '../src/core/usage.js';
import { meterTurn, usageFolder, usageReport, withTurnLimit } from '../src/core/usageStore.js';
import { tempDir } from './helpers.js';

const base = new Date('2026-08-17T10:00:00Z').getTime();
const submitted = new Date(base).toISOString();
let root: string, dir: string, demandId: string, runId: string;
beforeEach(() => {
  root = tempDir('usage914-');
  dir = join(root, 'project');
  mkdirSync(dir);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(base);
  demandId = randomUUID();
  runId = randomUUID();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function receipt(extra: Partial<AgentRunResult> = {}): AgentRunResult {
  return { ok: true, exitCode: 0, durationMs: 10, text: '', stdout: '', stderr: '', tokens: 15, ...extra };
}
function write(tag: UsageTag, result?: Partial<AgentRunResult>) {
  return meterTurn(dir, 'codex', tag, undefined, async () => receipt(result));
}

it('recovers earlier failed planning across the dashboard window and counts a retry once per actual call', async () => {
  vi.setSystemTime(base + 50);
  await demand.run({ id: demandId, skills: [] }, () => write({ kind: 'lead' }, { ok: false, tokens: 7 }));
  const later = base + 50 * 86400000;
  vi.setSystemTime(later);
  await demand.run({ id: randomUUID(), skills: [] }, () => write({ kind: 'lead', demandId }, { tokens: 11 }));
  vi.setSystemTime(later + 90);
  await demand.run({ id: demandId, skills: [] }, () =>
    write({ kind: 'task', runId: 'previous' }, { ok: false, tokens: 18 }));
  vi.setSystemTime(later + 130);
  await write({ kind: 'task', runId, demandId, retry: true }, { tokens: 12 });
  vi.setSystemTime(later + 145);
  await write({ kind: 'repair', runId }, { tokens: 8 });
  await write({ kind: 'task', runId, demandId: randomUUID() }, { tokens: 1000 });
  await write({ kind: 'task', runId, grantId: randomUUID(), demandId }, { tokens: 1000 });
  await write({ kind: 'repair', runId }, { dispatched: false, ok: false });
  vi.setSystemTime(later + 200);

  expect((await usageReport(dir, 'month')).records).toHaveLength(6);
  const data = await goalUsageForRun(dir, demandId, runId, submitted, Date.now(), false, later + 40, [
    { name: 'test', state: 'passed' }, { name: 'compile', state: 'skipped' },
  ]);
  expect(data).toMatchObject({
    calls: 5, reported: 5, tokens: 56, failedCalls: 2, planningCalls: 2, planningTokens: 18,
    durationMs: 50, elapsedMs: Date.now() - base, overheadMs: Date.now() - base - 50,
    handoffMs: 50, incomplete: false, localChecks: 1,
  });
  expect(data?.rows.map(r => r.phase ?? r.stage)).toEqual(['planning', 'planning', 'development', 'development', 'repair']);
  expect((await usageReport(dir, 'month', [], base)).projects[0]).toMatchObject({ calls: 6 });
});

it('retains simultaneous run-only reservations and replaces live states on completion', async () => {
  let finish!: (value: AgentRunResult) => void;
  const barrier = new Promise<AgentRunResult>(resolve => { finish = resolve; });
  vi.setSystemTime(base + 500);
  const dispatch = () => meterTurn(dir, 'codex', { kind: 'task', runId }, undefined, () => barrier);
  const read = () => goalUsageForRun(dir, demandId, runId, submitted, Date.now(), true, base + 150);
  const pending = [dispatch(), dispatch()];
  try {
    const live = await read();
    expect(live).toMatchObject({ calls: 2, reported: 0, handoffMs: 350, localPlan: true, incomplete: false });
    expect(live?.rows.every(r => r.inFlight && r.status === 'started')).toBe(true);
    expect(live?.overheadMs).toBeUndefined();
  } finally {
    vi.setSystemTime(base + 600);
    finish(receipt({ durationMs: 90 }));
    await Promise.all(pending);
  }
  const done = await read();
  expect(done).toMatchObject({
    calls: 2, reported: 2, tokens: 30, elapsedMs: 600, durationMs: 180, overheadMs: 510, incomplete: false,
  });
  expect(done?.rows.every(r => !r.inFlight && r.status === 'ok')).toBe(true);
});

it('keeps known local planning separate from empty, missing or unreadable history', async () => {
  const read = (local: boolean) => goalUsageForRun(dir, demandId, runId, undefined, base, local);
  expect(await read(false)).toBeUndefined();
  expect(await read(true)).toMatchObject({ calls: 0, localPlan: true, planningCalls: 0, reported: 0 });
  await write({ kind: 'task', runId });
  expect(await read(false)).toMatchObject({ calls: 1, incomplete: true });
  const missing = join(root, 'missing-project');
  expect(await goalUsageForRun(missing, demandId, runId, submitted, base, true)).toBeUndefined();
  const folder = usageFolder(dir);
  rmSync(folder, { recursive: true });
  writeFileSync(folder, 'not a directory');
  expect(await read(false)).toBeUndefined();
});

it('follows confirmed task, prior checkpoint, repair and combination IDs without importing unrelated work', async () => {
  const grantId = randomUUID();
  const previous = randomUUID();
  const combined = randomUUID();
  const reserve = vi.fn(() => vi.fn());
  const check = { name: 'test', state: 'passed' };
  const record = {
    grant: { id: grantId }, calls: 2, ended: base + 500,
    tasks: [{ round: { id: runId, checks: [check] } }, { round: { id: runId, checks: [check] } }],
    combination: { id: combined, checks: [check, { name: 'lint', state: 'skipped' }] },
    progress: { events: [{ kind: 'repair', roundId: previous }, { kind: 'stage', roundId: previous }] },
  } as unknown as CoordinationRecord;
  vi.setSystemTime(base + 30);
  await write({ kind: 'task', runId: previous });
  vi.setSystemTime(base + 90);
  await withTurnLimit(dir, 'codex', runId, { grantId, validate: async () => {}, reserve }, async () => {
    await write({ kind: 'task', runId, phase: 'repair', demandId });
    await write({ kind: 'task', runId, phase: 'repair' }, { ok: false, dispatched: false });
  });
  vi.setSystemTime(base + 190);
  await write({ kind: 'review', runId: combined });
  await write({ kind: 'task', runId: previous, demandId: randomUUID() });
  await write({ kind: 'repair', runId: combined, grantId: randomUUID() });
  vi.setSystemTime(record.ended!);

  const data = await goalUsage(dir, record, demandId, true, submitted, base + 10);
  expect(data).toMatchObject({
    calls: 3, reported: 3, tokens: 45, incomplete: false, elapsedMs: 500, overheadMs: 470, handoffMs: 20,
    localChecks: 2, localPlan: true,
  });
  expect(data?.rows.map(r => r.phase)).toEqual(['development', 'repair', 'verification']);
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(reserve.mock.results[0].value).not.toHaveBeenCalled();
  expect(reserve.mock.results[1].value).toHaveBeenCalledOnce();
  const receipts = (await usageReport(dir)).records.filter(r => r.runId === runId);
  expect(receipts).toMatchObject([{ kind: 'task', grantId, demandId, phase: 'repair' }]);
});

it('retains the unknown scope when another counter is invalid and never treats the thread total as fresh', async () => {
  await write({ kind: 'task', runId }, {
    tokens: 845, tokenUsage: { scope: 'unknown', input: 800, reasoning: -1 },
  });
  const read = () => goalUsageForRun(dir, demandId, runId, submitted, base + 500, true);
  const data = await read();
  expect(data).toMatchObject({ reported: 0, incomplete: true, calls: 1 });
  expect(data?.rows[0].tokens).toBeUndefined();
  expect(data?.input).toBeUndefined();
  expect((await usageReport(dir)).records[0]).toMatchObject({ tokens: 845, tokenUsage: { scope: 'unknown' } });
});

it('does not let a serialized in-flight flag make a crashed request look active', async () => {
  const day = new Date(base);
  const key = [day.getFullYear(), String(day.getMonth()+1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
  const store = join(usageFolder(dir), key);
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, '1.json'), JSON.stringify({
    runId, demandId, agent: 'claude', kind: 'task', start: base + 1, result: 'started', inFlight: true,
  }));
  writeFileSync(join(store, '2.json'), JSON.stringify({
    runId, agent: 'claude', kind: 'task', start: base + 20, result: 'ok', duration: 10, tokens: 200,
    tokenUsage: { scope: 'unknown', cacheRead: 'corrupt' },
  }));
  const data = await goalUsageForRun(dir, demandId, runId, submitted, base + 200, true, base);
  expect(data).toMatchObject({ reported: 0, calls: 2, incomplete: true });
  expect(data?.handoffMs).toBeUndefined();
  expect(data?.overheadMs).toBeUndefined();
  expect(data?.rows[0].inFlight).toBeUndefined();
});

it('charges a cancellation only after dispatch and preserves the returned partial receipt', async () => {
  const abort = new AbortController();
  await meterTurn(dir, 'codex', { kind: 'task', runId }, abort.signal, async () => {
    abort.abort();
    return receipt({ ok: false, tokens: 9, tokenUsage: { scope: 'request', input: 7, reasoning: 1 } });
  });
  const never = vi.fn(async () => receipt());
  await expect(meterTurn(dir, 'codex', { kind: 'task', runId }, abort.signal, never)).rejects.toThrow();
  expect(never).not.toHaveBeenCalled();
  const data = await goalUsageForRun(dir, demandId, runId, submitted, base + 20, true);
  expect(data).toMatchObject({
    calls: 1, reported: 1, failedCalls: 0, tokens: 9, rows: [{ status: 'cancelled', input: 7, reasoning: 1 }],
  });
});

it('drops only invalid fields from a scoped receipt and does not manufacture uncached input', async () => {
  await write({ kind: 'task', runId }, {
    tokens: 12, tokenUsage: { scope: 'request', input: 5, cacheRead: -1, cacheInInput: true, reasoning: 0 },
  });
  const data = await goalUsageForRun(dir, demandId, runId, submitted, base + 20, true);
  expect(data).toMatchObject({ reported: 1, incomplete: false, tokens: 12, input: 5, reasoning: 0 });
  expect(data?.uncachedInput).toBeUndefined();
  expect(data?.cacheRead).toBeUndefined();
});

it('attributes steering to the active guarded repair without copying its tokens or leaking its phase to other rounds', async () => {
  const grantId = randomUUID();
  const limit = { grantId, validate: async () => {}, reserve: () => () => {} };
  const steer = (id: string) => write({ kind: 'task', runId: id, continuation: 'steer' }, { tokens: 0 });
  const other = randomUUID();
  await withTurnLimit(dir, 'codex', runId, limit, () =>
    meterTurn(dir, 'codex', { kind: 'task', runId, phase: 'repair' }, undefined, async () => {
      vi.setSystemTime(base + 30);
      await steer(runId);
      vi.setSystemTime(base + 40);
      await withTurnLimit(dir, 'codex', other, limit, () => steer(other));
      return receipt({ tokens: 15, durationMs: 50 });
    }));
  const data = await goalUsage(dir, {
    grant: { id: grantId }, calls: 3, ended: base + 200,
  } as CoordinationRecord, demandId, true, submitted, base);
  expect(data?.rows.map(r => [r.phase, r.tokens])).toEqual([
    ['repair', 15], ['repair', 0], ['development', 0],
  ]);
  expect(data).toMatchObject({ calls: 3, reported: 3, tokens: 15, overheadMs: 150 });
  expect(data?.handoffMs).toBeUndefined();
});
