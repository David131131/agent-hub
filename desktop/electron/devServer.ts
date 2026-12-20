import { spawn, type ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { stopWindowsTree } from '../../src/core/exec.js';
import { projectKey } from '../../src/core/projectIdentity.js';
import type { DevPageStatus } from '../src/shared/previews.js';
import { devResource, host, inspectDev } from './devPreviewConfig.js';
import { viteRunner } from './viteRunner.js';

const windows = process.platform === 'win32';
const changed = () => new Error('项目、依赖或权限已变化，请刷新后重新确认。');
const stopped = () => new Error('开发预览已停止。');

export async function nodeExecutable(root: string) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    try {
      const file = await realpath(join(dir, windows ? 'node.exe' : 'node'));
      const rel = relative(root, file);
      if (!rel.startsWith('..' + sep) && !isAbsolute(rel)) continue;
      await access(file, constants.X_OK);
      return file;
    } catch {
      /* try the next absolute PATH entry */
    }
  }
  throw new Error('找不到可用的 Node.js，请先检查运行环境。');
}

export function previewEnvironment(node: string, home: string): NodeJS.ProcessEnv {
  const system = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
  return {
    PATH: dirname(node) + delimiter + system,
    HOME: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    NODE_ENV: 'development',
    NO_COLOR: '1',
    ...(windows ? { SystemRoot: dirname(system), USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {}),
  };
}

function logLine(text: string) {
  return stripVTControlCharacters(text)
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/((?:authorization|password|token|secret|key)\s*[:=]\s*|bearer\s+).*/gi, '$1…')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1…@')
    .slice(0, 600);
}

export type DevAccess = {
  root: () => Promise<string>;
  permission: () => string | undefined;
  confirm: (details: { root: string; command: string; mode: string; framework: string }) => Promise<boolean>;
};

// One instance per view. Confirmation, server startup and the eventual view all
// share one cancellation boundary, including a window closed during the prompt.
export class DevServer {
  private readonly port = randomInt(49152, 65536);
  private child?: ChildProcess;
  private home?: string;
  private closed = false;
  private watch?: NodeJS.Timeout;
  private cancel?: () => void;
  private state: DevPageStatus = { phase: 'starting', command: '', logs: [] };

  constructor(private readonly onFailure: (message: string) => void) {}

  get status(): DevPageStatus {
    return { ...this.state, logs: [...this.state.logs] };
  }

  log(text: string) {
    const lines = text
      .slice(-8192)
      .split(/[\r\n]+/)
      .map(logLine)
      .filter(Boolean);
    this.state.logs = this.state.logs.concat(lines).slice(-80);
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.watch);
    this.cancel?.();
    const child = this.child;
    if (child?.pid) {
      if (windows) stopWindowsTree(child);
      else {
        // The detached process group also owns Vite's esbuild helpers.
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* group has exited */
        }
      }
    }
    if (this.home) void rm(this.home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  private fail(message: string) {
    if (this.closed) return;
    this.state = { ...this.state, phase: 'error', error: message };
    this.stop();
    this.onFailure(message);
  }

  async start(access: DevAccess) {
    try {
      const root = await access.root();
      const identity = projectKey(root);
      const mode = access.permission();
      if (!mode || !['ask', 'auto', 'full'].includes(mode)) throw changed();
      const { dev, fingerprint } = await inspectDev(root);
      if (!dev || !fingerprint || dev.unavailable) throw Error(dev?.unavailable || '当前项目不支持启动开发预览。');
      const node = await nodeExecutable(root);
      if (this.closed) throw stopped();
      const home = await mkdtemp(join(tmpdir(), 'agent-hub-vite-'));
      if (this.closed) {
        await rm(home, { recursive: true, force: true });
        throw stopped();
      }
      this.home = home;
      const script = join(home, 'agent-hub-vite.mjs');
      const args = [script, '--host', host, '--port', String(this.port), '--strictPort'];
      const command = [node, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
      this.state.command = command;
      if (!(await access.confirm({ root, command, mode, framework: dev.framework }))) throw new Error('已取消启动。');
      if (this.closed) throw stopped();
      await writeFile(script, viteRunner, { mode: 0o600, flag: 'wx' });
      if (
        root !== (await access.root()) ||
        fingerprint !== (await inspectDev(root)).fingerprint ||
        projectKey(root) !== identity ||
        access.permission() !== mode
      )
        throw changed();
      if (this.closed) throw stopped();
      const child = (this.child = spawn(node, args, {
        cwd: root,
        env: previewEnvironment(node, home),
        shell: false,
        windowsHide: true,
        detached: !windows,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      }));
      for (const pipe of [child.stdout!, child.stderr!]) {
        pipe.setEncoding('utf8');
        pipe.on('data', (chunk: string) => this.log(chunk));
      }
      child.once('error', () => this.fail('Node.js 启动失败，请检查运行环境。'));
      child.once('exit', (code) =>
        this.fail('开发服务已退出' + (code === null ? '' : '（' + code + '）') + '，请查看日志。'),
      );
      this.watch = setInterval(() => {
        try {
          if (projectKey(root) !== identity || access.permission() !== mode) this.fail(changed().message);
        } catch {
          this.fail(changed().message);
        }
      }, 1000);
      this.watch.unref();
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => this.fail('启动超时，开发服务已停止，请查看日志。'), 30_000);
        this.cancel = () => {
          clearTimeout(timer);
          reject(new Error(this.state.error || stopped().message));
        };
        child.once('message', (value: { ready?: boolean; base?: string } | null) => {
          const base = value?.base;
          if (!value?.ready || typeof base !== 'string' || !/^\/(?!\/)/.test(base) || /[\\?#\s]/.test(base)) {
            this.fail('开发服务返回了无效的本地路径。');
            return;
          }
          const address = 'http://' + host + ':' + this.port + base;
          if (!devResource(address, this.port, false)) return this.fail('开发服务地址不受支持。');
          clearTimeout(timer);
          this.cancel = undefined;
          resolve(address);
        });
      });
      if (this.closed || projectKey(root) !== identity || access.permission() !== mode) throw changed();
      this.state.phase = 'running';
      this.log('就绪 · ' + url);
      return { url, port: this.port };
    } catch (error) {
      this.state = { ...this.state, phase: 'error', error: (error as Error).message };
      this.stop();
      throw error;
    }
  }
}
