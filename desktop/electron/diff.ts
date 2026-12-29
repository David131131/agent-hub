import { runCommand } from '../../src/core/exec.js';
import { isAncestor } from '../../src/core/git.js';
import { objectId, type ReviewRecord } from '../../src/core/review.js';
import { assertPreviewName } from './preview.js';

export interface ChangeFile {
  name: string;
  status: 'A' | 'D' | 'M' | 'T';
  added: number;
  removed: number;
  binary: boolean;
  restricted: boolean;
}
export interface ChangeList {
  files: ChangeFile[];
  tasks: { id: string; agent: string; title: string }[];
  base: string;
  head: string;
}
export interface FilePatch {
  text: string;
  truncated: boolean;
  /** The exact range used for this file, including an individual task range. */
  base?: string;
  head?: string;
}

async function diff(record: ReviewRecord, taskId?: string) {
  const { range, run, repo, d } = record;
  if (d.outcome === 'discarded') throw new Error('候选版本已丢弃。');
  const tasks = run.results.filter((r) => r.ok && r.mergedRange);
  const pair = taskId === undefined ? range : tasks.find((r) => r.task.id === taskId)?.mergedRange;
  if (
    !pair ||
    !objectId.test(pair.base) ||
    !objectId.test(pair.head) ||
    (taskId !== undefined &&
      (!(await isAncestor(repo, range.base, pair.base)) || !(await isAncestor(repo, pair.head, range.head))))
  )
    throw new Error('无法核对该任务的改动。');
  const { base, head } = pair;
  const query = async (format: string[], file?: string) => {
    const limit = file ? 240000 : 4 * 1024 * 1024;
    let prefix = '';
    const result = await runCommand(
      'git',
      [
        '--no-pager',
        '--literal-pathspecs',
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        ...format,
        base,
        head,
        '--',
        ...(file ? [file] : []),
      ],
      {
        cwd: repo,
        timeoutMs: 20000,
        maxOutputChars: limit + 1,
        onOutput(chunk, stream) {
          if (stream === 'stdout' && prefix.length < limit) prefix += chunk.slice(0, limit - prefix.length);
        },
      },
    );
    if (result.exitCode !== 0 || result.timedOut) throw new Error('无法读取这次改动，请检查 Git 对象和候选版本。');
    const truncated = result.stdout.length > limit;
    if (truncated && !file) throw new Error('改动清单过大，请在 Git 中核对。');
    return { text: prefix, truncated };
  };
  return { base, head, tasks: tasks.map((r) => ({ id: r.task.id, agent: r.agent, title: r.task.title })), query };
}

export async function changeList(record: ReviewRecord, taskId?: string): Promise<ChangeList> {
  const { base, head, tasks, query } = await diff(record, taskId);
  const [stats, paths] = await Promise.all([query(['--numstat', '-z']), query(['--name-status', '-z'])]);
  const names = paths.text.split('\0');
  const files = stats.text
    .split('\0')
    .filter(Boolean)
    .map((line, i) => {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line);
      const status = names[i * 2] as ChangeFile['status'];
      if (!match || match[3] !== names[i * 2 + 1] || !['A', 'D', 'M', 'T'].includes(status))
        throw new Error('无法核对文件清单。');
      const name = match[3];
      let restricted = name.includes('\ufffd');
      try {
        assertPreviewName(name);
      } catch {
        restricted = true;
      }
      return {
        name,
        status,
        added: Number(match[1]) || 0,
        removed: Number(match[2]) || 0,
        binary: match[1] === '-',
        restricted,
      };
    });
  return { base, head, tasks, files };
}

export async function filePatch(record: ReviewRecord, name: string, taskId?: string): Promise<FilePatch> {
  assertPreviewName(name);
  const { query, base, head } = await diff(record, taskId);
  // A Git pathspec can also match a directory. Require an exact, single-file match.
  const files = await query(['--name-only', '-z'], name);
  if (files.truncated || files.text !== name + '\0' || name.includes('\ufffd'))
    throw new Error('请从本次改动清单中选择文件。');
  const patch = await query(['--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'], name);
  return { ...patch, base, head };
}
