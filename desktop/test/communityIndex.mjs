import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Only called with a disposable Electron profile. One valid cache plus one file we must never touch.
export function communityIndex(profile) {
  const dir = join(profile, 'workspace-index');
  const index = join(dir, 'b'.repeat(64) + '.names-v1.json');
  const keep = join(dir, 'unrelated.notes');
  return {
    index,
    keep,
    seed() {
      const payload = JSON.stringify([['', { stamp: 'a'.repeat(64), count: 1, dirs: [], files: ['PRIVATE.ts'] }]]);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(index, createHash('sha256').update(payload).digest('hex') + '\n' + payload, {
        mode: 0o600,
        flag: 'wx',
      });
      writeFileSync(keep, 'KEEP', { flag: 'wx' });
    },
  };
}
