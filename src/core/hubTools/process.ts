import { constants, accessSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { runCommand } from '../exec.js';
import { canonicalPath } from '../windowsPaths.js';
import { ToolError } from './safety.js';
import type { Workspace } from './workspace.js';

const windows = process.platform === 'win32';
export function executable(root: string, kind: 'git' | 'node') {
  const options = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, windows ? kind + '.exe' : kind));
  if (kind === 'node' && !process.versions.electron) options.unshift(process.execPath);
  for (const file of options) {
    try {
      const path = canonicalPath(file);
      const rel = relative(root, path);
      if (!rel.startsWith('..' + sep) && !isAbsolute(rel)) continue;
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Skip missing PATH entries. */
    }
  }
  throw new ToolError('找不到项目外可用的 ' + kind + ' 程序。');
}

function privateEnvironment(exe: string, home: string): NodeJS.ProcessEnv {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  return {
    PATH: dirname(exe) + delimiter + (windows ? join(systemRoot, 'System32') : '/usr/bin:/bin'),
    HOME: home,
    TMPDIR: home,
    TMP: home,
    TEMP: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: home,
    ...(windows
      ? { SystemRoot: systemRoot, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home }
      : { LANG: 'en_US.UTF-8' }),
    CI: '1',
    NO_COLOR: '1',
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_update_notifier: 'false',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
}

// No project or model-controlled environment variables, command strings or shell.
// Retain a bounded prefix (not a tail that might begin midway through a secret).
export async function invoke(ws: Workspace, exe: string, args: string[], timeoutMs: number, preflight?: () => void) {
  ws.guard();
  const home = await mkdtemp(join(tmpdir(), 'hub-check-'));
  try {
    const logs = { stdout: '', stderr: '' };
    let truncated = false;
    ws.guard();
    preflight?.();
    ws.signal.throwIfAborted();
    const result = await runCommand(exe, args, {
      cwd: ws.root,
      signal: ws.signal,
      timeoutMs,
      env: privateEnvironment(exe, home),
      maxOutputChars: 256,
      onOutput(chunk, stream) {
        const left = 256 * 1024 - logs[stream].length;
        if (chunk.length > left) truncated = true;
        if (left > 0) logs[stream] += chunk.slice(0, left);
      },
    });
    ws.guard();
    if (result.aborted) throw new ToolError('操作已取消。');
    if (result.timedOut) throw new ToolError('命令运行超时，已请求终止。');
    if (result.spawnError) throw new ToolError('本地程序启动失败。');
    return { ...logs, truncated, code: result.exitCode };
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
