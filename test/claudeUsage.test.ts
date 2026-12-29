import { afterEach, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockAdapter, tempDir } from './helpers.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([true,false,undefined,'true'])('ignores legacy subscription grants (%s) and preserves placement', async consent => {
  const dir = tempDir();
  const file = join(dir, 'desktop-settings.json');
  writeFileSync(file, JSON.stringify({claudeQuotaConsent:consent,language:'zh-CN',
    bounds:{x:0,y:42,width:1440,height:900}}));
  const {DesktopStore} = await import('../desktop/electron/desktopStore.js');
  const store = new DesktopStore(dir);
  expect(store.claude).toBe(false);
  expect(store.language).toBe('zh-CN');
  expect(store.placement?.bounds.y).toBe(42);
  store.setChannel('beta');
  expect(JSON.parse((await import('node:fs')).readFileSync(file,'utf8'))).not.toHaveProperty('claudeQuotaConsent');
  store.close();
  expect(new DesktopStore(dir).claude).toBe(false);
});

it('keeps the browser demo consistent with desktop when subscription data is unsupported', async () => {
  const {createMockClient} = await import('../desktop/src/services/mockClient.js');
  const client = createMockClient();
  const all = await client.getQuotas();
  expect(all.find(q => q.id === 'claude')).toMatchObject({ supported: false, available: false, buckets: [] });
  const routing = await client.getRouting('/demo');
  expect(routing.remaining).not.toHaveProperty('claude');
  expect(routing.remaining).toMatchObject({ codex: 43 });
});

it('never reads a login file, calls the keychain or fetches subscription windows, even on forced refresh', async () => {
  const fs = await import('node:fs');
  const exec = await import('../src/core/exec.js');
  const dir = tempDir();
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  writeFileSync(join(dir,'.credentials.json'),JSON.stringify({claudeAiOauth:{accessToken:'local-fixture-only'}}));
  const api = vi.fn();
  vi.stubGlobal('fetch', api);
  const read = vi.mocked(fs.readFileSync);
  read.mockClear();
  const command = vi.spyOn(exec, 'runCommand').mockRejectedValue(new Error('No keychain calls'));
  const {fetchAllQuotas,resetProviderQuota} = await import('../desktop/electron/quota.js');
  const results = await Promise.all([true,false,true].map(force=>fetchAllQuotas(dir,force,['claude'])));
  for (const quotas of results) expect(quotas).toMatchObject([{id:'claude',supported:false,available:false,buckets:[]}]);
  resetProviderQuota('claude');
  expect((await fetchAllQuotas(dir,true,['claude']))[0]?.buckets).toEqual([]);
  const { meteredAdapters, usageReport } = await import('../src/core/usageStore.js');
  const claude = new MockAdapter('claude', () => ({ text: 'ok', tokens: 73 }));
  await meteredAdapters(dir, { claude }).claude!.run('fixture', { mode: 'readonly', cwd: dir });
  expect(await usageReport(dir)).toMatchObject({ today: 1, records: [{ agent: 'claude', tokens: 73 }] });
  expect(read.mock.calls.some((args) => String(args[0]).endsWith('.credentials.json'))).toBe(false);
  expect(command).not.toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
});
