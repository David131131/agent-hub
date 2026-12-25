import { randomInt } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import type { ChildProcess } from 'node:child_process';
import { stopWindowsTree } from '../../../src/core/exec.js';
import { host, devResource } from '../devPreviewConfig.js';
import type { RuntimeLaunchPlan } from './contract.js';

// Redact the whole message before applying the limit for its destination.
export function redactText(text: string) {
  return stripVTControlCharacters(text)
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----|$)/gi, '[已隐藏]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[已隐藏]')
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[已隐藏]')
    .replace(
      /(?:\b[\w-]*(?:authorization|password|passwd|token|secret|key|cookie|credential|sessionid)["']?\s*[:=]\s*|-----BEGIN .*PRIVATE KEY-----).*/gi,
      '[已隐藏]',
    )
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[\w.-]{8,}/g, '[已隐藏]')
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^/\s@]*@/gi, '$1…@')
    .replace(/(?<!\S)(\S+)\?[^\s]*/g, '$1?…');
}

export function redact(text: string) {
  return redactText(text).slice(0, 600);
}

export function addLog(lines: string[], text: string) {
  const clean = redact(text);
  if (!clean) return;
  lines.push(clean);
  if (lines.length > 80) lines.splice(0, lines.length - 80);
}

// Do not expose half a token while stdout is split across chunks.
export function collectLogs(child: ChildProcess, lines: string[]) {
  const reset: Array<() => void> = [];
  let muted = false;
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    let tail = '',
      skip = false,
      privateBlock = false;
    reset.push(() => {
      // A line may straddle takeover or resume. Drop both halves.
      if (tail.length) skip = true;
      tail = '';
    });
    function line(raw: string) {
      if (raw.length > 8192) skip = true;
      if (/-----BEGIN .*PRIVATE KEY-----/.test(raw)) privateBlock = true;
      if (!muted && !privateBlock && !skip) addLog(lines, raw);
      if (/-----END .*PRIVATE KEY-----/.test(raw)) privateBlock = false;
      skip = false;
    }
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const parts = (tail + chunk).split(/[\r\n]/);
      tail = parts.pop()!;
      for (const part of parts) line(part);
      if (skip || (muted && tail.length > 0) || tail.length > 8192) {
        tail = '';
        skip = true;
      }
    });
    stream.on('end', () => line(tail));
  }
  return (manual: boolean) => {
    muted = manual;
    for (const clear of reset) clear();
  };
}

export function localPath(port: number, path = '/') {
  const url = 'http://' + host + ':' + port + path;
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^\/(?!\/)/.test(path) ||
    /[\s?#\\\x00-\x1f]|%(?:00|2e|2f|5c|25)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(path) ||
    !devResource(url, port, false)
  )
    throw Error('开发服务返回了无效的本地路径。');
  return url;
}

export async function reservePort(signal: AbortSignal) {
  for (let i = 0; i < 16; i++) {
    signal.throwIfAborted();
    const port = randomInt(49152, 65536);
    const server = createServer((socket) => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host, port, exclusive: true }, resolve);
      });
      const release = () => {
        signal.removeEventListener('abort', release);
        if (server.listening) server.close();
      };
      signal.addEventListener('abort', release, { once: true });
      if (signal.aborted) release();
      return { port, release };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    }
  }
  throw Error('未找到可用的本机端口。');
}

export async function waitForHttp(port: number, path: string, signal: AbortSignal) {
  localPath(port, path);
  while (!signal.aborted) {
    const responding = await new Promise<boolean>((resolve) => {
      // A 404 on the root of an API still establishes HTTP readiness. Never follow redirects.
      const req = request({ host, port, path, method: 'HEAD', agent: false, signal }, (res) => {
        res.destroy();
        resolve(true);
      });
      req.on('error', () => resolve(false));
      req.setTimeout(1500, () => req.destroy());
      req.end();
    });
    if (responding) return;
    await delay(150, undefined, { signal });
  }
  signal.throwIfAborted();
}

export function contains(root: string, cwd: string) {
  const rel = relative(root, cwd);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

export function scopedEnv(base: NodeJS.ProcessEnv, plan: RuntimeLaunchPlan, home: string, port: number) {
  const env = { ...base };
  for (const [key, value] of Object.entries(plan.env ?? {})) {
    if (
      !/^(?:NEXT_TELEMETRY_DISABLED|NEXT_DISABLE_SWC_WASM|NEXT_IGNORE_INCORRECT_LOCKFILE|CI|NODE_ENV|npm_config_offline|npm_config_update_notifier|PYTHON(?:UNBUFFERED|NOUSERSITE|DONTWRITEBYTECODE|IOENCODING|UTF8|SAFEPATH)|FLASK_(?:DEBUG|SKIP_DOTENV|ENV)|GRADIO_ANALYTICS_ENABLED|STREAMLIT_BROWSER_GATHER_USAGE_STATS|ELECTRON_DISABLE_SECURITY_WARNINGS|ELECTRON_NO_ATTACH_CONSOLE)$/.test(
        key,
      )
    )
      continue;
    if (value.length < 120 && !value.includes('\0')) env[key] = value;
  }
  if (process.platform === 'darwin') env.CFFIXED_USER_HOME = home;
  if (plan.env?.GRADIO_SERVER_NAME) {
    env.GRADIO_SERVER_NAME = host;
    env.GRADIO_SERVER_PORT = String(port);
    env.GRADIO_SHARE = 'False';
    env.GRADIO_ANALYTICS_ENABLED = 'False';
  }
  env.XDG_CONFIG_HOME = join(home, 'config');
  env.XDG_CACHE_HOME = join(home, 'cache');
  env.XDG_DATA_HOME = join(home, 'data');
  env.PORT = String(port);
  env.HOST = host;
  return env;
}

export function terminate(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') stopWindowsTree(child);
  else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* the detached group is gone */
    }
  }
}
