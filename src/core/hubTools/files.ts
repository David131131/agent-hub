import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Workspace } from './workspace.js';
import { bounded, hidden, masked, maxOutput, relativeName, safePart, ToolError } from './safety.js';
import type { Request } from './protocol.js';

type Args<K extends Request['name']> = Extract<Request, { name: K }>['args'];
const excerpt = (value: string) => bounded(value, 1000);
const unavailable = () => new ToolError('目录不存在或不可读取，请检查项目相对路径。');

// Scope cached line splitting and redaction to one approved tool session.
// Reading and hashing the actual bytes (including identity checks) is mandatory
// on every access. A cached result never grants access, edits or approval.
type Lines = { stamp: string; rows: readonly string[]; blocked: boolean };
const recent = new WeakMap<Workspace,Map<string,Lines>>();
function checkedLines(ws: Workspace, name:string) {
  const {text,stamp}=ws.read(name);
  let cache=recent.get(ws);
  if (!cache) {cache=new Map(); recent.set(ws,cache)}
  const hit=cache.get(name);
  if (hit?.stamp===stamp) return hit;
  cache.delete(name);
  const safe=masked(text), blocked=safe===hidden && text!==hidden;
  const value:Lines={stamp,rows:safe.split('\n'),blocked};
  if (!blocked && safe.length<=65536 && value.rows.length<=4096) {
    if (cache.size>=8) cache.delete(cache.keys().next().value!);
    cache.set(name,value);
  }
  return value;
}

export function readFile(ws: Workspace, { path, startLine = 1, endLine }: Args<'read_file'>) {
  const name = relativeName(path);
  if (endLine !== undefined && endLine < startLine) throw new ToolError('endLine 不能小于 startLine。');
  const {rows, stamp, blocked} = checkedLines(ws,name);
  if (blocked) throw new ToolError('文件含敏感信息，无法安全返回。');
  const lines = rows.length > 1 && rows.at(-1) === '' ? rows.slice(0,-1) : rows;
  if (startLine > lines.length) throw new ToolError('起始行超出文件范围，全文共 ' + lines.length + ' 行。');
  const last = Math.min(endLine ?? Infinity, startLine + 199, lines.length);
  let output = '',
    i = startLine;
  for (; i <= last; i++) {
    const row = i + ' | ' + excerpt(lines[i - 1]) + '\n';
    if (output.length + row.length > maxOutput - 180) break;
    output += row;
  }
  ws.remember(name, stamp);
  const next = i <= (endLine ?? lines.length) && i <= lines.length ? '，下一段 startLine=' + i : '';
  return '第 ' + startLine + '–' + (i - 1) + ' 行 / 共 ' + lines.length + ' 行' + next + '\n' + output;
}

export async function listFiles(ws: Workspace, { path = '.', offset = 0, limit = 80 }: Args<'list_files'>) {
  const dir = relativeName(path, true);
  if (!ws.info(dir)?.isDirectory()) throw unavailable();
  const rows: string[] = [];
  let visited = 0;
  for await (const child of await opendir(join(ws.root, dir))) {
    ws.signal.throwIfAborted();
    if (++visited > 4096) break;
    if (!safePart(child.name) || child.isSymbolicLink()) continue;
    const name = dir === '.' ? child.name : dir + '/' + child.name;
    try {
      const st = ws.info(name);
      if (st) rows.push(st.isDirectory() ? name + '/' : name + '  ' + st.size + ' B');
    } catch {
      /* an inaccessible or linked entry is not listed */
    }
  }
  ws.guard();
  rows.sort();
  let output = '',
    i = offset;
  for (; i < Math.min(rows.length, offset + limit); i++) {
    if (output.length + rows[i].length > maxOutput - 180) break;
    output += rows[i] + '\n';
  }
  if (!output) output = '该范围内没有可列出的文件。\n';
  if (i < rows.length) output += '下一页 offset=' + i + '\n';
  if (visited > 4096) output += '目录过大，仅检查前 4096 项。';
  return output;
}

export async function searchFiles(ws: Workspace, { path = '.', query, caseSensitive = false }: Args<'search_files'>) {
  if (!query.trim() || /[\r\n\0]/.test(query)) throw new ToolError('请输入非空的单行搜索文本。');
  const root = relativeName(path, true);
  const start = ws.info(root);
  if (!start) throw unavailable();
  const needle = caseSensitive ? query : query.toLowerCase();
  const dirs: string[] = [],
    hits: string[] = [];
  let visited = 0,
    files = 0,
    bytes = 0,
    chars = 0,
    limited = false;
  const deadline = Date.now() + 5000;
  function scan(file: string) {
    const {rows:lines} = checkedLines(ws,file);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === hidden) continue;
      const index = (caseSensitive ? line : line.toLowerCase()).indexOf(needle);
      if (index === -1) continue;
      const left = Math.max(0, index - 100),
        right = index + query.length + 140;
      const row =
        file + ':' + (i + 1) + ': ' + (left ? '…' : '') + line.slice(left, right) + (right < line.length ? '…' : '');
      if (chars + row.length > maxOutput - 120 || hits.length >= 60) {
        limited = true;
        break;
      }
      hits.push(row);
      chars += row.length + 1;
    }
  }
  if (start.isDirectory()) dirs.push(root);
  else scan(root);
  while (dirs.length && !limited) {
    const dir = dirs.pop()!;
    if (!ws.info(dir)?.isDirectory()) throw unavailable();
    for await (const item of await opendir(join(ws.root, dir))) {
      ws.signal.throwIfAborted();
      if (++visited > 4096 || files >= 600 || bytes >= 12 * 1024 * 1024 || Date.now() > deadline) {
        limited = true;
        break;
      }
      if (!safePart(item.name) || item.isSymbolicLink()) continue;
      const name = dir === '.' ? item.name : dir + '/' + item.name;
      try {
        const st = ws.info(name);
        if (st?.isDirectory()) dirs.push(name);
        else if (st?.isFile() && st.size <= 1048576n) {
          bytes += Number(st.size);
          files++;
          scan(name);
        }
      } catch {
        /* binary, inaccessible or replaced files are skipped */
      }
      if (limited) break;
    }
  }
  ws.guard();
  return (
    (hits.length ? hits.join('\n') : '在可搜索的文本中未找到匹配。') +
    (limited ? '\n…（已达到搜索上限，请缩小目录范围）' : '')
  );
}
