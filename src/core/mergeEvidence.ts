import { changedFiles } from './git.js';
import type { TaskResult } from './executor.js';

export type PreparedTask = TaskResult & { branch?: string; worktree?: string };

/**
 * Compare committed trees, including deletions and mode changes. An empty merge
 * diff is legitimate when the candidate already contains the exact task output.
 * A resolver can also take the incoming side verbatim, erasing an earlier sibling.
 */
export async function missingContributions(
  dir: string,
  incoming: PreparedTask,
  range: { base: string; head: string },
  siblings: TaskResult[],
  resolved: boolean,
): Promise<Map<string, string[]>> {
  if (!incoming.branch) throw new Error('无法核对任务的合并版本。');
  const introduced = new Set(await changedFiles(dir, range.base, range.head));
  const untouched = incoming.filesChanged.filter((file) => !introduced.has(file));
  const missing = new Map<string, string[]>();
  if (!untouched.length && !resolved) return missing;

  const different = new Set(await changedFiles(dir, incoming.branch, range.head));
  const lost = untouched.filter((file) => different.has(file));
  if (lost.length) missing.set(incoming.task.id, lost);
  if (resolved) {
    const replaced = new Set(incoming.filesChanged.filter((file) => introduced.has(file) && !different.has(file)));
    for (const sibling of siblings) {
      const erased = sibling.filesChanged.filter((file) => replaced.has(file));
      if (erased.length) missing.set(sibling.task.id, erased);
    }
  }
  return missing;
}
