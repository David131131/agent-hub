import type { DevPageStatus } from '../src/shared/previews.js';
import { inspectDev } from './devPreviewConfig.js';
import { RuntimeManager, webProvider } from './runtime/manager.js';
import { addLog } from './runtime/process.js';

export { previewEnvironment, nodeExecutable } from './runtime/nodeHost.js';
export type DevAccess = {
  root: () => Promise<string>;
  permission: () => string | undefined;
  confirm: (details: { root: string; command: string; mode: string; framework: string }) => Promise<boolean>;
};

// The legacy file preview waits for readiness and owns one service. It shares
// process ownership, environment, logging and cancellation with the console.
export class DevServer {
  private manager?: RuntimeManager;
  private id?: string;
  private closed = false;
  private cleanup?: Promise<void>;
  private error?: string;
  private readonly messages: string[] = [];

  constructor(private readonly onFailure: (message: string) => void) {}

  get status(): DevPageStatus {
    const state = this.id ? this.manager?.status(this.id) : undefined;
    const error = this.error ?? state?.error;
    return {
      phase: error ? 'error' : state?.phase === 'running' ? 'running' : 'starting',
      command: state?.command ?? '',
      logs: [...(state?.logs ?? []), ...this.messages].slice(-80),
      error,
    };
  }

  log(text: string) {
    for (const line of text.slice(-8192).split(/[\r\n]+/)) addLog(this.messages, line);
  }

  stop() {
    if (this.closed) return this.cleanup;
    this.closed = true;
    return (this.cleanup = this.manager?.dispose());
  }

  async start(access: DevAccess) {
    try {
      const dir = await access.root();
      const mode = access.permission();
      if (!mode || !['ask', 'auto', 'full'].includes(mode)) throw Error('项目权限已变化，请重新确认。');
      const { dev, fingerprint } = await inspectDev(dir);
      if (!dev || !fingerprint || dev.unavailable) throw Error(dev?.unavailable || '当前项目不支持启动开发预览。');
      if (this.closed) throw Error('开发预览已停止。');
      const manager = (this.manager = new RuntimeManager({
        providers: [webProvider],
        root: async () => {
          if ((await access.root()) !== dir) throw Error('项目已变化，请重新确认。');
          return dir;
        },
        permission: () => (access.permission() === mode ? mode : undefined),
        confirm: async (_request, _detection, plan) =>
          access.confirm({
            root: dir,
            framework: dev.framework,
            mode,
            command: [plan.executable, ...plan.args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' '),
          }),
      }));
      const id = (this.id = (await manager.start({ dir, kind: 'vite', fingerprint })).id);
      const { url, port, signal } = await manager.waitForWeb(id);
      if (this.closed || signal.aborted) throw Error('开发预览已停止。');
      signal.addEventListener(
        'abort',
        () => {
          if (this.closed) return;
          this.error = manager.status(id).error || '开发服务已退出，请查看日志。';
          this.onFailure(this.error);
        },
        { once: true },
      );
      this.log('就绪 · ' + url);
      return { url, port };
    } catch (e) {
      this.error = (e as Error).message;
      this.stop();
      throw e;
    }
  }
}
