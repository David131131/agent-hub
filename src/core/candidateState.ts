import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { atomicJson, readJson } from './configFiles.js';
import { checkCheckout } from './checkoutGuard.js';
import { runCommand } from './exec.js';
import { assertProject, matchesRunProject, projectIdentity } from './projectIdentity.js';
import { invalidWindowsName } from './windowsPaths.js';

const changed = () => Error('候选目录、文件内容或权限与验收时不符，已保留副本。请先备份手动改动，再对照审阅差异。');
const stateName = 'candidate-state.json';

function safe(name: string) {
  return !name.includes('\0') && !name.includes('\uFFFD') &&
    !name.split('/').some(p => !p || p === '.' || p === '..') &&
    (process.platform !== 'win32' || !invalidWindowsName(name));
}

// Hash the actual reviewed files, not the Git blobs. Checkout filters, binary
// content and CRLF are kept as the user saw them. Never follow a changed link.
async function fileState(root: string, name: string) {
  if (!safe(name)) throw changed();
  const file = join(root, name);
  const info = await lstat(file, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
  });
  if (!info) return [name, 'absent'];
  if (info.isSymbolicLink()) return [name, 'link', await readlink(file, { encoding: 'buffer' })];
  // A change can replace an old file with a directory containing new files.
  if (info.isDirectory()) return [name, 'directory'];
  if (!info.isFile() || (await realpath(file)) !== file) throw changed();
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const hash = createHash('sha256');
    const same = async () => {
      const current = await fd.stat({ bigint: true });
      if (current.dev !== info.dev || current.ino !== info.ino || current.ctimeNs !== info.ctimeNs) throw changed();
    };
    await same();
    for await (const bytes of fd.createReadStream({ autoClose: false })) hash.update(bytes);
    await same();
    return [name, Number(info.mode), hash.digest('hex')];
  } finally {
    await fd.close();
  }
}

async function reviewedFiles(root: string, files: readonly string[]) {
  const hash = createHash('sha256');
  for (const name of [...files].sort()) hash.update(JSON.stringify(await fileState(root, name)));
  return hash.digest('hex');
}

// A worktree removal also deletes *unchanged* tracked files. Git can call
// those clean despite local edits (assume-unchanged, mode, clean filters).
// Only inspect metadata outside the delivered diff, in bounded async batches.
// Do not do this full scan on routine preview, progress or status requests.
async function otherFiles(root: string, files: readonly string[], unchangedSince?: bigint) {
  const result = await runCommand('git', ['ls-files', '-v', '-z'], { cwd: root, timeoutMs: 120000 });
  if (result.exitCode !== 0 || result.timedOut) throw changed();
  const omitted = new Set(files);
  const names: string[] = [];
  let count = 0;
  for (let start = 0; start < result.stdout.length;) {
    if (++count % 2048 === 0) await setImmediate();
    const end = result.stdout.indexOf('\0', start);
    if (end < 0) throw changed();
    const entry = result.stdout.slice(start, end);
    start = end + 1;
    const name = entry.slice(2);
    if (!entry.startsWith('H ') || !safe(name))
      throw Error('候选中有 Git 跳过检查或无法核对的文件。已保留副本，请备份改动并检查索引标记。');
    if (!omitted.has(name)) names.push(name);
  }
  const hash = createHash('sha256');
  const add = async (name: string) => {
    const stat = await lstat(join(root, name), { bigint: true });
    if (unchangedSince !== undefined && (stat.ctimeNs > unchangedSince || stat.mtimeNs > unchangedSince))
      throw changed();
    return JSON.stringify([name, String(stat.dev), String(stat.ino), String(stat.ctimeNs), String(stat.size), String(stat.mode)]);
  };
  for (let i = 0; i < names.length; i += 32) {
    const entries = await Promise.all(names.slice(i, i + 32).map(add));
    for (const entry of entries) hash.update(entry);
  }
  return hash.digest('hex');
}

export async function rememberCandidateState(path: string, logDir: string, head: string, files: readonly string[]) {
  const { key } = projectIdentity(path);
  const logKey = projectIdentity(logDir).key;
  const root = await realpath(path);
  const [content, other] = await Promise.all([reviewedFiles(root, files), otherFiles(root, files)]);
  if (projectIdentity(path).key !== key) throw changed();
  assertProject(logDir, logKey);
  atomicJson(join(logDir, stateName), { head, key, content, other });
}

export async function checkCandidateState(
  path: string, logDir: string, head: string, base: string, files: readonly string[], decision: boolean,
) {
  const current = projectIdentity(path);
  const file = join(logDir, stateName);
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    // Earlier versions have no file receipt. Check the directory age and
    // materialize the tracked side of the change using Git's checkout rules.
    if (!matchesRunProject(current, join(logDir, 'result.json'), undefined)) throw changed();
    if (decision) {
      await otherFiles(path, files, lstatSync(join(logDir, 'result.json'), { bigint: true }).birthtimeNs);
      try { await checkCheckout(path, head, base); }
      catch { throw changed(); }
    }
    return;
  }
  const state = readJson(file);
  if (state.key !== current.key || state.head !== head) throw changed();
  const root = await realpath(path);
  const [content, other] = await Promise.all([reviewedFiles(root, files), decision ? otherFiles(root, files) : undefined]);
  if (state.content !== content || (decision && state.other !== other) || projectIdentity(path).key !== current.key)
    throw changed();
}

// The mutable native checkout is separate from the immutable review copy.
// Never remove it if any tracked file changed after verification, even when
// normalization or an index flag makes Git report a clean working directory.
export async function checkWorkCheckout(path: string, logDir: string) {
  // Before candidate-state.json, the work checkout pin was recorded in
  // plan.json immediately after the worker finished and before verification.
  const saved = lstatSync(join(logDir, stateName), { bigint: true, throwIfNoEntry: false }) ??
    lstatSync(join(logDir, 'plan.json'), { bigint: true, throwIfNoEntry: false });
  if (!saved?.isFile() || saved.birthtimeNs <= 0n || saved.nlink !== 1n)
    throw Error('缺少工作目录的验收时间，请手动核对。');
  await otherFiles(path, [], saved.birthtimeNs);
}
