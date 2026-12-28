import type { ToolMessage } from '../engine/protocol.js';

// These reductions affect the outgoing Hub transcript only. They never skip
// a command, replace an approval, change the code read for editing, or turn
// a failed/missing receipt into a pass.
export function passingOutput(text: string) {
  if (
    text.length < 600 ||
    text.includes('…') ||
    !/^node (?:--test|node_modules\/vitest\/vitest\.mjs run) · 退出码 0\n/u.test(text) ||
    /warn|error|todo(?!\s+0\b)|skipp?ed\s+[1-9]|fail(?:ed)?\s+[1-9]|[1-9]\d*\s*(?:skipped|failed)|timeout|flaky|失败|跳过|警告|异常|⚠|✖|×/iu.test(
      text,
    )
  )
    return text;
  const lines = text.split('\n');
  if (!lines.some((line) => /^([#ℹ] (?:tests|pass) [1-9]\d*| *Tests? +[1-9]\d* passed.*)$/u.test(line))) return text;
  const output: string[] = [];
  let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    // Only remove well-known success decorations. Do not suppress stdout,
    // diagnostics, test totals, or arbitrary lines even from an exit-0 command.
    const line = lines[i];
    if (/^\s*[✔✓] .{1,240} (?:\(\d+(?:\.\d+)?ms\)|\d+ms)$/u.test(line)) {
      removed++;
      continue;
    }
    if (
      line.startsWith('# Subtest: ') &&
      /^ok [1-9]\d* - /u.test(lines[i + 1] ?? '') &&
      line.slice(11) === lines[i + 1].replace(/^ok \d+ - /u, '') &&
      lines[i + 2] === '  ---' &&
      /^  duration_ms: \d+(?:\.\d+)?$/u.test(lines[i + 3] ?? '') &&
      lines[i + 4] === '  ...'
    ) {
      removed += 5;
      i += 4;
      continue;
    }
    output.push(line);
  }
  if (!removed) return text;
  output.splice(1, 0, '已省略 ' + removed + ' 行通过明细，保留统计与其他输出。');
  const copy = output.join('\n');
  return copy.length + 160 < text.length ? copy : text;
}

type Page = { first: number; total: number; lines: string[] };
function page(content: string): Page | undefined {
  if (content.length < 240 || content.includes('…') || !content.endsWith('\n')) return;
  const [header, ...lines] = content.slice(0, -1).split('\n');
  const m = /^第 ([1-9]\d*)–([1-9]\d*) 行 \/ 共 ([1-9]\d*) 行(?:，下一段 startLine=\d+)?$/u.exec(header);
  if (
    !m ||
    !Number.isSafeInteger(+m[3]) ||
    +m[2] > +m[3] ||
    +m[2] - +m[1] + 1 !== lines.length ||
    !lines.every((line, i) => line.startsWith(+m[1] + i + ' | '))
  )
    return;
  return { first: +m[1], total: +m[3], lines };
}

// Forward-only anchors make each serialized prefix stable. Rebuild on every
// context trim. Never reference another abbreviated page or span a mutation.
export function compactRanges(messages: ToolMessage[]) {
  const paths = new Map<string, string>();
  const pages = new Map<string, Page[]>();
  return messages.map((m) => {
    if (m.role === 'assistant') {
      for (const c of m.calls) {
        const p = (c.arguments as { path?: unknown } | undefined)?.path;
        if (c.name === 'read_file' && typeof p === 'string') paths.set(c.id, p);
      }
    }
    if (m.role !== 'tool') return m;
    if (!['list_files', 'read_file', 'search_files', 'git_status', 'git_diff'].includes(m.name)) pages.clear();
    if (m.name === 'run_check') {
      const content = passingOutput(m.content);
      return content === m.content ? m : { ...m, content };
    }
    const path = m.name === 'read_file' ? paths.get(m.id) : undefined;
    if (!path) return m;
    const item = page(m.content);
    if (!item) {
      pages.delete(path);
      return m;
    }
    const anchors = pages.get(path) ?? [];
    let compact = m.content;
    for (const prior of anchors) {
      const first = Math.max(item.first, prior.first);
      const end = Math.min(item.first + item.lines.length, prior.first + prior.lines.length);
      const from = first - item.first,
        to = end - item.first;
      // A file may change outside this tool session, then revert. A link to
      // the earlier text would be ambiguous if a newer read disagreed.
      if (
        item.total !== prior.total ||
        (first < end && item.lines.slice(from, to).some((line, i) => line !== prior.lines[first - prior.first + i]))
      ) {
        pages.set(path, [item]);
        return m;
      }
      if (first >= end) continue;
      const lines = item.lines.slice();
      lines.splice(from, to - from, '第 ' + first + '–' + (end - 1) + ' 行与前文同文件相同行号的内容一致。');
      const copy = m.content.slice(0, m.content.indexOf('\n') + 1) + lines.join('\n') + '\n';
      if (copy.length + 160 < compact.length) compact = copy;
    }
    if (compact !== m.content) return { ...m, content: compact };
    pages.set(path, [...anchors, item]);
    return m;
  });
}
