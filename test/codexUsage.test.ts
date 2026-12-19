import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fetchCodexQuota, parseCodexQuota } from '../desktop/electron/codexUsage.js';
import { fakeBin, tempDir } from './helpers.js';

const dir = tempDir();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Codex sidebar quota', () => {
  it('uses the Codex pool, converts used to remaining and orders windows by duration', () => {
    const quota = parseCodexQuota({
      rateLimits: { primary: { usedPercent: 99 } },
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 46, windowDurationMins: 10080 },
          secondary: { usedPercent: 63, windowDurationMins: 300, resetsAt: 1700000000 },
        },
      },
    });
    expect(quota.buckets).toMatchObject([
      { label: '5h', window: '5h', remainingFraction: 0.37, resetTime: '2023-11-14T22:13:20.000Z' },
      { label: '周', window: 'weekly', remainingFraction: 0.54 },
    ]);
  });

  it('handles single windows and missing or invalid numbers without inventing a quota', () => {
    const quota = parseCodexQuota({ rateLimits: { primary: { usedPercent: 105, windowDurationMins: 10080 } } });
    expect(quota.buckets).toMatchObject([{ window: 'weekly', remainingFraction: 0 }]);
    expect(parseCodexQuota({ rateLimits: { primary: { usedPercent: NaN } } }).available).toBe(false);
    expect(parseCodexQuota({}).available).toBe(false);
  });

  it('handshakes on stdio, ignores notifications and shares concurrent reads', async () => {
    const bin = fakeBin(dir, 'codex', `
      if (process.argv[2] !== 'app-server') process.exit(1);
      let ready = false;
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line);
        if (method === 'initialize') console.log(JSON.stringify({ id, result: {} }));
        else if (method === 'initialized') ready = true;
        else if (ready && method === 'account/rateLimits/read') {
          console.log('{"method":"account/updated"}');
          const result = { rateLimits: { primary: { usedPercent: 30, windowDurationMins: 300 } } };
          console.log(JSON.stringify({ id, result }));
        } else process.exit(1);
      });
    `);
    const first = fetchCodexQuota(bin);
    expect(fetchCodexQuota(bin)).toBe(first);
    expect(await first).toMatchObject({ available: true, buckets: [{ remainingFraction: 0.7 }] });
    const next = fetchCodexQuota(bin);
    expect(next).not.toBe(first);
    await next;
  });

  it('returns a local error for missing CLI or missing ChatGPT login', async () => {
    expect(await fetchCodexQuota(join(dir, 'missing'))).toMatchObject({ available: false, note: '未安装' });
    const bin = fakeBin(dir, 'logged-out', `
      process.stdin.once('data', () => console.log('{"id":1,"error":{"message":"not authenticated"}}'));
    `);
    expect(await fetchCodexQuota(bin)).toMatchObject({ available: false, note: '请用 ChatGPT 登录' });
  });
});
