import { runCommand } from './exec.js';
import { changedFiles } from './git.js';
import type { TaskResult } from './executor.js';

export type PreparedTask = TaskResult & { branch?: string; worktree?: string };

async function git(dir: string, args: string[]) {
  const limit = 2 * 1024 * 1024;
  const result = await runCommand('git', args, { cwd: dir, timeoutMs: 30_000, maxOutputChars: limit });
  if (result.exitCode !== 0 || result.timedOut || result.stdout.length >= limit) {
    throw new Error('无法完整核对冲突处理结果，已停止自动交付。');
  }
  return result.stdout;
}

/** Preserve just the staged tree for comparison, never commit or publish it. */
export async function stagedResolution(dir: string) {
  return (await git(dir, ['write-tree'])).trim();
}

// Only inspect additions from the task, not shared boilerplate or context lines.
// No external diff drivers or text conversion when reading untrusted projects.
async function additions(dir: string, base: string, head: string, file: string) {
  const patch = await git(dir, [
    '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--unified=0', base, head, '--', file,
  ]);
  const added: string[] = [];
  let hunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@ ')) hunk = true;
    if (hunk && line.startsWith('+')) added.push(line.slice(1));
  }
  // Compare HTML elements even when a formatter joins adjacent tags. A copy
  // hidden in a comment must not count as a visible contribution.
  const text = /\.html?$/i.test(file)
    ? added.join('\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/>\s*</g, '>\n<')
    : added.join('\n');
  return new Set(text.split('\n').map(line => line.trim()).filter(Boolean));
}

function retained(side: Set<string>, other: Set<string>, result: Set<string>) {
  // Shared scaffolding alone cannot establish either task's contribution.
  let distinct = false;
  for (const line of side) {
    if (other.has(line)) continue;
    if (!result.has(line)) return false;
    distinct = true;
  }
  return distinct;
}

/**
 * Exact tree comparisons include deletions and mode changes. For a rewritten
 * shared file, check each side independently. Unrecognizable rewrites require
 * review even if the resolver reported success and the static checks pass.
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
  const lost = new Set(untouched.filter((file) => different.has(file)));
  if (resolved) {
    let base: string | undefined;
    const changed = new Set(incoming.filesChanged.filter((file) => introduced.has(file)));
    const evidence = new Map<string, { incoming: Set<string>; result: Set<string> }>();
    for (const sibling of siblings) {
      const erased: string[] = [];
      for (const file of sibling.filesChanged) {
        if (!changed.has(file)) continue;
        if (!different.has(file)) {
          erased.push(file);
          continue;
        }
        base ??= (await git(dir, ['merge-base', range.base, incoming.branch])).trim();
        let pair = evidence.get(file);
        if (!pair) {
          pair = {
            incoming: await additions(dir, base, incoming.branch, file),
            result: await additions(dir, base, range.head, file),
          };
          if (/\.html?$/i.test(file)) {
            // Additional CSS classes are fine. Preserve the original signature
            // too, so losing a class explicitly added by a task is not a match.
            for (const line of [...pair.result]) {
              pair.result.add(line.replace(/(<[a-z][\w:-]*)\s+class\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)(?=[\s/>])/gi, '$1'));
            }
          }
          evidence.set(file, pair);
        }
        const previous = sibling.mergedRange ?? { base, head: range.base };
        const earlier = await additions(dir, previous.base, previous.head, file);
        if (!retained(earlier, pair.incoming, pair.result)) erased.push(file);
        if (!retained(pair.incoming, earlier, pair.result)) lost.add(file);
      }
      if (erased.length) missing.set(sibling.task.id, erased);
    }
  }
  if (lost.size) missing.set(incoming.task.id, [...lost]);
  return missing;
}
