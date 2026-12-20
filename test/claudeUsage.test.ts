import { afterEach, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockAdapter, tempDir } from './helpers.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

afterEach(async () => {
  (await import('../desktop/electron/claudeUsage.js')).setClaudeQuotaConsent(false);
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
  const { fetchClaudeQuota, setClaudeQuotaConsent } = await import('../desktop/electron/claudeUsage.js');
  setClaudeQuotaConsent(true);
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

it('does not touch credentials before opt-in or after revocation, even for forced refresh', async () => {
  const fs = await import('node:fs');
  const exec = await import('../src/core/exec.js');
  const dir = tempDir();
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  const api = vi.fn();
  vi.stubGlobal('fetch', api);
  const read = vi.mocked(fs.readFileSync);
  read.mockClear();
  const command = vi.spyOn(exec, 'runCommand').mockRejectedValue(new Error('No keychain calls'));
  try {
    const { fetchClaudeQuota, setClaudeQuotaConsent } = await import('../desktop/electron/claudeUsage.js');
    expect((await fetchClaudeQuota(true)).note).toContain('关闭');
    setClaudeQuotaConsent(true);
    setClaudeQuotaConsent(false);
    expect((await fetchClaudeQuota()).buckets).toEqual([]);
    // The local project meter must still count Claude without probing subscription credentials.
    vi.stubEnv('AGENT_HUB_HOME', tempDir());
    const { meteredAdapters, usageReport } = await import('../src/core/usageStore.js');
    const claude = new MockAdapter('claude', () => ({ text: 'ok', tokens: 73 }));
    await meteredAdapters(dir, { claude }).claude!.run('fixture', { mode: 'readonly', cwd: dir });
    expect(await usageReport(dir)).toMatchObject({ today: 1, records: [{ agent: 'claude', tokens: 73 }] });
    expect(read.mock.calls.some((args) => String(args[0]).endsWith('.credentials.json'))).toBe(false);
    expect(command).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it('aborts an in-flight query and ignores an old grant even when authorization is restored', async () => {
  const dir = tempDir();
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  const cred = (token: string) =>
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: token } }));
  cred('fixture-1');
  let resolve!: (value: Response) => void;
  const api = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<Response>((ok) => {
        resolve = ok;
      }),
    )
    .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 70 } }));
  vi.stubGlobal('fetch', api);
  const { fetchClaudeQuota, setClaudeQuotaConsent } = await import('../desktop/electron/claudeUsage.js');
  setClaudeQuotaConsent(true);
  const first = fetchClaudeQuota();
  await vi.waitFor(() => expect(api).toHaveBeenCalledOnce());
  setClaudeQuotaConsent(false);
  expect(api.mock.calls[0][1].signal.aborted).toBe(true);
  cred('fixture-2');
  setClaudeQuotaConsent(true);
  resolve(new Response(null, { status: 401 }));
  expect((await first).available).toBe(false);
  expect(api).toHaveBeenCalledOnce();
  expect((await fetchClaudeQuota()).buckets[0].remainingFraction).toBeCloseTo(0.3);
  expect(api.mock.calls[1][1].headers.Authorization).toBe('Bearer fixture-2');
});
