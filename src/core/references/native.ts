import { AsyncLocalStorage } from 'node:async_hooks';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { inputKind, type Upload } from '../mediaTypes.js';
import { providerId, type AgentId } from '../registry.js';
import type { AgentRunOptions, AgentRunResult } from '../types.js';
import { acceptsReference, resourceOnly } from './capabilities.js';

const prefix = 'agent-hub-references-';
const invalid = '本轮附件已失效、改变或与成员不匹配，未发送请求。';
type Paths = Pick<AgentRunOptions, 'images' | 'referenceFiles'> &
  Partial<Pick<AgentRunOptions, 'mode' | 'workerAccess' | 'isolatedMedia'>>;
interface Batch {
  dir: string;
  live: boolean;
  member: AgentId;
  signal?: AbortSignal;
  images: string[];
  originals: string[];
  resources: string[];
  stamp: string;
}

// Never authorize --add-dir from a caller-supplied path, even if it points
// to a real selection being used by a different job on the same account.
const current = new AsyncLocalStorage<Batch>();

function directoryKey(dir: string) {
  const s = lstatSync(dir, { bigint: true });
  if (!s.isDirectory()) throw Error(invalid);
  return [s.dev, s.ino, s.birthtimeNs].join(':');
}

function fingerprint(dir: string, files: string[]) {
  const identity = directoryKey(dir);
  if (readdirSync(dir).length !== files.length) throw Error(invalid);
  const stamps = files.map((path) => {
    const s = lstatSync(path, { bigint: true });
    if (!s.isFile() || s.nlink !== 1n) throw Error(invalid);
    return [s.dev, s.ino, s.size, s.mode, s.mtimeNs, s.ctimeNs].join(':');
  });
  return [identity, ...stamps].join('|');
}

export async function withNativeFiles<T>(
  member: AgentId,
  files: Upload[],
  signal: AbortSignal | undefined,
  use: (images?: string[], originals?: string[], resources?: string[]) => Promise<T>,
  allowResources = false,
): Promise<T> {
  const root = tmpdir();
  if (!isAbsolute(root) || /[\0\r\n]/.test(root)) throw Error('附件暂存目录不可用。');
  let dir: string, identity: string;
  try {
    const parent = realpathSync.native(root);
    if (/[\0\r\n]/.test(parent)) throw Error(invalid);
    dir = await mkdtemp(join(parent, prefix));
    identity = directoryKey(dir);
  } catch {
    throw Error('无法创建附件暂存目录。');
  }
  try {
    const images: string[] = [], originals: string[] = [], resources: string[] = [];
    let batch: Batch;
    try {
      for (const [index, file] of files.entries()) {
        signal?.throwIfAborted();
        const kind = inputKind(file.name);
        const asFile = allowResources && resourceOnly(member, file.name);
        if (kind === 'text' || (!asFile && !acceptsReference(member, file.name)) || directoryKey(dir) !== identity)
          throw Error(invalid);
        const path = join(dir, `input-${index + 1}${extname(file.name).toLowerCase()}`);
        await writeFile(path, file.bytes, { mode: 0o600, flag: 'wx', signal });
        (asFile ? resources : kind === 'image' ? images : originals).push(path);
      }
      if (directoryKey(dir) !== identity) throw Error(invalid);
      const stamp = fingerprint(dir, [...images, ...originals, ...resources]);
      batch = { dir, live: true, member, signal, images, originals, resources, stamp };
    } catch {
      signal?.throwIfAborted();
      throw Error('无法准备附件，请重新选择。');
    }
    signal?.throwIfAborted();
    try {
      return await current.run(
        batch,
        use,
        images.length ? [...images] : undefined,
        originals.length ? [...originals] : undefined,
        resources.length ? [...resources] : undefined,
      );
    } finally {
      // Detached promises may retain their async context after the callback.
      batch.live = false;
    }
  } finally {
    try {
      if (directoryKey(dir) !== identity) throw Error(invalid);
      await rm(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      throw Error('附件暂存目录未能完全清理，请检查临时目录。');
    }
  }
}

function matches(paths: string[], expected: string[]) {
  return paths.length === expected.length && expected.every((file, index) => paths[index] === file);
}

// The host knows the named member; the underlying vendor adapter sees only
// its provider after the configured member's model settings have been applied.
function batchFor(member: AgentId, opts: Paths, vendor = false) {
  const { images = [], referenceFiles = [] } = opts;
  if (!Array.isArray(images) || !Array.isArray(referenceFiles)) throw Error(invalid);
  const batch = current.getStore();
  // Keep legacy screenshots and creation paths outside the new attachment
  // callback. Inside it, replacing every image is still a selection change.
  if (
    !batch?.live &&
    !referenceFiles.length &&
    !images.some((path) => typeof path === 'string' && basename(dirname(path)).startsWith(prefix))
  ) return;
  if (
    !batch?.live ||
    batch.signal?.aborted ||
    (vendor ? providerId(batch.member) : batch.member) !== member ||
    (batch.resources.length > 0 && (opts.mode !== 'worker' || opts.isolatedMedia ||
      (opts.workerAccess !== 'auto' && opts.workerAccess !== 'full'))) ||
    !matches(images, batch.images) ||
    !matches(referenceFiles, batch.originals)
  ) throw Error(invalid);
  try {
    if (batch.stamp === fingerprint(batch.dir, [...images, ...referenceFiles, ...batch.resources])) return batch.dir;
  } catch { /* The files may have disappeared while the request was queued. */ }
  throw Error(invalid);
}

export function validSelection(member: AgentId, opts: Paths) {
  try {
    batchFor(member, opts);
    return true;
  } catch {
    return false;
  }
}

export function nativeInputs(provider: 'claude' | 'gemini', opts: Paths, prompt: string) {
  const batch = batchFor(provider, opts, true);
  const { images = [], referenceFiles = [] } = opts;
  const files = [...images, ...referenceFiles];
  const directories = new Set(files.map((file) => dirname(file)));
  if (batch) directories.add(batch);
  if (!files.length) return { suffix: '', directories };
  const tool = provider === 'claude' ? 'Read' : 'read_file';
  // Keep the original screenshot path handling. An attachment prompt already
  // includes the ordered temporaryPath entries, so avoid repeating them.
  const paths = batch && files.every((file) => prompt.includes(file) || prompt.includes(JSON.stringify(file)))
    ? [] : files;
  const label = batch ? '附件' : '图片';
  const hint = `本轮${label}请逐一用 ${tool} 读取，若不可用请明确说明，不得虚构内容。`;
  return { suffix: ['', hint, ...paths].join('\n'), directories };
}

export async function runWithReferences(
  provider: 'claude' | 'gemini' | 'codex' | 'dsh',
  opts: AgentRunOptions,
  run: (options: AgentRunOptions) => Promise<AgentRunResult>,
): Promise<AgentRunResult> {
  let dir: string | undefined;
  try {
    dir = batchFor(provider, opts, true);
    if (dir && opts.signal?.aborted) throw Error(invalid);
  } catch {
    return { ok: false, dispatched: false, text: '', stdout: '', stderr: '', exitCode: null, durationMs: 0, error: invalid };
  }
  if (!dir) return run(opts);
  const send = opts.onOutput;
  const images = opts.images && [...opts.images];
  const referenceFiles = opts.referenceFiles && [...opts.referenceFiles];
  const temporary = [...(images ?? []), ...(referenceFiles ?? []), ...(current.getStore()?.resources ?? []), dir];
  const result = await run({
    ...opts,
    images,
    referenceFiles,
    // The CLI can echo tool paths in partial chunks. Emit only the already
    // classified tool activity, never raw stdout/stderr from attachment turns.
    onOutput: send && ((chunk, stream, tool) => {
      if (tool) send(chunk, stream, tool);
    }),
  });
  const clean = (text: string) => {
    for (const path of temporary) {
      text = text.replaceAll(path, '[本轮附件]').replaceAll(JSON.stringify(path).slice(1, -1), '[本轮附件]');
    }
    return text;
  };
  return {
    ...result,
    stdout: '',
    stderr: '',
    text: clean(result.text),
    error: result.error && clean(result.error),
    structured: result.structured === undefined ? undefined : JSON.parse(clean(JSON.stringify(result.structured))),
  };
}
