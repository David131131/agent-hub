import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

const root = dirname(process.execPath);
const helper = join(root, 'resources', 'AgentHubUpdate.exe');

export function windowsManualReason(packaged: boolean, arch: string) {
  if (!packaged || arch !== 'x64' || basename(process.execPath) !== 'Agent Hub.exe')
    return '当前环境仅支持查看发布页。';
}

export async function windowsStage() {
  if ((await realpath(root)) !== root || !(await lstat(helper)).isFile())
    throw new Error('请从原安装目录运行 Agent Hub。');
  return mkdtemp(join(root, '.agent-hub-update-'));
}

export async function verifyWindows(dir: string, version: string, digest: string, signal: AbortSignal) {
  await promisify(execFile)(helper, ['verify', dir, version, digest], {
    signal,
    windowsHide: true,
    timeout: 120000,
    cwd: root,
  });
}

export async function startWindowsInstaller(dir: string, version: string, digest: string) {
  // The helper must run outside the resources directory so Windows releases its file lock.
  const staged = join(dir, 'AgentHubUpdate.exe');
  await copyFile(helper, staged, constants.COPYFILE_EXCL);
  const child = spawn(staged, [String(process.pid), dir, version, digest], {
    cwd: dir,
    windowsHide: true,
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('更新助手启动超时。'));
    }, 120000);
    const failed = () => {
      clearTimeout(timer);
      reject(new Error('更新助手无法校验版本，请重新下载。'));
    };
    child.once('error', failed);
    child.once('exit', failed);
    child.stdout.once('data', (chunk) => {
      if (chunk.toString().trim() !== 'ready') {
        child.kill();
        failed();
        return;
      }
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      resolve();
    });
  });
}
