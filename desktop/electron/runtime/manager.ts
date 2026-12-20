import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { projectKey } from '../../../src/core/projectIdentity.js';
import type { PreviewSource } from '../../src/shared/previews.js';
import type { RuntimeDetection, RuntimeRequest, RuntimeStatus } from '../../src/shared/runtime.js';
import { host } from '../devPreviewConfig.js';
import { previewEnvironment } from '../devServer.js';
import type { RuntimeManagerApi, RuntimeOptions, RuntimeProvider, RuntimeLaunchPlan } from './contract.js';
import { collectLogs, contains, localPath, redact, reservePort, scopedEnv, terminate, waitForHttp } from './process.js';
export { webProvider } from './web.js';

type Entry = {
  request: RuntimeRequest;
  status: RuntimeStatus;
  controller: AbortController;
  child?: ChildProcess;
  home?: string;
  path?: string;
  watch?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  cleanup?: Promise<void>;
  guard?: () => void;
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
    const active = [...this.entries.values()].filter((e) => !e.controller.signal.aborted);
    if (active.length >= 12) throw Error('同时运行的服务已达上限，请先停止不需要的服务。');
    for (const [id, e] of this.entries) {
      if (this.entries.size < 64) break;
      if (e.controller.signal.aborted) this.entries.delete(id);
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
    return { url: localPath(port, docs ? docsPath : entry.path), port, signal: entry.controller.signal };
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

  dispose() {
    this.disposed = true;
    for (const entry of this.entries.values()) void this.finish(entry, 'stopped');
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
      if (entry.home)
        await rm(entry.home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
          entry.status.logs.push('临时运行目录清理失败，请检查系统权限。');
        });
      entry.status.phase = phase;
      entry.child = undefined;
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
    entry.guard = () => {
      signal.throwIfAborted();
      if (projectKey(root) !== identity || this.options.permission(request) !== mode) throw changed();
    };
    const found = (await this.inspect(root)).find(
      ({ detection: d }) => d.kind === request.kind && d.fingerprint === request.fingerprint,
    );
    entry.guard();
    if (!found) throw changed();
    const { provider, detection } = found;
    if (detection.unavailable) throw Error(detection.unavailable);
    status.web = detection.web;
    const reserved = await reservePort(signal);
    const { port } = reserved;
    const home = await mkdtemp(join(await realpath(tmpdir()), 'agent-hub-runtime-'));
    if (signal.aborted) {
      await rm(home, { recursive: true, force: true });
      return;
    }
    entry.home = home;
    const plan = await provider.prepare({ root, home, host, port, signal }, detection);
    entry.guard();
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
    entry.guard();
    status.phase = 'confirming';
    if (!(await this.options.confirm(request, detection, plan))) throw Error('已取消启动。');
    entry.guard();
    await this.recheck(root, provider, detection);
    if ((await realpath(plan.cwd)) !== cwd) throw changed();
    entry.guard();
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
    const child = (entry.child = spawn(plan.executable, plan.args, {
      cwd: plan.cwd,
      env: scopedEnv(previewEnvironment(plan.executable, home), plan, home, port),
      detached: process.platform !== 'win32',
      shell: false,
      windowsHide: true,
      stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    }));
    collectLogs(child, status.logs);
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
