import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../../src/core/exec.js';
import { assertProject } from '../../src/core/projectIdentity.js';
import type { ProjectChanges } from '../src/shared/types.js';

// Never use a display probe to authorize an operation. No external diff, no
// optional index write, no recursive walk through new untracked directories.
export async function readProjectStatus(dir: string, key: string, signal?: AbortSignal): Promise<ProjectChanges> {
  assertProject(dir, key);
  const cap = 128 * 1024;
  const result = await runCommand('git', [
    '--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z',
    '--no-renames', '--untracked-files=normal', '--ignore-submodules=none', '--', '.',
  ], {
    cwd: dir, timeoutMs: 2400, maxOutputChars: cap, signal,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
  // A removed folder or a cancelled probe is not evidence about the next project.
  if (result.aborted || signal?.aborted) return { kind: 'unavailable' };
  try {
    assertProject(dir, key);
  } catch {
    return { kind: 'unavailable' };
  }
  if (result.timedOut) return { kind: 'timeout' };
  if (result.exitCode !== 0) {
    if (/^fatal: not a git repository\b/.test(result.stderr) && !existsSync(join(dir, '.git')))
      return { kind: 'folder' };
    return { kind: 'unavailable' };
  }
  if (result.stderr.trim()) return { kind: 'unavailable' };
  const clean = !result.stdout;
  // Git's -z format reports repository-relative names even in a subfolder.
  // Do not expose ambiguous paths or the tail of truncated output.
  if (result.stdout.length >= cap || !existsSync(join(dir,'.git')))
    return { kind: 'repository', clean, files: [], limited: !clean };
  const rows = result.stdout.split('\0').filter(Boolean);
  const files = rows.slice(0,100).map(row=>({
    status: row.slice(0,2).trim(),
    name: row.slice(3).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'�').slice(0,512),
  }));
  return { kind: 'repository', clean, files, limited: rows.length > files.length };
}

// A quick switch must not leave many competing status processes. A late
// completion cannot delete a later check for the same directory.
export class ProjectStatus {
  private active = new Map<string, AbortController>();
  dispose() {
    for (const job of this.active.values()) job.abort();
    this.active.clear();
  }

  async read(dir: string, key: string) {
    this.active.get(dir)?.abort();
    this.active.delete(dir);
    const oldest = this.active.keys().next().value;
    if (this.active.size >= 3 && oldest !== undefined) {
      this.active.get(oldest)?.abort();
      this.active.delete(oldest);
    }
    const job = new AbortController();
    this.active.set(dir,job);
    try { return await readProjectStatus(dir,key,job.signal); }
    finally { if(this.active.get(dir)===job) this.active.delete(dir); }
  }
}
