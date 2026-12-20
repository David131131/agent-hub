import { canonicalPath } from '../../src/core/windowsPaths.js';
import { statSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { expandHome, hubHome } from '../../src/core/config.js';

function directory(path: string) {
  const canonical = canonicalPath(path);
  if (
    !statSync(canonical).isDirectory() ||
    canonical
      .split(sep)
      .some((p) =>
        /\.(app|workflow|command|sh|scpt|pkg|bundle|action|plugin|prefPane|kext|systemextension|service|xpc|appex)$/i.test(
          p,
        ),
      )
  )
    throw new Error('仅可打开项目或运行文件夹。');
  return canonical;
}

export function safeDirectory(target: string, projects: readonly string[]) {
  if (typeof target !== 'string' || !target || target.includes('\0') || !isAbsolute(expandHome(target)))
    throw new Error('无效的文件夹路径。');
  const path = resolve(expandHome(target));
  const real = directory(path);
  for (const project of projects) {
    if (resolve(project) === path && directory(project) === real) return real;
  }
  for (const sub of ['worktrees', 'runs']) {
    const root = join(hubHome(), sub);
    if (path !== root && !path.startsWith(root + sep)) continue;
    const base = join(canonicalPath(hubHome()), sub);
    if (real === base || real.startsWith(base + sep)) return real;
  }
  throw new Error('不能打开项目和运行目录以外的路径。');
}

export async function openDirectory(target: string, projects: readonly string[], open: (p: string) => Promise<string>) {
  const err = await open(safeDirectory(target, projects));
  if (err) throw new Error('打开文件夹失败，' + err);
}
