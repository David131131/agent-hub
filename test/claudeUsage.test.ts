import { afterEach, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('coalesces concurrent quota reads across projects and respects rate-limit cooldowns', async () => {
  vi.useFakeTimers();
  const dir = tempDir();
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  writeFileSync(
    join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'local-fixture-only' } }),
  );
  const api = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 30 } }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '180' } }))
    .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 40 } }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', api);
  const { fetchClaudeQuota } = await import('../desktop/electron/claudeUsage.js');
  const [first, second] = await Promise.all([fetchClaudeQuota(), fetchClaudeQuota()]);
  expect(first.buckets[0].remainingFraction).toBeCloseTo(0.7);
  expect(second).toEqual(first);
  expect(api).toHaveBeenCalledTimes(1);
  const cached = await fetchClaudeQuota(true);
  expect(cached.note).toContain('上次结果');
  expect(cached.buckets).toEqual(first.buckets);
  vi.advanceTimersByTime(120_000);
  await fetchClaudeQuota(true);
  expect(api).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(61_000);
  const refreshed = await fetchClaudeQuota();
  expect(refreshed.buckets[0].remainingFraction).toBeCloseTo(0.6);
  expect(refreshed.note).toBeUndefined();
  expect((await fetchClaudeQuota(true)).note).toContain('上次结果');
  expect((await fetchClaudeQuota(true)).note).toContain('上次结果');
});
