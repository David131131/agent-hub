import { constants } from 'node:fs';
import { access, lstat, opendir, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

const windows = process.platform === 'win32';
const broken = '项目虚拟环境不完整或含不安全的链接。请检查 Python 3 解释器和 pyvenv.cfg 后重新检测。';
const missing = '未找到 Python 3。请在项目中准备 .venv 或检查系统 Python 3 后重新检测。';

export interface PythonEnvironment {
  executable: string;
  label: string;
  packages: Map<string, string>;
  stamp: string;
  unavailable?: string;
}

// Metadata only. Do not run "python --version", pip, .pth files or project startup hooks.
export async function stamp(path: string) {
  const stat = await lstat(path, { bigint: true });
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

async function interpreter(root: string, path: string, venv = false) {
  const resolved = await realpath(path);
  if (!/^python(?:3(?:\.\d{1,2}t?)?)?(?:\.exe)?$/i.test(basename(resolved))) return;
  if (inside(root, resolved) && (!venv || dirname(resolved) !== dirname(path))) return;
  if (!windows && !/^python3/.test(basename(resolved)) && !(venv && dirname(resolved) === dirname(path))) return;
  if (windows && /[\\/]WindowsApps[\\/]/i.test(resolved)) return;
  if (!(await lstat(resolved)).isFile()) return;
  await access(resolved, constants.X_OK);
  // Resolving a venv symlink for spawn would silently bypass its pyvenv.cfg.
  const executable = venv ? path : resolved;
  return { executable, resolved, stamp: [path, resolved, await stamp(path), await stamp(resolved)].join('|') };
}

async function siteDirectories(prefix: string, resolved: string, venv: boolean) {
  if (windows) return [join(prefix, 'Lib', 'site-packages')];
  const version = /^python(3\.\d{1,2}t?)$/.exec(basename(resolved))?.[1];
  const sites: string[] = [];
  if (!venv) sites.push(join(prefix, 'lib/python3/dist-packages'));
  const lib = join(prefix, 'lib');
  if (await realpath(lib).catch(() => '') !== lib) return sites;
  if (version) return [...sites, join(lib, 'python' + version, 'site-packages')];
  const folder = await opendir(lib).catch(() => null);
  if (!folder) return sites;
  let visited = 0;
  for await (const item of folder) {
    if (++visited > 512) break;
    if (!item.isDirectory() || !/^python3\.\d{1,2}t?$/.test(item.name)) continue;
    sites.push(join(lib, item.name, 'site-packages'));
  }
  return sites.sort();
}

async function packages(prefix: string, resolved: string, venv: boolean, needed: string[]) {
  const found = new Map<string, string>();
  if (!needed.length) return found;
  const sites = await siteDirectories(prefix, resolved, venv);
  for (const site of sites) {
    if (await realpath(site).catch(() => '') !== site) continue;
    for (const name of needed) {
      if (found.has(name)) continue;
      const init = join(site, name, '__init__.py');
      const main = join(site, name, '__main__.py');
      if (await realpath(init).catch(() => '') !== init || !(await lstat(init)).isFile()) continue;
      const entry = await realpath(main).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (entry && entry !== main) continue;
      found.set(name, [init, await stamp(init), entry && await stamp(main)].join('|'));
    }
  }
  return found;
}

export async function environment(root: string, needed: string[]): Promise<PythonEnvironment> {
  const unavailable = (reason: string, label: string) => ({
    executable: '', label, packages: new Map<string, string>(), stamp: '', unavailable: reason,
  });
  for (const label of ['.venv', 'venv']) {
    const dir = join(root, label);
    try {
      await lstat(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return unavailable(broken, label);
    }
    const bin = join(dir, windows ? 'Scripts' : 'bin');
    const cfg = join(dir, 'pyvenv.cfg');
    if (await realpath(bin).catch(() => '') !== bin || await realpath(cfg).catch(() => '') !== cfg ||
        !(await lstat(cfg)).isFile()) return unavailable(broken, label);
    for (const name of windows ? ['python.exe'] : ['python', 'python3']) {
      const py = await interpreter(root, join(bin, name), true).catch(() => undefined);
      if (!py) continue;
      return {
        label, executable: py.executable, stamp: py.stamp + '|' + await stamp(cfg),
        packages: await packages(dir, py.resolved, true, needed),
      };
    }
    return unavailable(broken, label);
  }

  const dirs = new Set((process.env.PATH ?? '').split(delimiter).filter(isAbsolute));
  for (const dir of dirs) {
    if (inside(root, dir)) continue;
    for (const name of windows ? ['python.exe', 'python3.exe'] : ['python3', 'python']) {
      const py = await interpreter(root, join(dir, name)).catch(() => undefined);
      if (!py) continue;
      const prefix = windows ? dirname(py.resolved) : dirname(dirname(py.resolved));
      return {
        label: '系统 Python 3', executable: py.executable, stamp: py.stamp,
        packages: await packages(prefix, py.resolved, false, needed),
      };
    }
  }
  return unavailable(missing, 'Python 3');
}
