import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalPath } from './windowsPaths.js';

// Never write a marker into user projects. Include creation time because a removed
// directory's inode can be reused, and resolve aliases before looking up user data.
export function projectIdentity(dir: string) {
  const root = canonicalPath(resolve(dir));
  const stat = statSync(root, { bigint: true });
  if (!stat.isDirectory()) throw new Error('请选择项目文件夹。');
  const key = createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .update('\0' + stat.dev + '\0' + stat.ino + '\0' + stat.birthtimeNs)
    .digest('hex');
  return { key, created: stat.birthtimeNs };
}

export function projectKey(dir: string) {
  return projectIdentity(dir).key;
}

export type ProjectIdentity = ReturnType<typeof projectIdentity>;

// Path-only records predate folder keys. Allow them only when timestamps
// establish that this directory already existed when the plan was recorded.
export function matchesRunProject(current: ProjectIdentity, planFile: string, key: unknown) {
  if (key !== undefined) return key === current.key;
  const plan = statSync(planFile, { bigint: true });
  return current.created > 0n && plan.birthtimeNs >= current.created && plan.mtimeNs >= current.created;
}

export function assertRunProject(dir: string, planFile: string, key: unknown) {
  const current = projectIdentity(dir);
  if (!matchesRunProject(current, planFile, key)) throw new Error('项目目录已改变，已保留原运行记录。');
  return current.key;
}

export function assertProject(dir: string, key: string) {
  if (projectKey(dir) !== key) throw new Error('项目目录已改变，请重新打开项目。');
}
