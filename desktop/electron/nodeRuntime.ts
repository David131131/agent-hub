import { DSH_PACKAGE, KIMI_PACKAGE } from '../../src/core/registry.js';
import { resolveCommand } from '../../src/core/commands.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, existsSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { delimiter, isAbsolute, join, sep } from 'node:path';
import { promisify } from 'node:util';
import distribution from '../node-runtime.json' with { type: 'json' };
import type { NodeInfo } from '../src/shared/types.js';
import { shellQuote, powerShellQuote } from './env.js';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
interface RuntimeOptions {
  path: string;
  userData: string;
  archive?: string;
  arch: string;
}
export interface Runtime {
  info: NodeInfo;
  path: string;
  tools: string;
  bin?: string;
}

async function versions(path: string) {
  // Avoid executing a project's local wrapper or loading NODE_OPTIONS during discovery.
  const env = {
    ...(windows
      ? {
          SystemRoot: process.env.SystemRoot,
          USERPROFILE: process.env.USERPROFILE,
          TEMP: process.env.TEMP,
          APPDATA: process.env.APPDATA,
        }
      : {}),
    PATH: path,
    HOME: process.env.HOME,
    npm_config_update_notifier: 'false',
  };
  const version = async (name: string) => {
    const command = resolveCommand(name, ['--version'], env);
    const result = await exec(command.cmd, command.args, {
      cwd: windows ? system32 : '/',
      env,
      timeout: 5000,
      maxBuffer: 8192,
      windowsHide: true,
    });
    return result.stdout.trim();
  };
  try {
    const node = await version('node');
    if (!/^v\d+\.\d+\.\d+$/.test(node) || Number(node.slice(1).split('.')[0]) < 20) return;
    const npm = await version('npm');
    if (!/^\d+\.\d+\.\d+$/.test(npm)) return;
    return { node: node.slice(1), npm };
  } catch {
    /* missing or unusable */
  }
}

export async function verifyArchive(archive: string, arch: string) {
  const hashes: Record<string, string> = windows ? distribution.windowsSha256 : distribution.sha256;
  const expected = hashes[arch];
  const info = await lstat(archive);
  if (!expected || !info.isFile() || info.size > 128 * 1024 * 1024) throw new Error('runtime archive');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('runtime digest');
}

async function privateVersions(dir: string) {
  try {
    if (!(await lstat(dir)).isDirectory()) return;
    const root = await realpath(dir);
    const bin = windows ? dir : join(dir, 'bin');
    for (const name of windows
      ? ['node.exe', 'npm.cmd', 'npx.cmd', 'node_modules/npm/bin/npm-cli.js']
      : ['node', 'npm', 'npx']) {
      const file = join(bin, name);
      if (!(await realpath(file)).startsWith(root + sep)) return;
      await access(file, constants.X_OK);
    }
    const found = await versions(bin + delimiter + (windows ? system32 : '/usr/bin:/bin'));
    if (found?.node === distribution.version) return found;
  } catch {
    /* incomplete installation */
  }
}

async function install(archive: string, root: string, destination: string, arch: string) {
  await verifyArchive(archive, arch);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw new Error('runtime directory');
  const stage = await mkdtemp(join(root, '.install-'));
  let previous: string | undefined;
  try {
    let extracted = stage;
    if (windows) {
      // Inbox tar on some Windows versions mishandles non-ASCII profile paths.
      // Pass the paths as Unicode environment values, never as PowerShell source.
      await exec(
        join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:HUB_ARCHIVE, $env:HUB_DEST)",
        ],
        {
          env: {
            SystemRoot: process.env.SystemRoot,
            PATH: system32,
            TEMP: process.env.TEMP,
            HUB_ARCHIVE: archive,
            HUB_DEST: stage,
          },
          windowsHide: true,
          timeout: 90000,
        },
      );
      extracted = join(stage, 'node-v' + distribution.version + '-win-' + arch);
    } else {
      await exec('/usr/bin/tar', ['-xzf', archive, '-C', stage, '--strip-components=1'], {
        env: { PATH: '/usr/bin:/bin' },
        timeout: 90000,
        maxBuffer: 65536,
      });
    }
    const found = await privateVersions(extracted);
    if (!found) throw new Error('runtime validation');
    const old = await lstat(destination).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (old) {
      if (!old.isDirectory()) throw new Error('invalid destination');
      // Preserve the previous installation, including any user-added global packages.
      previous = stage + '-previous';
      await rename(destination, previous);
    }
    try {
      await rename(extracted, destination);
    } catch (e) {
      if (previous) await rename(previous, destination);
      throw e;
    }
    return found;
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

// Installation is per user. The CLI prefix stays stable across Node upgrades.
export function prepareNode(opts: RuntimeOptions): Promise<Runtime> {
  return resolveNode(opts, install);
}

async function resolveNode(opts: RuntimeOptions, installRuntime: typeof install): Promise<Runtime> {
  const tools = join(opts.userData, 'tools');
  const system = opts.path
    .split(delimiter)
    .filter((p) => isAbsolute(p) && !/[\\/]node_modules[\\/]\.bin(?:[\\/]|$)/i.test(p))
    .join(delimiter);
  const path = [system, windows ? tools : join(tools, 'bin')].filter(Boolean).join(delimiter);
  const found = await versions(system);
  if (found) return { info: { source: 'system', ...found }, path, tools };
  if (!opts.archive)
    return {
      info: { source: 'unavailable', issue:'development', message: '开发模式需要安装 Node.js 20 或更高版本以及 npm。' },
      path,
      tools,
    };
  try {
    const root = join(opts.userData, 'runtime');
    const dir = join(root, 'node-v' + distribution.version + '-' + opts.arch);
    if ((await lstat(root).catch(() => undefined))?.isSymbolicLink()) throw new Error('invalid runtime root');
    const managed = (await privateVersions(dir)) ?? (await installRuntime(opts.archive, root, dir, opts.arch));
    const bin = windows ? dir : join(dir, 'bin');
    return { info: { source: 'managed', ...managed }, path: bin + delimiter + path, tools, bin };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const issue = code === 'ENOSPC' || code === 'EDQUOT' ? 'space'
      : ['EACCES','EPERM','EROFS'].includes(code ?? '') ? 'permissions'
      : code === 'ENOENT' || (e instanceof Error && /^runtime (?:digest|archive)$/.test(e.message)) ? 'archive'
      : 'setup';
    const message = issue === 'space' ? '磁盘空间不足，请腾出空间后重试。'
      : issue === 'permissions' ? '无法写入应用的本机运行环境，请检查目录权限。'
      : '未能安装内置的 Node.js 和 npm。请重试，或重新安装完整的 Agent Hub。';
    return { info: { source: 'unavailable', message, issue }, path, tools };
  }
}

export function codexInstall(runtime: Runtime) {
  if (windows) return 'npm.cmd install -g --prefix ' + powerShellQuote(runtime.tools) + " '@openai/codex'";
  return 'npm install -g --prefix ' + shellQuote(runtime.tools) + ' @openai/codex';
}

// Copied commands also work outside the terminal launched by Agent Hub.
export function runtimeCommandPrefix(runtime: Runtime) {
  const paths = [runtime.bin, windows ? runtime.tools : join(runtime.tools, 'bin')].filter(Boolean).join(delimiter);
  if (windows) return '$env:Path = ' + powerShellQuote(paths + ';') + ' + $env:Path; ';
  return 'PATH=' + shellQuote(paths) + ':"$PATH" ';
}

/** Development builds may reuse the validated archive left by the packaging script. */
export function cachedNodeArchive() {
  const name =
    'node-v' + distribution.version + (windows ? '-win-' : '-darwin-') + process.arch + (windows ? '.zip' : '.tar.gz');
  const file = join(import.meta.dirname, '../dist-runtime', name);
  return existsSync(file) ? file : undefined;
}

export function supportsDshNode(version: string) {
  const [major, minor, patch] = version.replace(/^v/, '').split('.').map(Number);
  return (
    major > 26 ||
    (major === 26 && (minor > 13 || (minor === 13 && patch >= 1))) ||
    (major === 24 && (minor > 22 || (minor === 22 && patch >= 3)))
  );
}

export function kimiInstall(runtime: Runtime) {
  return windows
    ? 'npm.cmd install -g --prefix ' + powerShellQuote(runtime.tools) + ' ' + powerShellQuote(KIMI_PACKAGE)
    : 'npm install -g --prefix ' + shellQuote(runtime.tools) + ' ' + KIMI_PACKAGE;
}

export function dshInstall(runtime: Runtime) {
  return windows
    ? 'npm.cmd install -g --prefix ' + powerShellQuote(runtime.tools) + ' ' + powerShellQuote(DSH_PACKAGE)
    : 'npm install -g --prefix ' + shellQuote(runtime.tools) + ' ' + DSH_PACKAGE;
}

// Kimi and DSH may need a newer runtime than Codex. Never replace system Node.
export function runtimeSetup(options: RuntimeOptions) {
  let dedicated: Promise<Runtime> | undefined;
  let dsh: Runtime | undefined;
  let pending: Promise<Runtime> | undefined;
  let active: Runtime | undefined;
  let closing = false;
  let installing: ReturnType<typeof install> | undefined;
  const installRuntime: typeof install = async (...args) => {
    if (closing) throw new Error('runtime closing');
    // Both paths install the same pinned archive into the same user directory.
    installing ??= install(...args).finally(() => { installing = undefined; });
    return installing;
  };
  return {
    // Do not wait for a PATH probe on quit. Prevent a late probe from starting a
    // new extraction, and let an existing extraction finish (including rollback).
    close() {
      closing = true;
      return installing;
    },
    get dsh() {
      return dsh ?? active;
    },
    async forDsh(install = false): Promise<Runtime> {
      const current = await this.ensure();
      const tools = windows ? current.tools : join(current.tools, 'bin');
      if (current.info.source === 'unavailable') return current;
      let bin = current.bin;
      if (
        !supportsDshNode(current.info.node) &&
        options.archive &&
        (install || current.path.split(delimiter).some((dir) =>
          ['dsh','kimi'].some(name => existsSync(join(dir, windows ? name + '.cmd' : name)))))
      ) {
        dedicated ??= resolveNode({ ...options, path: '' }, installRuntime);
        const managed = await dedicated;
        if (managed.info.source === 'unavailable') {
          dedicated = undefined;
          return managed;
        }
        bin = managed.bin;
        dsh = { ...managed, path: [bin, tools, current.path].filter(Boolean).join(delimiter) };
      } else dsh = { ...current, path: [bin, tools, current.path].filter(Boolean).join(delimiter) };
      return dsh;
    },
    get current() {
      return active;
    },
    ensure(retry = false) {
      if (pending) return pending;
      if (active && (!retry || active.info.source !== 'unavailable')) return Promise.resolve(active);
      pending = resolveNode(options, installRuntime)
        .then((result) => {
          active = result;
          process.env.PATH = result.path;
          return result;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
  };
}
