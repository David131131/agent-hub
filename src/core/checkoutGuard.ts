import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './exec.js';

const mismatch = () => new Error('Git 无法按原字节或权限还原本次涉及的文件，已停止回写。请检查文件或改用手动审阅的快照。');

export function checkCheckoutMode(mode: number, expected: number) {
  if (process.platform !== 'win32' && (mode & 0o7777) !== (expected & 0o7777)) throw mismatch();
}

async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Git status ignores private mode bits and normalizes line endings. Materialize
// only the tracked originals that a fast-forward would replace, using this
// repository's checkout rules. Never touch the user's index or working tree.
export async function checkCheckout(cwd: string, base: string, target: string) {
  const diff = await runCommand('git', [
    'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--diff-filter=MDT', '--name-only', '-z', base, target, '--',
  ], { cwd, timeoutMs: 120000 });
  if (diff.exitCode !== 0 || diff.timedOut || diff.stdout.includes('\uFFFD')) throw mismatch();
  if (!diff.stdout) return;
  const dir = await mkdtemp(join(tmpdir(), 'agent-hub-checkout-'));
  try {
    const copy = await runCommand('git', ['checkout-index', '--prefix=' + dir + '/', '-z', '--stdin'], {
      cwd, input: diff.stdout, timeoutMs: 120000,
    });
    if (copy.exitCode !== 0 || copy.timedOut) throw mismatch();
    for (const name of diff.stdout.split('\0').filter(Boolean)) {
      const file = join(cwd, name);
      const original = join(dir, name);
      const [live, restored] = await Promise.all([lstat(file), lstat(original)]);
      if (!live.isFile() || !restored.isFile() || live.size !== restored.size) throw mismatch();
      checkCheckoutMode(live.mode, restored.mode);
      if (await digest(file) !== await digest(original)) throw mismatch();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
