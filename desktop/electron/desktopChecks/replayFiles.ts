import { constants } from 'node:fs';
import * as nativeFs from 'node:fs/promises';
import { createRequire } from 'node:module';

export const fs: typeof nativeFs = process.versions.electron
  ? createRequire(import.meta.url)('original-fs').promises
  : nativeFs;

export type ReplayCode = 'dependency' | 'launch' | 'window' | 'cancelled' | 'stale';
export class ReplayFailure extends Error {
  constructor(
    public readonly code: ReplayCode,
    message: string,
  ) {
    super(message);
  }
}
export const stale = () => new ReplayFailure('stale', '复验项目、候选或运行依赖已变化，请重新确认。');
export function unsupported(message: string): never {
  throw new ReplayFailure('dependency', message);
}

export type Manifest = Record<string, unknown>;
export function object(value: unknown): Manifest {
  if (!value || Array.isArray(value) || typeof value !== 'object')
    unsupported('依赖清单格式无效，请检查 package.json 和锁文件。');
  return value as Manifest;
}
export function parseManifest(data: Buffer): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    unsupported('无法解析依赖清单，请检查 package.json 和锁文件。');
  }
  return object(value);
}

// Read the physical file even under Electron. A link or a file replaced while
// reading is never accepted as the version inspected before consent.
export async function physical(path: string, limit = 512 * 1024) {
  if ((await fs.realpath(path)) !== path) unsupported('发现链接或非标准安装路径，请改用本机普通文件。');
  const before = await fs.lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) unsupported('复验只支持普通文件，不支持链接。');
  if (before.size > BigInt(limit))
    unsupported('单个文件超过复验上限（' + Math.ceil(limit / 1024) + ' KiB），请使用精简的构建结果。');
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const data = Buffer.alloc(Number(before.size));
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    const after = await handle.stat({ bigint: true });
    if (
      bytesRead !== data.length ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.ctimeNs !== before.ctimeNs ||
      after.size !== before.size ||
      after.nlink !== 1n ||
      (await fs.realpath(path)) !== path
    )
      throw stale();
    return { data, stamp: [before.dev, before.ino, before.ctimeNs].join(':') };
  } finally {
    await handle.close();
  }
}
