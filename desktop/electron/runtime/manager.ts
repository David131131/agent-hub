import type { DesktopProbe } from '../desktopChecks/contract.js';
import { WindowProbe } from '../windowProbe/index.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { projectKey } from '../../../src/core/projectIdentity.js';
import type { PreviewSource } from '../../src/shared/previews.js';
import type { RuntimeDetection, RuntimeRequest, RuntimeStatus } from '../../src/shared/runtime.js';
import { host } from '../devPreviewConfig.js';
import { previewEnvironment } from './nodeHost.js';
import type { RuntimeManagerApi, RuntimeOptions, RuntimeProvider, RuntimeLaunchPlan } from './contract.js';
import { collectLogs, contains, localPath, redact, reservePort, scopedEnv, terminate, waitForHttp } from './process.js';
export { webProvider } from './web.js';

type Entry = {
  request: RuntimeRequest;
  status: RuntimeStatus;
  controller: AbortController;
  child?: ChildProcess;
  probe?: DesktopProbe;
  home?: string;
  path?: string;
  watch?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  cleanup?: Promise<void>;
  guard?: () => void;
  preparing?: Promise<RuntimeLaunchPlan>;
  notifyReady?: () => void;
  wait?: Promise<void>;
};
type Terminal = 'stopped' | 'failed' | 'exited';
const changed = () => new Error('项目、权限或启动环境已变化，请重新检测。');
function assertMode(mode?: string) {
  if (!mode || !['ask', 'auto', 'full'].includes(mode)) throw changed();
}

export class RuntimeManager implements RuntimeManagerApi {
  private entries = new Map<string, Entry>();
  private disposed = false;

  constructor(private readonly options: RuntimeOptions) {}

  private async inspect(root: string) {
    const results = await Promise.all(
      this.options.providers.map(async (provider) => {
        const detections = await provider.inspect(root);
        return detections.map((detection) => ({ provider, detection }));
      }),
    );
    return results.flat();
  }

  async detect(source: PreviewSource) {
    if (this.disposed) throw Error('运行管理已关闭。');
    assertMode(this.options.permission(source));
    const root = await this.options.root(source);
    return (await this.inspect(root)).map(({ detection }) => detection);
  }

  async start(request: RuntimeRequest) {
    if (this.disposed) throw Error('运行管理已关闭。');
    for (const { request: r, status } of this.entries.values()) {
      if (['stopped', 'exited', 'failed'].includes(status.phase)) continue;
      if (resolve(r.dir) === resolve(request.dir) && r.runId === request.runId && r.kind === request.kind)
        throw Error('同一项目的该服务正在运行或启动中，请先停止。');
    }
    for (const [id, e] of this.entries) {
      if (this.entries.size < 64) break;
      if (e.controller.signal.aborted && !e.child && !e.home) this.entries.delete(id);
    }
    const id = randomUUID();
    const entry: Entry = {
      request: { ...request },
      controller: new AbortController(),
      status: { id, kind: request.kind, phase: 'checking', logs: [], web: false },
    };
    this.entries.set(id, entry);
    // Return a cancellable ID before inspection, native approval or startup can block.
    void this.launch(entry).catch((error) => this.fail(entry, error));
    return this.status(id);
  }

  status(id: string): RuntimeStatus {
    const entry = this.entries.get(id);
    if (!entry) throw Error('未找到运行记录。');
    return { ...entry.status, logs: [...entry.status.logs] };
  }

  windowProbe(id: string): DesktopProbe {
    const entry = this.entries.get(id);
    if (
      !entry?.probe ||
      entry.status.phase !== 'running' ||
      entry.status.window !== 'ready' ||
      entry.probe.signal.aborted ||
      !entry.guard
    )
      throw Error('尚未确认本次试运行的窗口，请手动检查。');
    entry.guard();
    return entry.probe;
  }

  webEndpoint(id: string, docs = false) {
    const entry = this.entries.get(id);
    if (
      !entry ||
      !entry.status.web ||
      entry.status.phase !== 'running' ||
      !entry.status.port ||
      entry.controller.signal.aborted
    )
      throw Error('本地页面尚未就绪或已停止。');
    try {
      entry.guard?.();
    } catch (error) {
      this.fail(entry, error);
      throw changed();
    }
    const { port, docsPath } = entry.status;
    if (docs && !docsPath) throw Error('当前服务没有接口文档入口。');
    return {
      url: localPath(port, docs ? docsPath : entry.path),
      port,
      signal: entry.controller.signal,
      kind: entry.request.kind,
      docs,
    };
  }

  // Legacy Vite previews wait for the initial endpoint. The console uses status() instead.
  async waitForWeb(id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw Error('未找到运行记录。');
    if (entry.status.phase !== 'running' && !entry.controller.signal.aborted)
      await (entry.wait ??= new Promise<void>((done) => {
        entry.notifyReady = done;
      }));
    if (entry.controller.signal.aborted) throw Error(entry.status.error || '开发预览已停止。');
    return this.webEndpoint(id);
  }

  async stop(id: string) {
    const entry = this.entries.get(id);
    if (entry) await this.finish(entry, 'stopped');
  }

  async stopProject(dir: string) {
    await Promise.all(
      [...this.entries.values()]
        .filter((e) => resolve(e.request.dir) === resolve(dir))
        .map((e) => this.stop(e.status.id)),
    );
  }

  async dispose() {
    this.disposed = true;
    await Promise.all([...this.entries.values()].map((entry) => this.finish(entry, 'stopped')));
  }

  private fail(entry: Entry, error: unknown) {
    if (entry.controller.signal.aborted) return;
    entry.status.error = redact(error instanceof Error ? error.message : String(error)) || '运行失败。';
    void this.finish(entry, 'failed');
  }

  private finish(entry: Entry, phase: Terminal): Promise<void> {
    if (entry.cleanup) return entry.cleanup;
    if (entry.controller.signal.aborted) return Promise.resolve();
    clearInterval(entry.watch);
    clearTimeout(entry.deadline);
    entry.status.phase = phase === 'stopped' ? 'stopping' : phase;
    entry.controller.abort();
    entry.probe = undefined;
    delete entry.status.window;
    entry.notifyReady?.();
    entry.notifyReady = undefined;
    entry.guard = undefined;
    const child = entry.child;
    if (child) terminate(child);
    entry.cleanup = (async () => {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((done) => {
          const timer = setTimeout(done, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            done();
          });
        });
      }
      // A provider may still be creating files in HOME. Never wait on a native prompt.
      if (entry.preparing) await entry.preparing.catch(() => {});
      if (entry.home)
        await rm(entry.home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
          entry.status.logs.push('临时运行目录清理失败，请检查系统权限。');
        });
      entry.status.phase = phase;
      entry.child = undefined;
      entry.home = undefined;
    })();
    return entry.cleanup;
  }

  private async launch(entry: Entry) {
    const {
      request,
      status,
      controller: { signal },
    } = entry;
    const mode = this.options.permission(request);
    assertMode(mode);
    const root = await this.options.root(request);
    signal.throwIfAborted();
    const identity = projectKey(root);
    const guard = (entry.guard = () => {
      signal.throwIfAborted();
      if (projectKey(root) !== identity || this.options.permission(request) !== mode) throw changed();
    });
    const found = (await this.inspect(root)).find(
      ({ detection: d }) => d.kind === request.kind && d.fingerprint === request.fingerprint,
    );
    guard();
    if (!found) throw changed();
    const { provider, detection } = found;
    if (detection.unavailable) throw Error(detection.unavailable);
    status.web = detection.web;
    const reserved = await reservePort(signal);
    const { port } = reserved;
    guard();
    entry.preparing = (async () => {
      const home = (entry.home = await mkdtemp(join(await realpath(tmpdir()), 'agent-hub-runtime-')));
      guard();
      const desktop = request.kind === 'electron' && request.desktop === true;
      return provider.prepare({ root, home, host, port, signal, desktop }, detection);
    })();
    const plan = await entry.preparing.finally(() => {
      entry.preparing = undefined;
    });
    const home = entry.home!;
    guard();
    if (!isAbsolute(plan.executable) || !isAbsolute(plan.cwd) || plan.fingerprint !== detection.fingerprint)
      throw changed();
    const cwd = await realpath(plan.cwd);
    if (!contains(root, cwd) && !contains(home, cwd)) throw changed();
    if (
      (plan.ready === 'ipc' && request.kind !== 'vite') ||
      detection.web !== (plan.ready === 'ipc' || plan.ready === 'http')
    )
      throw Error('运行方式与服务类型不匹配。');
    if (detection.web) {
      localPath(port, plan.path);
      if (plan.docsPath) localPath(port, plan.docsPath);
      status.port = port;
      status.docsPath = plan.docsPath;
      entry.path = plan.path ?? '/';
    }
    status.command = redact(
      [plan.executable, ...plan.args].map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' '),
    );
    guard();
    status.phase = 'confirming';
    if (!(await this.options.confirm(request, detection, plan))) throw Error('已取消启动。');
    guard();
    await this.recheck(root, provider, detection);
    if ((await this.options.root(request)) !== root || (await realpath(plan.cwd)) !== cwd) throw changed();
    guard();
    reserved.release();
    this.spawn(entry, plan, port, home);
  }

  private async recheck(root: string, provider: RuntimeProvider, det: RuntimeDetection) {
    const choices = await provider.inspect(root);
    if (
      !choices.some(
        (d) => d.kind === det.kind && d.entry === det.entry && d.fingerprint === det.fingerprint && !d.unavailable,
      )
    )
      throw changed();
  }

  private spawn(entry: Entry, plan: RuntimeLaunchPlan, port: number, home: string) {
    const {
      status,
      controller: { signal },
    } = entry;
    status.phase = 'starting';
    const ipc = plan.ready === 'ipc';
    const bridge =
      entry.request.kind === 'electron' &&
      entry.request.desktop === true &&
      plan.ready === 'process' &&
      plan.windowBridge;
    const child = (entry.child = spawn(plan.executable, plan.args, {
      cwd: plan.cwd,
      env: scopedEnv(previewEnvironment(plan.executable, home), plan, home, port),
      detached: process.platform !== 'win32',
      shell: false,
      windowsHide: true,
      stdio: ipc
        ? ['ignore', 'pipe', 'pipe', 'ipc']
        : bridge
          ? ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']
          : ['ignore', 'pipe', 'pipe'],
    }));
    const muteLogs = collectLogs(child, status.logs);
    if (bridge) {
      try {
        entry.probe = new WindowProbe(child, status, entry.guard!, signal, muteLogs);
      } catch {
        status.window = 'manual';
      }
    }
    child.once('error', (e) => this.fail(entry, e));
    child.once('exit', (code) => {
      if (signal.aborted) return;
      if (code !== null) status.exitCode = code;
      if (code !== 0 || (status.web && status.phase === 'starting')) {
        this.fail(entry, Error('运行进程已退出' + (code === null ? '' : '（' + code + '）') + '，请查看日志。'));
      } else void this.finish(entry, 'exited');
    });
    const check = () => {
      if (signal.aborted) return false;
      try {
        entry.guard?.();
        return true;
      } catch (error) {
        this.fail(entry, error);
        return false;
      }
    };
    entry.watch = setInterval(check, 1000);
    entry.watch.unref();
    entry.deadline = setTimeout(() => this.fail(entry, Error('运行超时，已停止服务。')), plan.timeoutMs ?? 30_000);
    const ready = () => {
      if (!check()) return;
      if (plan.ready !== 'exit') clearTimeout(entry.deadline);
      status.phase = 'running';
      entry.notifyReady?.();
      entry.notifyReady = undefined;
    };
    child.once('spawn', () => {
      if (signal.aborted) return;
      status.startedAt = Date.now();
      if (plan.ready === 'process' || plan.ready === 'exit') ready();
      if (plan.ready === 'http') void waitForHttp(port, entry.path!, signal).then(ready, (e) => this.fail(entry, e));
    });
    if (ipc)
      child.once('message', (message: { ready?: boolean; base?: string } | null) => {
        if (!message?.ready || typeof message.base !== 'string')
          return this.fail(entry, Error('开发服务没有返回本机路径。'));
        try {
          localPath(port, message.base);
          entry.path = message.base;
          ready();
        } catch (e) {
          this.fail(entry, e);
        }
      });
  }
}
