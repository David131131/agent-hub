import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

// Fingerprint every byte, including changes outside the visible page. Do not
// accumulate an unbounded stdout string or ever show a prefix of a path.
export function collectRecords(capacity: number) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(capacity);
  let length = 0,
    conflict = false,
    carry = '\0';
  return {
    push(chunk: Buffer) {
      if (!chunk.length) return;
      if (capacity && !conflict) {
        const input = carry + chunk.toString('latin1');
        conflict = /\0(?:DD|AU|UD|UA|DU|AA|UU) /.test(input);
        carry = input.slice(-3);
      }
      hash.update(chunk);
      if (length < capacity) chunk.copy(buffer, length, 0, Math.min(chunk.length, capacity - length));
      length += chunk.length;
    },
    end() {
      const kept = buffer.subarray(0, Math.min(length, capacity));
      const boundary = kept.lastIndexOf(0) + 1;
      return {
        fingerprint: hash.digest('hex'),
        partial: length > boundary,
        conflict,
        empty: !length,
        raw: kept.toString('utf8', 0, boundary),
      };
    },
  };
}
export async function records(exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, capacity: number) {
  return new Promise<ReturnType<ReturnType<typeof collectRecords>['end']>>((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd,
      env,
      timeout: 20_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const state = collectRecords(capacity);
    child.stdout.on('data', state.push);
    child.stdout.once('error', () => {
      child.kill();
      reject(Error('Cannot read Git status'));
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code || signal || code === null) reject(Error('Git status unavailable'));
      else resolve(state.end());
    });
  });
}
