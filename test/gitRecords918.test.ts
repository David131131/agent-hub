import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { collectRecords } from '../desktop/electron/development/gitRecords.js';

it('retains whole paths, fingerprints hidden changes and detects conflicts across byte boundaries', () => {
  const buf = Buffer.from(' M 文件.md\0?? x\ny\0UU hidden.ts\0 M z.ts\0');
  for (let size = 1; size <= buf.length; size++) {
    const stream = collectRecords(Buffer.byteLength(' M 文件.md\0?? '));
    for (let i = 0; i < buf.length; i += size) stream.push(buf.subarray(i, i + size));
    expect(stream.end()).toEqual({
      raw: ' M 文件.md\0',
      fingerprint: createHash('sha256').update(buf).digest('hex'),
      partial: true,
      empty: false,
      conflict: true,
    });
  }
});
it('handles an empty repository and a huge list of staged changes without retaining the paths', () => {
  const empty = collectRecords(1024);
  expect(empty.end()).toMatchObject({ empty: true, partial: false, raw: '', conflict: false });
  const staged = collectRecords(0);
  const chunk = Buffer.from(' M index.ts\0'.repeat(20480));
  for (let i = 0; i < 12; i++) staged.push(chunk);
  expect(staged.end()).toMatchObject({ empty: false, partial: true, raw: '' });
});
