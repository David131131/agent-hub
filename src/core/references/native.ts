import { lstatSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { inputKind, type Upload } from '../mediaTypes.js';
import { providerId, type AgentId } from '../registry.js';
import type { AgentRunOptions, AgentRunResult } from '../types.js';

const prefix = 'agent-hub-references-';
const invalid = '本轮附件已失效、改变或与成员不匹配，未发送请求。';
type Paths = Pick<AgentRunOptions, 'images' | 'referenceFiles'>;
interface Batch {
  member: AgentId;
  signal?: AbortSignal;
  images: string[];
  originals: string[];
  stamp: string;
}

// A path or a matching prefix alone must never authorize --add-dir.
const active = new Map<string, Batch>();

function fingerprint(dir: string, files: string[]) {
  if (readdirSync(dir).length !== files.length) throw Error(invalid);
  return [dir, ...files].map((path) => {
    const s = lstatSync(path, { bigint: true });
    if (path === dir ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n) throw Error(invalid);
    return [s.dev, s.ino, s.size, s.mode, s.mtimeNs, s.ctimeNs].join(':');
  }).join('|');
}

export async function withNativeFiles<T>(
  member: AgentId,
  files: Upload[],
  signal: AbortSignal | undefined,
  use: (images?: string[], originals?: string[]) => Promise<T>,
): Promise<T> {
  const root = tmpdir();
  if (!isAbsolute(root) || /[\0\r\n]/.test(root)) throw Error('附件暂存目录不可用。');
  const dir = await mkdtemp(join(root, prefix)).catch(() => { throw Error('无法创建附件暂存目录。'); });
  try {
    const images: string[] = [], originals: string[] = [];
    try {
      for (const [index, file] of files.entries()) {
        signal?.throwIfAborted();
        const path = join(dir, `input-${index + 1}${extname(file.name).toLowerCase()}`);
        await writeFile(path, file.bytes, { mode: 0o600, flag: 'wx', signal });
        (inputKind(file.name) === 'image' ? images : originals).push(path);
      }
      active.set(dir, { member, signal, images, originals, stamp: fingerprint(dir, [...images, ...originals]) });
    } catch {
      signal?.throwIfAborted();
      throw Error('无法准备附件，请重新选择。');
    }
    signal?.throwIfAborted();
    return await use(images.length ? [...images] : undefined, originals.length ? [...originals] : undefined);
  } finally {
    active.delete(dir);
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {
      throw Error('附件暂存目录未能完全清理，请检查临时目录权限。');
    });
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
  const first = referenceFiles.length ? referenceFiles[0] :
    images.find((file) => typeof file === 'string' && basename(dirname(file)).startsWith(prefix));
  if (first === undefined && !referenceFiles.length) return; // Existing screenshot and creation paths.
  if (typeof first !== 'string') throw Error(invalid);
  try {
    const dir = dirname(first);
    const batch = active.get(dir);
    if (batch && !batch.signal?.aborted && (vendor ? providerId(batch.member) : batch.member) === member &&
        matches(images, batch.images) && matches(referenceFiles, batch.originals) &&
        batch.stamp === fingerprint(dir, [...images, ...referenceFiles])) return dir;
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
  provider: 'claude' | 'gemini' | 'codex',
  opts: AgentRunOptions,
  run: (options: AgentRunOptions) => Promise<AgentRunResult>,
): Promise<AgentRunResult> {
  let dir: string | undefined;
  try {
    dir = batchFor(provider, opts, true);
  } catch {
    return { ok: false, dispatched: false, text: '', stdout: '', stderr: '', exitCode: null, durationMs: 0, error: invalid };
  }
  if (!dir) return run(opts);
  const send = opts.onOutput;
  const result = await run({
    ...opts,
    images: opts.images && [...opts.images],
    referenceFiles: opts.referenceFiles && [...opts.referenceFiles],
    // The CLI can echo tool paths in partial chunks. Emit only the already
    // classified tool activity, never raw stdout/stderr from attachment turns.
    onOutput: send && ((chunk, stream, tool) => { if (tool) send(chunk, stream, tool); }),
  });
  const temporary = [...(opts.images ?? []), ...(opts.referenceFiles ?? []), dir];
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
