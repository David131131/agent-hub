import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { executable } from '../../../../src/core/hubTools/process.js';
import { safePart } from '../../../../src/core/hubTools/safety.js';
import { canonicalPath } from '../../../../src/core/windowsPaths.js';

export type StageWarning = { kind: 'placeholder' | 'removed' | 'changed' | 'unknown'; file: string; line?: number };

const run = promisify(execFile);
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const unknown = (file = ''): StageWarning => ({ kind: 'unknown', file });
const maxFile = 256 * 1024;
const maxTotal = 2 * 1024 * 1024;
const maxWarnings = 32;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function gitReader(dir: string) {
  const deadline = performance.now() + 5000;
  const cwd = canonicalPath(dir);
  const git = executable(cwd, 'git');
  return async (args: string[], maxBuffer: number, input?: string) => {
    const timeout = Math.floor(deadline - performance.now());
    if (timeout <= 0) throw Error();
    const result = run(git, [
      '--git-dir=.git', '--work-tree=.', '--no-pager', '--no-replace-objects',
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + devNull, ...args,
    ], {
      cwd, timeout, killSignal: 'SIGKILL', windowsHide: true, encoding: 'buffer', maxBuffer,
      env: {
        PATH: dirname(git), SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0',
      },
    });
    // Git may exit early on a missing object. Its exit code and the complete
    // response are checked below even if it closed stdin before the last ID.
    result.child.stdin?.on('error', () => {}).end(input);
    const { stdout, stderr } = await result;
    if (stderr.length) throw Error();
    return stdout;
  };
}

// Only object IDs from the raw diff go to cat-file. No paths, working-tree
// content, checkout filters or attributes are used to obtain test text.
async function readBlobs(git: ReturnType<typeof gitReader>, ids: string[]) {
  const text = new Map<string, string>();
  if (!ids.length) return text;
  const check = await git(['cat-file', '--batch-check'], 32768, ids.join('\n') + '\n');
  const lines = check.toString('ascii').split('\n');
  if (lines.length !== ids.length + 1) throw Error();
  const sizes = new Map<string, number>();
  let total = 0;
  for (const [i, id] of ids.entries()) {
    const [hash, type, count] = lines[i].split(' ');
    const size = Number(count);
    if (hash !== id || type !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw Error();
    if (size > maxFile || total + size > maxTotal) continue;
    total += size;
    sizes.set(id, size);
  }
  if (!sizes.size) return text;
  const data = await git(['cat-file', '--batch'], total + 32768, [...sizes.keys()].join('\n') + '\n');
  let offset = 0;
  for (const [id, size] of sizes) {
    const header = Buffer.from(id + ' blob ' + size + '\n');
    if (!data.subarray(offset, offset + header.length).equals(header)) throw Error();
    offset += header.length;
    const bytes = data.subarray(offset, offset + size);
    offset += size;
    if (data[offset++] !== 10) throw Error();
    if (bytes.includes(0)) continue;
    try {
      text.set(id, utf8.decode(bytes));
    } catch {
      // An undecodable blob leaves only its own file unverified.
    }
  }
  if (offset !== data.length) throw Error();
  return text;
}

function isTest(file: string) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  return /(?:^|\/)(?:__tests?__|tests?|specs?|e2e)\//i.test(file) ||
    /(?:^|[._-])(?:tests?|specs?|e2e|cy)(?:[._-].*)?$/is.test(name) ||
    /^(?:Test|Spec)[A-Z]|[a-z0-9](?:Tests?|Spec)\.[a-zA-Z0-9]+$/.test(name);
}

const temporary = /\b(?:not[ _-]?(?:yet[ _-]?)?implemented|unimplemented)(?:error|exception)?\b|\b(?:test|it|describe)\.(?:todo|skip)\b|["'](?:TODO|FIXME|TBD)["']|未实现|待实现/i;

// Match existing placeholder lines as a multiset so an inserted line above an
// old expectation doesn't make it new, and a second copy is still reported.
function additions(file: string, before: string, after: string, warnings: StageWarning[]) {
  const previous = new Map<string, number>();
  for (const line of before.split('\n')) {
    if (temporary.test(line)) previous.set(line.trim(), (previous.get(line.trim()) ?? 0) + 1);
  }
  for (const [i, line] of after.split('\n').entries()) {
    if (!temporary.test(line)) continue;
    const count = previous.get(line.trim()) ?? 0;
    if (count) previous.set(line.trim(), count - 1);
    else warnings.push({ kind: 'placeholder', file, line: i + 1 });
    if (warnings.length > maxWarnings) return;
  }
}

/** A nonempty result calls for human review, never a change to the tests. */
export async function inspectStageTests(dir: string, base: string, head: string): Promise<StageWarning[]> {
  if (!sha.test(base) || !sha.test(head) || base.length !== head.length) return [unknown()];
  const warnings: StageWarning[] = [];
  try {
    const git = gitReader(dir);
    const diff = await git([
      'diff', '--raw', '--no-abbrev', '-z', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--no-color', '--ignore-submodules=none', base + '^{commit}', head + '^{commit}', '--',
    ], 512 * 1024);
    const rows = utf8.decode(diff).split('\0');
    if (rows.pop() !== '' || rows.length % 2) return [unknown()];
    const tests: { file: string; before?: string; after: string }[] = [];
    const ids = new Set<string>();
    for (let i = 0; i < rows.length; i += 2) {
      const file = rows[i + 1];
      if (!file || file.length > 4096) throw Error();
      if (!isTest(file)) continue;
      if (tests.length >= 100 || warnings.length >= maxWarnings) throw Error();
      if (file.length > 240 || !file.split('/').every(safePart)) {
        warnings.push(unknown());
        continue;
      }
      const match = /^:(\d{6}) (\d{6}) ([a-f0-9]+) ([a-f0-9]+) ([ADMT])$/.exec(rows[i]);
      if (!match || !sha.test(match[3]) || !sha.test(match[4])) throw Error();
      const [, oldMode, mode, from, to, status] = match;
      if (status === 'D') {
        warnings.push({ kind: 'removed', file });
        continue;
      }
      if (status !== 'A') warnings.push({ kind: 'changed', file });
      if (!/^100(?:644|755)$/.test(mode) || (status !== 'A' && !/^100(?:644|755)$/.test(oldMode))) {
        warnings.push(unknown(file));
        continue;
      }
      if (from === to) continue;
      if (status === 'M') ids.add(from);
      ids.add(to);
      tests.push({ file, before: status === 'M' ? from : undefined, after: to });
    }
    if (warnings.length > maxWarnings) throw Error();
    const contents = await readBlobs(git, [...ids]);
    // Repeated copies of one blob share the read but still count towards
    // processing time. Bound the scan independently of Git's deduplication.
    let scanned = 0;
    for (const test of tests) {
      const before = test.before ? contents.get(test.before) : '';
      const after = contents.get(test.after);
      scanned += (before?.length ?? 0) + (after?.length ?? 0);
      if (scanned > maxTotal) throw Error();
      if (before === undefined || after === undefined) warnings.push(unknown(test.file));
      else additions(test.file, before, after, warnings);
      if (warnings.length > maxWarnings) throw Error();
    }
    return warnings;
  } catch {
    // Never forward Git diagnostics (which can contain paths and source).
    return [...warnings.slice(0, maxWarnings - 1), unknown()];
  }
}

export function stageWarningText(warnings: StageWarning[]): string {
  if (!warnings.length) return '';
  const labels = { placeholder: '疑似临时预期', changed: '原测试被修改', removed: '原测试被删除', unknown: '测试变更无法完整核实' };
  const reasons = [...new Set(warnings.map(w => labels[w.kind]))];
  return reasons.join('、') + '。请在下一阶段前暂停核对验收要求，不要自动修改测试。';
}
