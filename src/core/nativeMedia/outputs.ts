import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { imageFormat } from '../attachments.js';
import type { Upload } from '../mediaTypes.js';
import { completeImage, completeNativeImage } from './images.js';
import type { Receipts } from './receipts.js';

const invalid = () => Error('输出身份无法核实。');
const copied = () => Error('仅复制了参考图。');
const stamp = (info: BigIntStats) => [info.dev, info.ino, info.birthtimeNs].join(':');
const version = (info: BigIntStats) => [stamp(info), info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':');
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function info(path: string) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw invalid();
  }
}

async function folder(path: string, since: number) {
  const stat = await info(path);
  if (!stat) return;
  if (!stat.isDirectory() || (since && Number(stat.birthtimeMs) < since) || await realpath(path) !== path)
    throw invalid();
  return stamp(stat);
}

// No globbing in account storage. Enumerate at most one *new* session,
// stopping at ambiguity. Never inspect pre-existing or neighbouring jobs.
async function uniqueName(path: string) {
  const dir = await opendir(path);
  let file: string | undefined, seen = 0;
  for await (const entry of dir) {
    if (++seen > 128) throw invalid();
    if (!/\.(png|jpe?g|webp)$/i.test(entry.name)) continue;
    if (file || !entry.isFile()) throw invalid();
    file = entry.name;
  }
  return file;
}

async function readImage(path: string, since: number) {
  const initial = await info(path);
  if (!initial) return;
  if (!initial.isFile() || initial.nlink !== 1n || initial.size <= 0n || initial.size > 32n * 1024n * 1024n ||
      Number(initial.birthtimeMs) < since || (await realpath(path)) !== path) throw invalid();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  const key = version(initial);
  try {
    const check = async () => {
      const current = await file.stat({ bigint: true });
      if (!current.isFile() || current.nlink !== 1n || version(current) !== key) throw invalid();
    };
    await check();
    const bytes = Buffer.alloc(Number(initial.size));
    if ((await file.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) throw invalid();
    await check();
    if (version(await lstat(path, { bigint: true })) !== key || (await realpath(path)) !== path) throw invalid();
    return { bytes, key, hash: digest(bytes) };
  } finally {
    await file.close();
  }
}

export type Evidence = 'workspace' | 'tool';
export type Output = { bytes: Buffer; key: string; evidence: Evidence };

export class Outputs {
  private readonly inputs: Set<string>;
  private sessionKey?: string;
  private original?: string;
  private readonly created = Date.now();
  private current = '';

  constructor(private readonly cwd: string, inputs: Upload[], readonly receipt: Receipts) {
    this.inputs = new Set(inputs.map(f => digest(f.bytes)));
  }

  async prepare() {
    // /var on macOS can itself be a symlink. Pin the private directory
    // before launching a CLI and check both its original and resolved path.
    this.current = await realpath(this.cwd);
    const original = await info(this.cwd);
    if (!original?.isDirectory()) throw invalid();
    this.original = stamp(original);
    if (await info(join(this.current, 'result.png'))) throw invalid();
  }

  private async checkFolder() {
    const current = await info(this.cwd);
    if (!current?.isDirectory() || stamp(current) !== this.original ||
        (await folder(this.current, 0)) !== this.original) throw invalid();
  }

  private async fromTool(since: number) {
    const { root, artist, nonce, session, codexFile } = this.receipt;
    if (!session || (artist === 'codex' && !codexFile)) return;
    if (!isAbsolute(root)) throw invalid();
    const dir = join(root, session);
    const key = await folder(dir, since);
    if (!key) return;
    if (this.sessionKey && this.sessionKey !== key) throw invalid();
    this.sessionKey = key;
    const name = await uniqueName(dir);
    if (!name) return;
    if (artist === 'codex') {
      if (name !== codexFile) throw invalid();
    } else {
      const match = /^([a-z0-9]+)_(\d{13})\.(png|jpe?g|webp)$/.exec(name);
      if (!match || match[1] !== nonce || Number(match[2]) < since || Number(match[2]) > Date.now() + 1000)
        throw invalid();
    }
    const output = await readImage(join(dir, name), since);
    if (!output) return;
    const ext = name.slice(name.lastIndexOf('.') + 1);
    if (imageFormat(output.bytes) !== (ext === 'jpeg' ? 'jpg' : ext)) throw invalid();
    if (artist === 'gemini') {
      const mirror = join(dir, '.tempmediaStorage');
      const storage = await folder(mirror, since);
      if (!storage) return;
      const copy = await readImage(join(mirror, 'media_' + output.hash.slice(0, 32) + '.' + ext), since);
      if (!copy) return;
      if (!copy.bytes.equals(output.bytes) || (await folder(mirror, since)) !== storage) throw invalid();
      output.key += ':' + storage + ':' + copy.key;
    }
    if ((await folder(dir, since)) !== key || (await uniqueName(dir)) !== name) throw invalid();
    return output;
  }

  async snapshot(started: number, legacy = false, pinned?: Evidence): Promise<Output | undefined> {
    await this.checkFolder();
    const since = started || this.created;
    const direct = await readImage(join(this.current, 'result.png'), since);
    const tool = started ? await this.fromTool(since) : undefined;
    await this.checkFolder();
    if (tool && direct && tool.hash !== direct.hash) throw invalid();
    // An identical copy may arrive after a stable file was observed.
    // Keep checking the pinned file instead of switching identities.
    const image = pinned === 'workspace' ? direct : tool ?? direct;
    if (!image) return;
    if (this.inputs.has(image.hash)) throw copied();
    const ext = imageFormat(image.bytes);
    if (!ext || !(legacy ? completeImage(image.bytes, ext) : completeNativeImage(image.bytes))) throw invalid();
    return { bytes: image.bytes, key: image.key + ':' + image.hash, evidence: image === tool ? 'tool' : 'workspace' };
  }
}
