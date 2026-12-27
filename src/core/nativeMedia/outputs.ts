import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { uuid } from '../workSessions/native/codex.js';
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

// Inspect only the process-bound session or its explicitly linked image
// child, never account-wide or neighbouring jobs.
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

async function readSnapshot(path: string, since: number, maxBytes = 32 * 1024 * 1024) {
  const initial = await info(path);
  if (!initial) return;
  if (!initial.isFile() || initial.nlink !== 1n || initial.size <= 0n || initial.size > BigInt(maxBytes) ||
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

// agy 1.6.4 can delegate generate_image to its own image-generator.
// The parent publishes a tiny manifest for this exact image workspace.
// Only that fixed location is consulted; no transcripts or CLI logs.
async function imageChild(parent: string, workspace: string, since: number) {
  const meta = join(parent, '.system_generated');
  const links = join(meta, 'subagents');
  const metaKey = await folder(meta, since);
  if (!metaKey) return;
  const linksKey = await folder(links, since);
  if (!linksKey) return;
  let id: string | undefined;
  for await (const item of await opendir(links)) {
    const candidate = item.name.slice(0, -5);
    if (id || !item.isFile() || !item.name.endsWith('.json') || !uuid(candidate)) throw invalid();
    id = candidate;
  }
  if (!id) return;
  const raw = await readSnapshot(join(links, id + '.json'), since, 16384);
  if (!raw) throw invalid();
  const manifest = JSON.parse(raw.bytes.toString('utf8'));
  if (manifest?.conversationId !== id || manifest?.subagentDescriptor?.typeName !== 'image-generator' ||
      !Number.isSafeInteger(manifest.spawnStepIndex) || manifest.spawnStepIndex < 0 ||
      !Array.isArray(manifest.workspaceUris) || manifest.workspaceUris.length !== 1 ||
      manifest.workspaceUris[0] !== pathToFileURL(workspace).href ||
      await folder(links, since) !== linksKey || await folder(meta, since) !== metaKey) throw invalid();
  // The state field can legitimately change as the child exits.
  return {id, key:[id, metaKey, linksKey, manifest.spawnStepIndex].join(':')};
}

// Some versions write the new raster to the parent's directory, but
// only materialize a digest copy when another model reads it. Check
// the image-generator's *own* tool completion for this exact parent
// file. Never follow a path from tool output or parse its transcript.
async function generatorStep(child: string, expected: string, since: number) {
  const meta = join(child, '.system_generated');
  const steps = join(meta, 'steps');
  const metaKey = await folder(meta, since);
  if (!metaKey) return;
  const stepsKey = await folder(steps, since);
  if (!stepsKey) return;
  let found: string | undefined, count = 0;
  for await (const entry of await opendir(steps)) {
    if (++count > 32) throw invalid();
    if (!/^(?:0|[1-9]\d{0,5})$/.test(entry.name)) continue;
    const dir = join(steps, entry.name);
    const key = await folder(dir, since);
    if (!key) continue;
    const file = join(dir, 'output.txt');
    if ((await info(file))?.size ?? 0n) {
      const report = await readSnapshot(file, since, 4096);
      if (!report) continue;
      const lines = report.bytes.toString('utf8').trimEnd().split(/\r?\n/);
      // agy 1.6.4 writes either the receipt alone or a timing line followed by it.
      // Only the timing line is optional, never the exact parent file identity.
      if (lines.length === 2 && /^Duration: (?:\d{1,3}m)?\d{1,3}(?:\.\d{1,9})?s$/.test(lines[0])) lines.shift();
      if (lines.length !== 1 || lines[0] !== 'Generated image is saved at ' + expected + '.') continue;
      if (found || await folder(dir, since) !== key) throw invalid();
      found = [key, report.key, report.hash].join(':');
    }
  }
  if (await folder(meta, since) !== metaKey || await folder(steps, since) !== stepsKey) throw invalid();
  return found && [metaKey, stepsKey, found].join(':');
}

export type Evidence = 'workspace' | 'tool';
export type Output = { bytes: Buffer; key: string; evidence: Evidence };

export class Outputs {
  private readonly inputs: Set<string>;
  private sessionKey?: string;
  private child?: string;
  private childKey?: string;
  private original?: string;
  private readonly created = Date.now();
  private current = '';

  constructor(private readonly cwd: string, inputs: Upload[], readonly receipt: Receipts) {
    this.inputs = new Set(inputs.map(f => digest(f.bytes)));
  }

  get delegated() {
    return this.child !== undefined;
  }

  async prepare() {
    // /var on macOS can itself be a symlink. Pin the private directory
    // before launching a CLI and check both its original and resolved path.
    this.current = await realpath(this.cwd);
    this.receipt.expectFolder(this.cwd, this.current);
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
    const { root, artist, session, codexFile } = this.receipt;
    if (!session || (artist === 'codex' && !codexFile)) return;
    if (!isAbsolute(root)) throw invalid();
    const dir = join(root, session);
    const key = await folder(dir, since);
    if (!key) return;
    if (this.sessionKey && this.sessionKey !== key) throw invalid();
    this.sessionKey = key;
    if (artist !== 'gemini') return this.sessionImage(dir, since, key);
    const link = await imageChild(dir, this.current, since);
    if (this.child && this.child !== link?.key) throw invalid();
    if (!link) return this.sessionImage(dir, since, key);
    this.child = link.key;
    const child = join(root, link.id);
    if (child === dir) throw invalid();
    const childKey = await folder(child, since);
    if (this.childKey && this.childKey !== childKey) throw invalid();
    if (!childKey) return;
    this.childKey = childKey;
    const parent = await this.sessionImage(dir, since, key, child);
    const generated = await this.sessionImage(child, since, childKey);
    if (link.key !== (await imageChild(dir, this.current, since))?.key ||
        await folder(dir, since) !== key || await folder(child, since) !== childKey ||
        (parent && generated && parent.hash !== generated.hash)) throw invalid();
    return generated ?? parent;
  }

  private async sessionImage(dir: string, since: number, key: string, child?: string) {
    const { artist, nonce, codexFile } = this.receipt;
    const name = await uniqueName(dir);
    if (!name) return;
    if (artist === 'codex') {
      if (name !== codexFile) throw invalid();
    } else {
      const match = /^([a-z0-9]+)_(\d{13})\.(png|jpe?g|webp)$/.exec(name);
      if (!match || match[1] !== nonce || Number(match[2]) < since || Number(match[2]) > Date.now() + 1000)
        throw invalid();
    }
    const output = await readSnapshot(join(dir, name), since);
    if (!output) return;
    const ext = name.slice(name.lastIndexOf('.') + 1);
    if (imageFormat(output.bytes) !== (ext === 'jpeg' ? 'jpg' : ext)) throw invalid();
    if (artist === 'gemini') {
      const mirror = join(dir, '.tempmediaStorage');
      const storage = await folder(mirror, since);
      const copy = storage && await readSnapshot(join(mirror, 'media_' + output.hash.slice(0, 32) + '.' + ext), since);
      if (copy && (!copy.bytes.equals(output.bytes) || (await folder(mirror, since)) !== storage)) throw invalid();
      const step = child && await generatorStep(child, join(dir, name), since);
      if (step) output.key += ':step:' + step;
      else if (copy) output.key += ':' + storage + ':' + copy.key;
      else return;
    }
    if ((await folder(dir, since)) !== key || (await uniqueName(dir)) !== name) throw invalid();
    return output;
  }

  async snapshot(started: number, legacy = false, pinned?: Evidence): Promise<Output | undefined> {
    await this.checkFolder();
    const since = started || this.created;
    const direct = await readSnapshot(join(this.current, 'result.png'), since);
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
