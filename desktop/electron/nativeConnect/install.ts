import { link, lstat, mkdir, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { windows } from '../../../src/core/commands.js';
import { runCommand } from '../../../src/core/exec.js';
import { DSH_PACKAGE, KIMI_PACKAGE } from '../../../src/core/registry.js';
import { supportsDshNode, type Runtime } from '../nodeRuntime.js';
import type { Feedback, NativeSetupOptions } from './index.js';

const packages = {
  claude: '@anthropic-ai/claude-code@latest',
  codex: '@openai/codex',
  dsh: DSH_PACKAGE,
  kimi: KIMI_PACKAGE,
};
const manual = { ok: false, message: '请按 Anthropic 官方 Claude Code 安装指南完成安装，然后重新检测。' };
const modules = (prefix: string) => (windows ? join(prefix, 'node_modules') : join(prefix, 'lib', 'node_modules'));
const binaries = (prefix: string) => (windows ? prefix : join(prefix, 'bin'));
async function directory(path: string) {
  const stat = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (stat && !stat.isDirectory()) throw Error('invalid directory');
}

async function stagedFile(root: string, path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(path)) !== join(root, relative(root, path)))
    throw Error('unexpected staged file');
  return stat;
}
async function manifest(root: string, dir: string) {
  const path = join(dir, 'package.json');
  if ((await stagedFile(root, path)).size > 128 * 1024) throw Error('invalid manifest');
  return JSON.parse(await readFile(path, 'utf8'));
}
async function nativeBinary(root: string, path: string) {
  const stat = await stagedFile(root, path);
  if (stat.size < 1024 * 1024 || (!windows && !(stat.mode & 0o111))) return false;
  const file = await open(path, 'r');
  try {
    const head = Buffer.alloc(4);
    await file.read(head, 0, 4, 0);
    if (windows) return head.readUInt16BE(0) === 0x4d5a;
    if (process.platform === 'darwin') return [0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(head.readUInt32BE(0));
    return head.readUInt32BE(0) === 0x7f454c46;
  } finally {
    await file.close();
  }
}

// npm is deliberately run with lifecycle scripts disabled. Claude normally
// links its platform executable during postinstall. Publish only that binary
// from an isolated prefix, without running the hook or replacing an old CLI.
async function publishClaude(stage: string, tools: string, signal: AbortSignal): Promise<Feedback> {
  if (!['win32', 'darwin', 'linux'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch))
    return manual;
  const scope = '@anthropic-ai',
    name = 'claude-code-' + process.platform + '-' + process.arch;
  stage = await realpath(stage);
  const cli = join(modules(stage), scope, 'claude-code');
  const target = join(binaries(tools), windows ? 'claude.exe' : 'claude');
  const meta = await manifest(stage, cli);
  if (
    meta.name !== packages.claude.split('@latest')[0] ||
    typeof meta.version !== 'string' ||
    meta.optionalDependencies?.[scope + '/' + name] !== meta.version
  )
    return manual;
  for (const root of [join(cli, 'node_modules'), modules(stage)]) {
    const dir = join(root, scope, name);
    const platform = await manifest(stage, dir).catch(() => undefined);
    if (!platform) continue;
    if (platform.name !== scope + '/' + name || platform.version !== meta.version) return manual;
    for (const filename of windows ? ['claude.exe'] : ['claude', 'claude.exe']) {
      const file = join(dir, filename);
      if (!(await nativeBinary(stage, file).catch(() => false))) continue;
      signal.throwIfAborted();
      await link(file, target);
      return { ok: true, message: '已将 Claude Code 安装到 Agent Hub 工具目录，请重新检测。' };
    }
  }
  return manual;
}
function environment(path: string, cwd: string) {
  const env: NodeJS.ProcessEnv = {
    PATH: path,
    HOME: cwd,
    USERPROFILE: cwd,
    TEMP: cwd,
    TMP: cwd,
    TMPDIR: cwd,
    NO_COLOR: '1',
  };
  if (windows) {
    env.SystemRoot = process.env.SystemRoot;
    env.WINDIR = process.env.WINDIR;
    env.APPDATA = env.LOCALAPPDATA = cwd;
  }
  return env;
}

// Installs share a single npm prefix even for different providers.
const installing = new Set<string>();
export async function install(opts: NativeSetupOptions, node: Runtime, cwd: string): Promise<Feedback> {
  const { id, signal, progress } = opts;
  const { info, tools } = node;
  if (id === 'gemini') return { ok: false, message: '请使用 Antigravity 官方安装指南。' };
  if (info.source === 'unavailable')
    return id === 'claude' ? manual : { ok: false, message: '需要可用的 Node.js 和 npm，请修复内置运行环境后重试。' };
  if (id === 'dsh' && !supportsDshNode(info.node))
    return { ok: false, message: 'DSH 需要 Node.js 24.22.3+（24 系列）或 26.13.1+，请使用内置运行环境。' };
  const [major, minor] = info.node.replace(/^v/, '').split('.').map(Number);
  if (id === 'kimi' && !(major > 24 || (major === 24 && minor >= 15)))
    return { ok: false, message: 'Kimi Code 需要 Node.js 24.15+，请使用内置运行环境。' };
  if (!isAbsolute(tools)) throw Error('invalid tools prefix');
  if (installing.has(tools)) return { ok: false, message: '另一项安装正在进行，请完成后重试。' };
  installing.add(tools);
  let stage: string | undefined;
  try {
    await directory(tools);
    await mkdir(tools, { recursive: true, mode: 0o700 });
    await directory(binaries(tools));
    if (!windows) await mkdir(binaries(tools), { recursive: true, mode: 0o700 });
    if (id === 'claude') {
      stage = await mkdtemp(join(tools, '.claude-'));
    } else {
      if (!windows) await directory(join(tools, 'lib'));
      await directory(modules(tools));
      const [scope, pkg] = packages[id].split('/');
      await directory(join(modules(tools), scope));
      await directory(join(modules(tools), scope, pkg.split('@')[0]));
    }
    const args = [
      'install',
      '--global',
      '--prefix',
      stage ?? tools,
      '--registry=https://registry.npmjs.org/',
      '--userconfig=' + join(cwd, 'user.npmrc'),
      '--globalconfig=' + join(cwd, 'global.npmrc'),
      '--cache=' + join(cwd, 'cache'),
      '--ignore-scripts',
      '--include=optional',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--fetch-retries=1',
      packages[id],
    ];
    progress('正在从 npm 官方源安装到 Agent Hub 工具目录，请稍候。');
    signal.throwIfAborted();
    const result = await runCommand('npm', args, {
      cwd,
      env: environment(node.path, cwd),
      signal,
      timeoutMs: 5 * 60_000,
      maxOutputChars: 1,
    });
    signal.throwIfAborted();
    if (result.timedOut) return { ok: false, message: '下载安装超时，请检查网络后重新检测。' };
    if (result.spawnError || result.exitCode !== 0)
      return { ok: false, message: '未能完成安装，请检查 npm、网络和目录权限，或使用官方安装指南。' };
    if (stage) return await publishClaude(stage, tools, signal).catch(() => manual);
    return { ok: true, message: '安装流程已完成，请重新检测客户端。' };
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    installing.delete(tools);
  }
}
