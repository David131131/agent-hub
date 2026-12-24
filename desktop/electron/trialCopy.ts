import { distributionFile, type Distribution } from './desktopChecks/distribution.js';
import { constants } from 'node:fs';
import * as nativeFs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';

// Treat default_app.asar as a physical file under Electron too.
const fs: typeof nativeFs = process.versions.electron
  ? createRequire(import.meta.url)('original-fs').promises
  : nativeFs;
const { chmod, copyFile, lstat, mkdir, mkdtemp, opendir, realpath, rm } = fs;

// Rebuild only the known relative links in a macOS Electron distribution.
// Neither follow source links while copying nor trust an arbitrary link target.
async function restoreFrameworkLinks(source: string, copy: string, signal: AbortSignal) {
  const frameworks = 'node_modules/electron/dist/Electron.app/Contents/Frameworks';
  for (const name of ['Electron Framework', 'Mantle', 'ReactiveObjC', 'Squirrel']) {
    const dir = join(frameworks, name + '.framework');
    const links = ['Versions/Current', name, 'Resources', 'Helpers', 'Libraries'];
    for (const link of links) {
      signal.throwIfAborted();
      const from = join(source, dir, link);
      const relative = link === 'Versions/Current' ? 'A' : 'Versions/Current/' + link;
      const location = join(copy, dir, link);
      const expected = join(copy, dir, 'Versions/A', link === 'Versions/Current' ? '' : link);
      try {
        if ((await fs.readlink(from)) !== relative) continue;
        if ((await realpath(expected)) !== expected) continue;
        if ((await realpath(from)) !== join(source, dir, 'Versions/A', link === 'Versions/Current' ? '' : link))
          continue;
        await fs.symlink(relative, location);
      } catch (e) {
        if (!['ENOENT', 'EINVAL'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      }
    }
  }
}

// An approval can stay open indefinitely. Pin every file (including HTML,
// assets, libraries and framework links) and directory before displaying it.
// Read paths parent-first so a replaced ancestor fails before visiting children.
async function sealCopy(target: string, signal: AbortSignal) {
  const stamp = async (path: string) => {
    signal.throwIfAborted();
    const info = await lstat(path, { bigint: true });
    return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size, info.nlink, info.mode].join(':');
  };
  const stamps = new Map<string, string>();
  async function inspect(path: string, depth: number) {
    if (depth > 45 || stamps.size > 60100 || (await realpath(path)) !== path) throw Error('试运行副本目录已变化。');
    stamps.set(path, await stamp(path));
    for await (const entry of await opendir(path)) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await inspect(file, depth + 1);
      else stamps.set(file, await stamp(file));
    }
  }
  await inspect(target, 0);
  return async () => {
    for (const [path, before] of stamps) {
      if ((await stamp(path).catch(() => undefined)) !== before)
        throw Error('试运行副本在确认期间发生变化，请重新发起复验。');
    }
  };
}

// A preview server may generate configuration files, caches or databases even before
// it serves the first request. Never point it at a pending review checkout.
export async function trialCopy(
  source: string,
  signal: AbortSignal,
  electron = false,
  replay?: { installation: Distribution; tracked: Set<string> },
) {
  if (replay && (!electron || replay.installation.source !== source)) throw Error('复验副本来源不匹配。');
  const key = projectKey(source);
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'agent-hub-trial-'));
  const target = join(folder, 'project');
  const release = () => rm(folder, { recursive: true, force: true, maxRetries: 3 });
  let bytes = replay?.installation.dependencies?.bytes ?? 0,
    count = replay?.installation.dependencies?.entries ?? 0;
  async function visit(src: string, dest: string, depth: number, prefix = '', dependency = false) {
    signal.throwIfAborted();
    if (depth > 40 || (await realpath(src)) !== src) throw new Error('候选目录路径已改变或嵌套太深。');
    await mkdir(dest, { mode: 0o700 });
    for await (const entry of await opendir(src)) {
      signal.throwIfAborted();
      if (++count > 60000) throw new Error('候选版本文件过多，请先审阅后在项目中运行。');
      const name = entry.name;
      const path = prefix ? prefix + '/' + name : name;
      if (replay && !dependency && !replay.tracked.has(path)) continue;
      if (dependency) {
        if (entry.isDirectory()) {
          if (
            !/^(?:dist|dist\/(?:Electron\.app(?:\/Contents(?:\/(?:MacOS|Frameworks|Resources)(?:\/.*)?)?)?|resources|locales))$/.test(
              path,
            )
          )
            continue;
        } else if (!distributionFile(path)) continue;
      }
      if (
        /^(?:\.(?:git|env(?:\..*)?|npmrc|pypirc|netrc|cache|next|vite|agent-hub.*)|__pycache__|credentials?|secrets?|id_rsa|id_ed25519|id_ecdsa|id_dsa|auth\.json|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.git-credentials|\.yarnrc|\.pypirc|\.pgpass)(?:\..*)?$/i.test(
          name,
        ) ||
        /\.(?:pfx|key|pem|p12|kdbx|keystore|p8|der|crt|ovpn|mobileprovision|log|(?:sqlite3?|db)(?:-(?:wal|shm|journal))?)$/i.test(
          name,
        ) ||
        (/(?:^|[._-])(?:credentials?|passwords?|passwd|secrets?|private[-_]?key|api[-_]?keys?|service[-_]?account|cookies?|kubeconfig|dotenv|env)(?:[._-]|$)/i.test(
          name,
        ) &&
          !/\.(?:m?[jt]sx?|cjs|py)$/i.test(name))
      )
        continue;
      const from = join(src, name),
        to = join(dest, name);
      const st = await lstat(from);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await visit(from, to, depth + 1, path, dependency);
        continue;
      }
      if (!st.isFile() || st.nlink !== 1) continue;
      bytes += st.size;
      if (bytes > 1024 ** 3) throw new Error('候选版本超过 1 GB，请先审阅后在项目中运行。');
      if ((await realpath(from)) !== from) throw new Error('候选文件位置已变化。');
      await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      const now = await lstat(from);
      if (
        !now.isFile() ||
        now.ino !== st.ino ||
        now.dev !== st.dev ||
        now.ctimeMs !== st.ctimeMs ||
        (await realpath(from)) !== from
      )
        throw new Error('候选文件已变化，请刷新。');
      if (replay && !dependency) await replay.installation.verifyProjectFile?.(to, path);
      await chmod(to, st.mode & 0o111 ? 0o700 : 0o600);
    }
  }
  try {
    await visit(source, target, 0);
    if (replay) {
      const { installation } = replay;
      await installation.validate();
      signal.throwIfAborted();
      const modules = join(target, 'node_modules');
      await mkdir(modules, { mode: 0o700 });
      await visit(join(installation.project, 'node_modules', 'electron'), join(modules, 'electron'), 0, '', true);
      await installation.dependencies?.copy(target);
      await installation.validate();
    }
    if (electron && process.platform === 'darwin')
      await restoreFrameworkLinks(replay?.installation.project ?? source, target, signal);
    assertProject(source, key);
    signal.throwIfAborted();
    if (!replay) return { target, release };
    const checkFiles = await sealCopy(target, signal);
    const dependencies = replay.installation.dependencies;
    await dependencies?.verifyCopy(target);
    const verify = async () => {
      await replay.installation.validate();
      await checkFiles();
      await dependencies?.verifyCopy(target);
    };
    return { target, release, verify };
  } catch (err) {
    await release().catch(() => {});
    throw err;
  }
}
