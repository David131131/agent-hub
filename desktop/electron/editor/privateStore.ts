// Private, bounded local storage. The application always derives the path,
// checks directory ownership, and never follows links or replaces a hard link.
import {
  lstatSync,
  openSync,
  fstatSync,
  readSync,
  constants,
  closeSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  opendirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalPath } from '../../../src/core/windowsPaths.js';

export class PrivateStore {
  readonly dir: string;
  constructor(home: string) {
    this.dir = join(home, 'editor-local-v1');
  }
  private guard(create = false) {
    if (!this.dir || this.dir !== resolve(this.dir)) throw Error();
    const before = lstatSync(this.dir, { throwIfNoEntry: false });
    if (!before && create) mkdirSync(this.dir, { mode: 0o700 });
    const now = lstatSync(this.dir, { throwIfNoEntry: false });
    if (!now) return false;
    if (
      !now.isDirectory() ||
      canonicalPath(this.dir) !== this.dir ||
      (process.platform !== 'win32' && ((now.mode & 0o077) !== 0 || now.uid !== process.getuid?.()))
    )
      throw Error();
    return true;
  }
  private local(name: string) {
    if (!/^(?:preferences\.json|[a-f0-9]{64}\.[a-f0-9-]{36}\.edit|[a-f0-9-]{36}\.partial)$/.test(name)) throw Error();
    return join(this.dir, name);
  }
  private inspect(name: string) {
    const s = lstatSync(this.local(name), { throwIfNoEntry: false });
    if (!s) return;
    if (
      !s.isFile() ||
      s.nlink !== 1 ||
      (process.platform !== 'win32' && ((s.mode & 0o077) !== 0 || s.uid !== process.getuid?.()))
    )
      throw Error();
    return s;
  }
  items() {
    if (!this.guard()) return [];
    const items: { name: string; at: number; size: number }[] = [];
    const stream = opendirSync(this.dir);
    try {
      for (let e, count = 0; (e = stream.readSync());) {
        if (++count > 512) throw Error();
        if (!/^(?:[a-f0-9]{64}\.[a-f0-9-]{36}\.edit|[a-f0-9-]{36}\.partial)$/.test(e.name)) continue;
        try {
          const s = this.inspect(e.name);
          if (s) items.push({ name: e.name, at: s.mtimeMs, size: s.size });
        } catch {
          /* Unrelated or replaced file. Never traverse it. */
        }
      }
    } finally {
      stream.closeSync();
    }
    return items;
  }
  read(name: string, maxSize: number): unknown {
    if (!this.guard()) return;
    const s = this.inspect(name);
    if (!s) return;
    if (s.size > maxSize) throw Error();
    const fd = openSync(
      this.local(name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const actual = fstatSync(fd);
      if (
        !actual.isFile() ||
        actual.dev !== s.dev ||
        actual.ino !== s.ino ||
        actual.ctimeMs !== s.ctimeMs ||
        actual.size !== s.size ||
        actual.nlink !== 1
      )
        throw Error();
      const bytes = Buffer.alloc(actual.size);
      if (readSync(fd, bytes, 0, bytes.length, 0) !== actual.size || fstatSync(fd).ctimeMs !== s.ctimeMs) throw Error();
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } finally {
      closeSync(fd);
    }
  }
  write(name: string, bytes: Buffer) {
    if (!this.guard(true)) throw Error();
    const part = randomUUID() + '.partial';
    const tmp = this.local(part);
    try {
      writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx', flush: true });
      if (!this.guard() || this.inspect(part)?.size !== bytes.length) throw Error();
      this.inspect(name);
      renameSync(tmp, this.local(name));
    } catch (e) {
      try {
        this.remove(part);
      } catch {
        /* expire after a crash */
      }
      throw e;
    }
  }
  remove(name: string) {
    if (this.guard() && this.inspect(name)) unlinkSync(this.local(name));
  }
}
