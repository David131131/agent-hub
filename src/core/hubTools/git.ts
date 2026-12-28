import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { devNull } from 'node:os';
import { canonicalPath } from '../windowsPaths.js';
import { executable, invoke } from './process.js';
import { blocked, masked, relativeName, ToolError } from './safety.js';
import type { Request } from './protocol.js';
import type { Workspace } from './workspace.js';

const gitError = () => new ToolError('仅支持当前项目根目录的标准 Git 仓库或独立工作树。');
function pointer(file: string) {
  const st = lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > 4096 || canonicalPath(file) !== file) throw gitError();
  return readFileSync(file, 'utf8').trim();
}

export function metadata(root: string) {
  const marker = join(root, '.git');
  const st = lstatSync(marker, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink()) throw gitError();
  let dir = marker,
    common = marker;
  if (st.isFile()) {
    const match = /^gitdir: (.+)$/.exec(pointer(marker));
    if (!match) throw gitError();
    dir = resolve(root, match[1]);
    common = dirname(dirname(dir));
    if (
      basename(dirname(dir)) !== 'worktrees' ||
      basename(common) !== '.git' ||
      canonicalPath(dir) !== dir ||
      resolve(dir, pointer(join(dir, 'commondir'))) !== common ||
      resolve(dir, pointer(join(dir, 'gitdir'))) !== marker
    )
      throw gitError();
  } else if (!st.isDirectory()) throw gitError();
  for (const file of [
    join(dir, 'HEAD'),
    join(dir, 'index'),
    join(common, 'config'),
    join(common, 'objects'),
    join(common, 'refs'),
  ]) {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (
      entry &&
      (canonicalPath(file) !== file ||
        entry.isSymbolicLink() ||
        (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1)))
    )
      throw gitError();
  }
  return dir;
}

type GitRequest = Extract<Request, { name: 'git_status' | 'git_diff' }>;
export async function gitRead(ws: Workspace, request: GitRequest) {
  const path =
    request.name === 'git_diff' && request.args.path !== undefined ? relativeName(request.args.path) : undefined;
  if (path && ws.info(path)?.isDirectory()) throw blocked();
  const exe = executable(ws.root, 'git');
  const dir = metadata(ws.root);
  const base = [
    '--no-pager',
    '--git-dir=' + dir,
    '--work-tree=' + ws.root,
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=' + devNull,
    '-c',
    'core.untrackedCache=false',
  ];
  async function git(args: string[]) {
    const result = await invoke(ws, exe, [...base, ...args], 12_000, () => {
      if (metadata(ws.root) !== dir) throw gitError();
    });
    if (result.code !== 0) throw gitError();
    return result;
  }
  // Even git status may run clean filters configured by the repository. Reject
  // nonstandard execution paths rather than letting them handle project content.
  const config = await git(['config', '--local', '--no-includes', '--name-only', '--list', '-z']);
  if (
    config.truncated ||
    config.stdout
      .split('\0')
      .some((key) => /^(?:filter\.|include(?:if)?\.|extensions\.worktreeconfig|core\.worktree)/i.test(key))
  )
    throw new ToolError('此 Git 仓库启用了额外配置或过滤器，已跳过检查。');
  const status = await git([
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--ignore-submodules=all',
    '--',
    ...(path ? [path] : []),
  ]);
  const files: string[] = [],
    rows: string[] = [];
  let limited = status.truncated;
  const records = status.stdout.split('\0');
  records.pop(); // empty terminator or incomplete last record
  for (const record of records) {
    if (files.length >= 120) {
      limited = true;
      break;
    }
    if (record.length < 4 || record[2] !== ' ') continue;
    const xy = record.slice(0, 2);
    try {
      const name = relativeName(record.slice(3));
      if (name !== record.slice(3) || (path && name !== path)) continue;
      const st = ws.info(name);
      if (st?.isDirectory() || (!st && !xy.includes('D'))) continue;
      if (request.name === 'git_status') rows.push(xy + ' ' + name);
      if (xy !== '??' && (!st || st.size <= 1048576n)) files.push(name);
      else if (xy !== '??') limited = true;
    } catch {
      /* never expose blocked or linked names */
    }
    if (rows.length >= 120) {
      limited = true;
      break;
    }
  }
  ws.guard();
  let output = rows.join('\n');
  if (request.name === 'git_diff' && files.length) {
    const diff = await git([
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=all',
      '--no-renames',
      ...(request.args.staged ? ['--cached'] : []),
      '--',
      ...files,
    ]);
    output = masked(diff.stdout);
    limited ||= diff.truncated;
  }
  return (output || '未发现可显示的改动。') + (limited ? '\n…（仅显示部分结果）' : '');
}
