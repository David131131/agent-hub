import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync,
  writeFileSync, type BigIntStats,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { expandHome, hubHome } from '../../../src/core/config.js';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { canonicalPath } from '../../../src/core/windowsPaths.js';
import { workspacePaths } from '../workspaces.js';

export const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export class ReferenceError extends Error {}
export const changed = () => new ReferenceError('素材或所属项目已变化，请刷新后重新选择。');

const inspect = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = (s: BigIntStats) => [s.dev, s.ino, s.birthtimeNs].join(':');
const stamp = (s: BigIntStats) => [identity(s), s.size, s.ctimeNs, s.mtimeNs, s.nlink, s.mode].join(':');

export interface FileInfo {
  path: string;
  parent: string;
  stamp: string;
  size: number;
  created: number;
}

/** Only names constructed from checked IDs are passed in. A directory changing
 * its other children must not invalidate a pin, but replacing that directory must. */
export class Files {
  readonly paths;
  readonly library;
  readonly index;
  private readonly home = resolve(hubHome());
  private readonly project;

  constructor(dir: string, readonly key: string) {
    this.project = expandHome(dir);
    this.check();
    this.paths = workspacePaths(this.project);
    if (resolve(this.paths.media) !== join(this.home, 'workspaces', key + '.media')) throw changed();
    this.library = join(this.paths.media, 'references');
    this.index = join(this.library, 'index.json');
  }

  check() {
    if (!/^[a-f0-9]{64}$/.test(this.key) || resolve(hubHome()) !== this.home) throw changed();
    try {
      assertProject(this.project, this.key);
    } catch {
      throw changed();
    }
  }

  directory(path: string, create = false) {
    const rel = relative(this.home, path);
    if (isAbsolute(rel) || rel.split(sep)[0] !== 'workspaces') throw changed();
    if (create && !inspect(this.home)) mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const root = inspect(this.home);
    if (!root) return;
    if (!root.isDirectory()) throw changed();
    let full = canonicalPath(this.home);
    const ids = [identity(root)];
    for (const component of rel.split(sep)) {
      full = join(full, component);
      if (create && !inspect(full)) mkdirSync(full, { mode: 0o700 });
      const info = inspect(full);
      if (!info) return;
      if (!info.isDirectory() || info.dev !== root.dev || canonicalPath(full) !== full) throw changed();
      ids.push(identity(info));
    }
    return { full, id: ids.join('/'), dev: root.dev };
  }

  info(path: string): FileInfo | undefined {
    const parent = this.directory(dirname(path));
    if (!parent) return;
    const s = inspect(path);
    if (!s) return;
    if (!s.isFile() || s.dev !== parent.dev || s.nlink !== 1n ||
        canonicalPath(path) !== join(parent.full, basename(path))) throw changed();
    return { path, parent: parent.id, stamp: stamp(s), size: Number(s.size), created: Number(s.birthtimeMs || s.mtimeMs) };
  }

  verify(path: string, previous?: FileInfo) {
    const now = this.info(path);
    if (now?.parent !== previous?.parent || now?.stamp !== previous?.stamp) throw changed();
  }

  async read(file: FileInfo, max: number) {
    if (file.size <= 0 || file.size > max) throw changed();
    const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      if (stamp(await handle.stat({ bigint: true })) !== file.stamp) throw changed();
      // Don't let an external writer enlarge the allocation or substitute a
      // link between lstat and open. Never expose a partially read buffer.
      const bytes = Buffer.alloc(file.size);
      for (let offset = 0; offset < bytes.length;) {
        const read = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!read.bytesRead) throw changed();
        offset += read.bytesRead;
      }
      if (stamp(await handle.stat({ bigint: true })) !== file.stamp) throw changed();
      return bytes;
    } finally {
      await handle.close();
      this.verify(file.path, file);
    }
  }

  // An exclusive name becomes visible to the library only when the index
  // commits. A failed write can remove only the file we actually created.
  create(path: string, bytes: Uint8Array): FileInfo {
    this.check();
    const parent = this.directory(this.library);
    if (!parent || dirname(path) !== this.library) throw changed();
    const fd = openSync(path, 'wx', 0o600);
    let id: string | undefined;
    try {
      try {
        id = identity(fstatSync(fd, { bigint: true }));
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const saved = this.info(path);
      if (!saved || saved.parent !== parent.id || saved.size !== bytes.byteLength ||
          identity(lstatSync(path, { bigint: true })) !== id) throw changed();
      return saved;
    } catch (error) {
      if (id && this.directory(this.library)?.id === parent.id) {
        const remaining = inspect(path);
        if (remaining?.isFile() && remaining.nlink === 1n && identity(remaining) === id) unlinkSync(path);
      }
      throw error;
    }
  }

  remove(file: FileInfo) {
    this.check();
    if (dirname(file.path) !== this.library) throw changed();
    this.verify(file.path, file);
    unlinkSync(file.path);
  }

  async publish(index: FileInfo | undefined, bytes: Buffer, validate: () => void) {
    const staged = this.create(join(this.library, randomUUID() + '.tmp'), bytes);
    try {
      if (!(await this.read(staged, bytes.length)).equals(bytes)) throw changed();
      this.check();
      validate();
      this.verify(this.index, index);
      this.verify(staged.path, staged);
      renameSync(staged.path, this.index);
    } catch (error) {
      this.remove(staged);
      throw error;
    }
  }
}
