import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, readFile, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' };
const appName = 'Agent Hub.app';
export const installedPath = resolve(process.execPath, '../../..');
const helper = (path: string) => join(path, 'Contents/Helpers/AgentHubUpdate');
export function manualReason(packaged: boolean, arch: string) {
  if (!packaged || process.platform !== 'darwin' || !['arm64', 'x64'].includes(arch))
    return '当前环境仅支持查看发布页。';
  if (
    basename(installedPath) !== appName ||
    installedPath.includes('/AppTranslocation/') ||
    installedPath.startsWith('/Volumes/')
  )
    return '请将 Agent Hub.app 放入「应用程序」后再使用自动更新。';
}
export async function checkLocation(live: string) {
  if ((await realpath(live)) !== live || basename(live) !== appName) throw new Error('请从原安装目录运行 Agent Hub。');
  await access(dirname(live), constants.W_OK);
  await access(helper(live), constants.X_OK);
}
export async function createStage() {
  await checkLocation(installedPath);
  return mkdtemp(join(dirname(installedPath), '.agent-hub-update-'));
}
export function checkEntries(list: string) {
  const names = list.trimEnd().split('\n');
  if (
    names.length > 20000 ||
    !names.includes('Agent Hub.app/Contents/Info.plist') ||
    names.some((name) => {
      if (!/^(?:__MACOSX\/)?Agent Hub\.app\//.test(name) && name !== '__MACOSX/') return true;
      return /[\\\x00-\x1f]/.test(name) || name.split('/').some((part) => part === '.' || part === '..');
    })
  )
    throw new Error('压缩包目录不符合 Agent Hub 发布格式。');
}
// Plist build numbers must be numeric. The display version alone cannot
// distinguish a beta, an RC and the final release of the same version.
export function matchesMacVersion(info: Record<string,unknown>, version: string) {
  const preview = /^1\.0\.0-(beta|rc)\.([1-9]\d{0,8})$/.exec(version);
  if (preview) {
    return info.AgentHubVersion === version && info.CFBundleShortVersionString === '1.0.0' &&
      info.CFBundleVersion === '0.' + (preview[1] === 'beta' ? '98' : '99') + '.' + preview[2];
  }
  return /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version) &&
    info.AgentHubVersion === undefined && info.CFBundleShortVersionString === version && info.CFBundleVersion === version;
}

export async function verifyBundle(candidate: string, version: string, arch: string, signal: AbortSignal) {
  const opts = { env, signal, timeout: 90000 };
  const info = join(candidate, 'Contents/Info.plist');
  const binary = join(candidate, 'Contents/MacOS/Agent Hub');
  const manifest = join(candidate, 'Contents/Resources/app/package.json');
  for (const file of [
    info,
    binary,
    manifest,
    helper(candidate),
    join(candidate, 'Contents/Resources/app/dist-electron/main.mjs'),
  ]) {
    if ((await realpath(file)) !== file || !(await lstat(file)).isFile()) throw new Error('安装包包含异常的应用路径。');
  }
  await access(helper(candidate), constants.X_OK);
  const plist = JSON.parse((await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', info], opts)).stdout);
  const pkg = JSON.parse(await readFile(manifest, 'utf8'));
  if (
    plist.CFBundleIdentifier !== 'com.agenthub.desktop' ||
    !matchesMacVersion(plist, version) ||
    plist.CFBundleExecutable !== 'Agent Hub' ||
    pkg.name !== 'agent-hub-desktop' ||
    pkg.version !== version ||
    pkg.main !== 'dist-electron/main.mjs'
  )
    throw new Error('安装包标识或版本不一致。');
  const format = (await exec('/usr/bin/file', ['-b', binary], opts)).stdout;
  if (!format.includes(arch === 'arm64' ? 'arm64' : 'x86_64')) throw new Error('安装包与当前 Mac 芯片不匹配。');
  const identity = (await exec('/usr/bin/codesign', ['-dv', '--verbose=2', installedPath], opts)).stderr;
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(identity)?.[1];
  const requirement =
    'identifier "com.agenthub.desktop"' +
    (team ? ' and anchor apple generic and certificate leaf[subject.OU] = "' + team + '"' : '');
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, candidate], opts);
}

export async function unpackUpdate(dir: string, version: string, arch: string, signal: AbortSignal) {
  const zip = join(dir, 'update.zip');
  const opts = { env, signal, timeout: 90000, maxBuffer: 4 * 1024 * 1024 };
  const summary = (await exec('/usr/bin/unzip', ['-Zt', zip], opts)).stdout;
  const size = /\b(\d+) bytes uncompressed/.exec(summary);
  if (!size || Number(size[1]) > 1400 * 1024 * 1024) throw new Error('无法验证安装包解压大小。');
  checkEntries((await exec('/usr/bin/unzip', ['-Z1', zip], opts)).stdout);
  await exec('/usr/bin/ditto', ['-x', '-k', zip, dir], opts);
  await unlink(zip);
  await verifyBundle(join(dir, appName), version, arch, signal);
}

export async function startInstaller(live: string, dir: string, version: string) {
  await checkLocation(live);
  const child = spawn(helper(live), [String(process.pid), live, dir, version], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...env, HOME: process.env.HOME },
  });
  // Retain the running application until the helper has validated its inputs and is ready.
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error('更新助手启动超时。'));
    }, 10000);
    child.once('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      fail(new Error('更新助手未就绪，请重新下载。'));
    });
    child.stdout.once('data', (chunk) => {
      clearTimeout(timer);
      if (chunk.toString().trim() !== 'ready') {
        child.kill();
        fail(new Error('更新助手启动失败。'));
        return;
      }
      child.stdout.destroy();
      child.unref();
      ok();
    });
  });
}
