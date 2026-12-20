import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalPath } from './windowsPaths.js';

// Never write a marker into user projects. Include creation time because a removed
// directory's inode can be reused, and resolve aliases before looking up user data.
export function projectKey(dir: string) {
  const root = canonicalPath(resolve(dir));
  const stat = statSync(root, { bigint: true });
  if (!stat.isDirectory()) throw new Error('请选择项目文件夹。');
  return createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .update('\0' + stat.dev + '\0' + stat.ino + '\0' + stat.birthtimeNs)
    .digest('hex');
}

export function assertProject(dir: string, key: string) {
  if (projectKey(dir) !== key) throw new Error('项目目录已改变，请重新打开项目。');
}
