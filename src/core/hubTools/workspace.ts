import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { projectKey } from '../projectIdentity.js';
import { canonicalPath } from '../windowsPaths.js';
import { blocked, conflict, relativeName, ToolError } from './safety.js';

const bytesMax = 1024 * 1024;
function identity(st: BigIntStats) {
  return [st.dev, st.ino, st.ctimeNs, st.mtimeNs, st.size, st.mode, st.nlink].join(':');
}
export function textOnly(s: string) {
  if (
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s) ||
    Buffer.byteLength(s) > bytesMax ||
    Buffer.from(s).toString('utf8') !== s
  )
    throw new ToolError('仅支持不超过 1 MiB 的 UTF-8 文本。');
}

// A project may be replaced while an approval dialog is open. Pin its identity,
// then walk every component, including directories and the final opened file.
export class Workspace {
  readonly root: string;
  private readonly key: string;
  private readonly device: bigint;
  private readonly seen = new Map<string, string>();
  constructor(
    private readonly cwd: string,
    readonly signal: AbortSignal,
  ) {
    if (!cwd || lstatSync(resolve(cwd)).isSymbolicLink()) throw blocked();
    this.root = canonicalPath(resolve(cwd));
    this.key = projectKey(this.root);
    this.device = lstatSync(this.root, { bigint: true }).dev;
  }

  guard() {
    this.signal.throwIfAborted();
    if (canonicalPath(resolve(this.cwd)) !== this.root || projectKey(this.root) !== this.key) throw conflict();
  }

  private walk(name: string, mkdir = false) {
    this.guard();
    let path = this.root;
    if (name === '.') return lstatSync(this.root, { bigint: true });
    const parts = name.split('/');
    for (const [index, part] of parts.entries()) {
      path = join(path, part);
      const parent = index < parts.length - 1;
      let st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!st && mkdir && parent) {
        mkdirSync(path, { mode: 0o755 });
        st = lstatSync(path, { bigint: true });
      }
      if (!st) return;
      if (
        st.dev !== this.device ||
        st.isSymbolicLink() ||
        canonicalPath(path) !== path ||
        (!st.isDirectory() && (parent || !st.isFile() || st.nlink !== 1n))
      )
        throw blocked();
      if (!parent) return st;
    }
  }

  info(name: string) {
    return this.walk(relativeName(name, true));
  }

  // Only runner paths chosen by local code can enter node_modules.
  runner(name: 'node_modules/vitest/vitest.mjs' | 'node_modules/typescript/bin/tsc' | 'node_modules/vite/bin/vite.js') {
    const stat = this.walk(name);
    if (!stat?.isFile()) throw new ToolError('项目缺少所需的本地依赖，不会自动安装。');
    return identity(stat);
  }

  read(name: string) {
    name = relativeName(name);
    const st = this.walk(name);
    if (!st?.isFile()) throw new ToolError('未找到文件，请先用 list_files 确认路径。');
    if (st.size > bytesMax) throw new ToolError('文件超过 1 MiB，请选择较小的文本文件。');
    const fd = openSync(
      join(this.root, name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stamp = identity(st);
      if (identity(fstatSync(fd, { bigint: true })) !== stamp) throw conflict();
      const bytes = Buffer.alloc(Number(st.size));
      for (let n = 0; n < bytes.length;) {
        const count = readSync(fd, bytes, n, bytes.length - n, n);
        if (!count) throw conflict();
        n += count;
      }
      const after = this.walk(name);
      if (!after || identity(after) !== stamp || identity(fstatSync(fd, { bigint: true })) !== stamp) throw conflict();
      if (!isUtf8(bytes)) throw new ToolError('不支持二进制文件或非 UTF-8 文本。');
      const text = bytes.toString('utf8');
      textOnly(text);
      return {
        text,
        stamp: stamp + ':' + createHash('sha256').update(bytes).digest('hex'),
        mode: Number(st.mode & 0o777n),
      };
    } finally {
      closeSync(fd);
    }
  }

  remember(name: string, stamp: string) {
    if (this.seen.size >= 128) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(name, stamp);
  }

  create(name: string, content: string) {
    textOnly(content);
    name = relativeName(name);
    if (this.walk(name, true)) throw new ToolError('文件已存在，未覆盖。请先读取，再用 edit_file。');
    this.commit(name, content);
  }

  edit(name: string, oldText: string, newText: string) {
    name = relativeName(name);
    const expected = this.seen.get(name);
    if (!expected) throw new ToolError('请在本会话先用 read_file 读取该文件。');
    const file = this.read(name);
    if (expected !== file.stamp) throw conflict();
    if ((file.mode & 0o222) === 0) throw new ToolError('目标文件只读，未修改权限或内容。');
    if (file.text.includes('\r\n') && !/(^|[^\r])\n/.test(file.text)) {
      oldText = oldText.replace(/\r?\n/g, '\r\n');
      newText = newText.replace(/\r?\n/g, '\r\n');
    }
    const index = file.text.indexOf(oldText);
    if (index < 0) throw new ToolError('未找到原文，请核对空白和换行，或重新读取文件。');
    if (index !== file.text.lastIndexOf(oldText)) throw new ToolError('原文出现多次，请增加上下文使其唯一。');
    if (oldText === newText) throw new ToolError('新旧内容相同，无需修改。');
    const next = file.text.slice(0, index) + newText + file.text.slice(index + oldText.length);
    if (!next.trim()) throw new ToolError('不允许通过编辑清空文件。');
    textOnly(next);
    this.commit(name, next, file);
  }

  // Do not yield between the last conflict check and publication. For creation,
  // link() provides no-replace semantics even when another process wins the race.
  private commit(name: string, content: string, previous?: { stamp: string; mode: number }) {
    const path = join(this.root, name);
    const tmp = join(dirname(path), '.hub-' + randomUUID() + '.tmp');
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, content, 'utf8');
        if (previous && process.platform !== 'win32') fchmodSync(fd, previous.mode);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (previous) {
        if (this.read(name).stamp !== previous.stamp) throw conflict();
        this.signal.throwIfAborted();
        renameSync(tmp, path);
      } else {
        if (this.walk(name)) throw conflict();
        this.signal.throwIfAborted();
        linkSync(tmp, path);
      }
    } finally {
      try {
        unlinkSync(tmp);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    // The next edit must be based on a new observation, never a guessed post-write state.
    this.seen.delete(name);
  }
}
