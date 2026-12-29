import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { runCommand } from '../../../src/core/exec.js';
import { PROVIDERS } from '../../../src/core/registry.js';
import type { Runtime, runtimeSetup } from '../nodeRuntime.js';
import { install } from './install.js';

export interface NativeSetupOptions {
  id: 'claude' | 'codex' | 'gemini' | 'dsh' | 'kimi';
  action: 'login' | 'install';
  bin: string;
  runtime: Omit<ReturnType<typeof runtimeSetup>, 'close'>;
  signal: AbortSignal;
  progress: (message: string, code?: string) => void;
}
export type Feedback = { ok: boolean; message: string };

const loginArgs = {
  claude: ['auth', 'login'],
  codex: ['login'],
  gemini: ['login'],
  kimi: ['login'],
};
const cancelled = { ok: false, message: '已取消。请刷新连接状态，确认官方客户端的当前状态。' };
const denied = { ok: false, message: '仅支持默认的官方客户端及安装或登录操作。' };

// Kimi Code 2.10 writes the private authorization URL and the human-readable
// user code on separate lines. Only a complete, explicitly labelled code can
// leave this process. Never forward the URL, credentials or arbitrary output.
function deviceCode(send: (code: string) => void) {
  let tail = '',
    discard = false,
    sent = false;
  return (chunk: string, stream: 'stdout' | 'stderr') => {
    if (sent || stream !== 'stderr') return;
    const lines = (tail + chunk).split('\n');
    tail = lines.pop()!;
    for (const line of lines) {
      if (!discard && line.length <= 256) {
        const text = stripVTControlCharacters(line).trim();
        const match =
          /^If the browser did not open, paste the URL above and enter code: ([A-Z0-9]{4}-[A-Z0-9]{4}|[A-Z0-9]{6,10})$/.exec(
            text,
          );
        if (match) {
          sent = true;
          tail = '';
          send(match[1]);
          return;
        }
      }
      discard = false;
    }
    if (discard || tail.length > 256) {
      discard = true;
      tail = '';
    }
  };
}

const profile = {
  codex: ['CODEX_HOME'],
  claude: ['CLAUDE_CONFIG_DIR'],
  gemini: [],
  kimi: ['KIMI_CODE_HOME', 'KIMI_SHARE_DIR'],
};
function loginEnvironment(id: keyof typeof loginArgs, path: string) {
  const env: NodeJS.ProcessEnv = { PATH: path, NO_COLOR: '1' };
  // Keep the official client's user profile and desktop browser discovery,
  // without inherited API tokens, browser overrides or startup hooks.
  for (const key of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'LANG',
    'LC_ALL',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'XDG_RUNTIME_DIR',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'DBUS_SESSION_BUS_ADDRESS',
    ...profile[id],
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function login(opts: NativeSetupOptions, path: string, cwd: string): Promise<Feedback> {
  const { signal, id, bin } = opts;
  if (id === 'dsh') return denied;
  const args = loginArgs[id];
  const hint = '若网页没有打开，请检查系统默认浏览器后重试。';
  const onOutput =
    id === 'kimi'
      ? deviceCode((code) => {
          if (!signal.aborted) opts.progress('请在 Kimi 官方页面输入一次性代码。' + hint, code);
        })
      : undefined;
  opts.progress('请在系统浏览器完成官方授权。' + hint);
  signal.throwIfAborted();
  // The native login command opens the system browser. Never pass its
  // console output to shell.openExternal, or relay it to the renderer.
  const result = await runCommand(bin, args, {
    cwd,
    env: loginEnvironment(id, path),
    signal,
    timeoutMs: 5 * 60_000,
    maxOutputChars: 1,
    onOutput,
  });
  if (signal.aborted || result.aborted) return cancelled;
  if (result.timedOut) return { ok: false, message: '等待授权超时。' + hint };
  if (result.spawnError) return { ok: false, message: '未能启动官方客户端，请检查是否已安装。' };
  if (result.exitCode !== 0) return { ok: false, message: '官方客户端未完成登录。' + hint };
  return { ok: true, message: '官方登录流程已结束，请查看重新检测后的连接状态。' };
}

// Runtime discovery is shared by the whole app. Stop waiting without
// cancelling a different caller's initialization or dispatching after abort.
async function waitForRuntime(pending: Promise<Runtime>, signal: AbortSignal) {
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
  try {
    return await Promise.race([pending, stopped]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function searchPath(path: string) {
  const local = /[\\/]node_modules[\\/]\.bin(?:[\\/]|$)/i;
  const dirs = await Promise.all(
    path.split(delimiter).map(async (dir) => {
      if (!isAbsolute(dir) || local.test(dir)) return;
      const resolved = await realpath(dir).catch(() => undefined);
      if (resolved && !local.test(resolved)) return dir;
    }),
  );
  return dirs.filter(Boolean).join(delimiter);
}

export async function runNativeSetup(opts: NativeSetupOptions): Promise<Feedback> {
  const { id, action, bin, signal, runtime, progress: notify } = opts;
  if (signal.aborted) return cancelled;
  if (
    typeof id !== 'string' ||
    (id !== 'dsh' && !Object.hasOwn(loginArgs, id)) ||
    bin !== PROVIDERS[id].cli ||
    (action !== 'login' && action !== 'install')
  )
    return denied;
  if (action === 'login' && id === 'dsh')
    return { ok: false, message: 'DSH 需要单独配置 DeepSeek 密钥，请返回连接设置。' };
  if (action === 'install' && id === 'gemini')
    return { ok: false, message: '请按 Google Antigravity 官网的安装指南完成安装，然后重新检测。' };
  let cwd: string | undefined;
  const progress: NativeSetupOptions['progress'] = (message, code) => {
    if (!signal.aborted) {
      try {
        notify(message, code);
      } catch {
        /* A renderer may have closed. */
      }
    }
  };
  try {
    const pending = id === 'dsh' || id === 'kimi' ? runtime.forDsh(action === 'install') : runtime.ensure();
    const node = await waitForRuntime(pending, signal);
    signal.throwIfAborted();
    const path = await searchPath(node.path);
    signal.throwIfAborted();
    if (!path) return { ok: false, message: '找不到可信的客户端目录，请重新检测运行环境。' };
    cwd = await mkdtemp(join(await realpath(tmpdir()), 'hub-connect-'));
    signal.throwIfAborted();
    const guarded = { id, action, bin, signal, runtime, progress };
    const result =
      action === 'login' ? await login(guarded, path, cwd) : await install(guarded, { ...node, path }, cwd);
    return signal.aborted ? cancelled : result;
  } catch {
    return signal.aborted
      ? cancelled
      : { ok: false, message: '无法准备安全的运行环境，请检查客户端、文件权限和可用磁盘空间后重试。' };
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
