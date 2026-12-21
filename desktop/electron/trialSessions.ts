import { randomUUID } from 'node:crypto';
import { redact } from './runtime/process.js';
import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';
import { RuntimeManager, webProvider } from './runtime/manager.js';
import { pythonProvider } from './runtime/python/index.js';
import { electronProvider } from './runtime/electron/index.js';
import type { RuntimeOptions } from './runtime/contract.js';
import type { RuntimeRequest, RuntimeStatus } from '../src/shared/runtime.js';
import type { DevPageRequest, PreviewBounds, PreviewSource } from '../src/shared/previews.js';
import { trialCopy } from './trialCopy.js';
import { resolvePreviewRoot } from './projectPreview.js';
import type { ProjectSessions } from './sessions.js';
import type { PageView } from './pageView.js';

type Trial = {
  source: PreviewSource;
  controller: AbortController;
  copy?: Awaited<ReturnType<typeof trialCopy>>;
  view?: string;
  copying?: Promise<string>;
  releasing?: Promise<void>;
};
type Launch = Trial & {
  desktop?: boolean;
  manager: RuntimeManager;
  initial: RuntimeStatus;
  innerId?: string;
  preparation?: Promise<void>;
  closing?: Promise<void>;
};
const cancelled = () => new Error('试运行已取消，请重新打开成果。');
export class TrialSessions {
  private trials = new Map<string, Launch>();
  private finished = new Map<string, RuntimeStatus>();
  private pending = new Set<Promise<void>>();
  private latestView?: string;
  private legacy?: Trial;
  private manager: RuntimeManager;
  private readonly options: RuntimeOptions;

  constructor(
    private sessions: ProjectSessions,
    private page: PageView,
    private win: () => BrowserWindow | null,
    private readonly prompt: (owner: BrowserWindow, options: MessageBoxOptions) => Promise<{ response: number }> = (
      owner,
      options,
    ) => dialog.showMessageBox(owner, options),
  ) {
    this.options = {
      providers: [webProvider, pythonProvider, electronProvider],
      root: async (source) => {
        const original = await this.resolve(source);
        if (!source.runId) return original;
        const trial = [...this.trials.values()].find(
          (t) => t.source.dir === source.dir && t.source.runId === source.runId && t.copy,
        );
        if (!trial?.copy || trial.controller.signal.aborted) throw cancelled();
        return trial.copy.target;
      },
      permission: (source) => {
        try {
          this.sessions.previewRoot(source.dir);
        } catch {
          return undefined;
        }
        return this.sessions.states.find((s) => s.path === source.dir)?.permissionMode;
      },
      confirm: async (target, detection, plan) => {
        const parent = this.visible();
        const level = this.options.permission(target);
        const signal = [...this.trials.values()].find(
          (t) => t.source.dir === target.dir && t.source.runId === target.runId,
        )?.controller.signal;
        if (!level || !signal || signal.aborted) return false;
        const details = [
          target.runId ? '待审阅版本的临时副本 · ' + target.runId : '当前项目 · ' + target.dir,
          plan.cwd,
          [plan.executable, ...plan.args].map((a) => JSON.stringify(a)).join(' '),
          '当前权限 · ' + ({ ask: '每次询问', auto: '帮我批准', full: '完全访问' }[level] ?? level),
          detection.kind === 'electron'
            ? '这会打开独立桌面应用。临时用户目录不能阻止应用访问真实数据库或其他应用。'
            : '',
          target.desktop ? '这次启动会启用桌面验收通道，仅连接本次应用。执行步骤和截取窗口前还需单独确认。' : '',
          '以当前用户身份运行本地代码。即使使用临时目录，程序仍可能读写文件、联网或调用外部服务。请仅启动你信任的项目。',
        ]
          .filter(Boolean)
          .join('\n\n');
        const answer = await this.prompt(parent, {
          type: 'warning',
          message: '试运行 ' + detection.title + '？',
          detail: details,
          signal,
          buttons: ['取消', '信任并启动'],
          cancelId: 0,
          defaultId: 0,
        });
        return (
          answer.response === 1 &&
          !signal.aborted &&
          this.visible() === parent &&
          level === this.options.permission(target)
        );
      },
    };
    this.manager = new RuntimeManager(this.options);
  }

  private visible() {
    const w = this.win();
    if (!w || w.isDestroyed() || !w.isVisible() || w.isMinimized()) throw cancelled();
    return w;
  }
  private resolve(source: PreviewSource) {
    return resolvePreviewRoot(this.sessions.previewRoot(source.dir), source.runId);
  }
  private async prepareCopy(t: Trial, electron = false) {
    const src = await this.resolve(t.source);
    const signal = t.controller.signal;
    signal.throwIfAborted();
    const choice = await this.prompt(this.visible(), {
      type: 'question',
      message: '创建待审阅版本的临时试运行副本？',
      detail: [
        t.source.dir,
        t.source.runId,
        '会复制必要的项目文件和本地依赖，最多 1 GB。排除 Git 目录、普通链接、常用凭证和数据库文件，部分项目可能无法运行。停止后移除副本。',
      ].join('\n'),
      buttons: ['取消', '创建临时副本'],
      defaultId: 0,
      cancelId: 0,
      signal,
    });
    if (choice.response !== 1 || signal.aborted || src !== (await this.resolve(t.source))) throw cancelled();
    const copy = await trialCopy(src, signal, electron);
    if (signal.aborted) {
      await copy.release();
      throw cancelled();
    }
    t.copy = copy;
    if ((await this.resolve(t.source)) !== src || signal.aborted) throw cancelled();
    return copy.target;
  }
  private track(cleanup: Promise<void>) {
    this.pending.add(cleanup);
    const done = () => this.pending.delete(cleanup);
    void cleanup.then(done, done);
    return cleanup;
  }
  private release(t: Trial, closed?: Promise<void>) {
    if (t.releasing) return t.releasing;
    t.controller.abort();
    if (t === this.legacy) this.legacy = undefined;
    const cleanup = closed ?? (t.view ? this.page.close(t.view) : undefined);
    return (t.releasing = this.track(
      (async () => {
        await cleanup?.catch(() => {});
        await t.copying?.catch(() => {});
        await t.copy?.release().catch(() => {
          console.warn('临时试运行副本清理失败');
        });
      })(),
    ));
  }
  async detect(source: PreviewSource) {
    const root = await this.resolve(source);
    const rows = await Promise.all(this.options.providers.map((provider) => provider.inspect(root)));
    return rows.flat().map((row) => {
      if (!source.runId) return row;
      if (row.unavailable)
        return {
          ...row,
          unavailable: row.unavailable + ' 候选版本可能不带本地依赖。请先静态查看，或采纳后在当前项目试运行。',
        };
      const needsLinks =
        (row.kind === 'electron' && row.entry.startsWith('.vite/')) ||
        (process.platform !== 'win32' && ['venv', '.venv'].includes(row.details?.[0] ?? ''));
      return needsLinks
        ? { ...row, unavailable: '此环境依赖无法安全复制的运行目录或链接。请审阅采纳后，在当前项目中运行。' }
        : row;
    });
  }
  // Issue the public ID before even the copy prompt. The renderer can cancel
  // preparation exactly as it would cancel a running process.
  start(request: RuntimeRequest): RuntimeStatus {
    this.visible();
    const { dir, runId, kind } = request;
    if ([...this.trials.values()].some((s) => s.source.dir === dir)) throw new Error('当前项目已有试运行，请先停止。');
    if (this.trials.size >= 12) throw Error('请先停止不再使用的试运行。');
    const id = randomUUID();
    const initial: RuntimeStatus = { id, kind, phase: 'checking', logs: [], web: false };
    const t: Launch = { desktop: request.desktop, source: { dir, runId }, controller: new AbortController(), initial, manager: this.manager };
    this.trials.set(id, t);
    t.preparation = this.prepare(t, request).catch((error) => {
      if (t.controller.signal.aborted) return;
      t.initial = {
        ...initial,
        phase: 'failed',
        error: redact(error instanceof Error ? error.message : '准备试运行失败。'),
      };
      void this.finish(t, t.initial);
    });
    return initial;
  }
  private async prepare(t: Launch, request: RuntimeRequest) {
    let target = request;
    const signal = t.controller.signal;
    if (request.runId) {
      const selected = (await this.detect(t.source)).find(
        (d) => d.kind === request.kind && d.fingerprint === request.fingerprint,
      );
      if (!selected || selected.unavailable) throw cancelled();
      signal.throwIfAborted();
      await this.prepareCopy(t, request.kind === 'electron');
      const choices = await t.manager.detect(t.source);
      const next = choices.find((d) => d.kind === selected.kind && d.entry === selected.entry);
      if (!next || next.unavailable)
        throw new Error(next?.unavailable || '试运行副本缺少依赖或入口，原候选版本已保留。');
      target = { ...request, fingerprint: next.fingerprint };
    }
    signal.throwIfAborted();
    this.visible();
    t.innerId = (await t.manager.start(target)).id;
  }
  private finish(t: Launch, state: RuntimeStatus) {
    if (t.closing) return t.closing;
    t.controller.abort();
    const id = t.initial.id;
    this.finished.set(id, state);
    if (this.finished.size > 64) this.finished.delete(this.finished.keys().next().value!);
    t.closing = this.track(
      (async () => {
        try {
          await t.preparation;
          if (t.innerId) await t.manager.stop(t.innerId);
        } finally {
          await this.release(t);
          this.trials.delete(id);
        }
      })(),
    );
    return t.closing;
  }
  status(id: string): RuntimeStatus {
    const t = this.trials.get(id);
    const last = this.finished.get(id);
    if (last) return last;
    if (!t) throw cancelled();
    if (!t.innerId) return t.initial;
    const state = { ...t.manager.status(t.innerId), id };
    if (['failed', 'exited', 'stopped'].includes(state.phase)) void this.finish(t, state);
    return state;
  }
  // Bind the opaque public runtime ID to the exact launch, never to a title or a PID from the renderer.
  desktopTarget(id: string, source: PreviewSource) {
    const t = this.trials.get(id);
    if (!t?.desktop || !t.innerId || t.controller.signal.aborted || t.initial.kind !== 'electron' ||
        t.source.dir !== source.dir || t.source.runId !== source.runId || this.status(id).phase !== 'running')
      throw Error('请在当前项目启用桌面验收并重新试运行。');
    this.visible();
    const innerId = t.innerId;
    const probe = t.manager.windowProbe(innerId);
    const signal = AbortSignal.any([t.controller.signal, probe.signal]);
    return {
      probe, signal,
      validate: async () => {
        signal.throwIfAborted();
        await this.resolve(t.source);
        signal.throwIfAborted();
        this.visible();
        if (this.trials.get(id) !== t || t.manager.windowProbe(innerId) !== probe) throw cancelled();
      },
    };
  }

  async show(id: string, token: string, bounds: PreviewBounds, docs?: boolean) {
    const t = this.trials.get(id);
    if (!t?.innerId) throw cancelled();
    this.latestView = token;
    await this.resolve(t.source);
    if (t.controller.signal.aborted || this.latestView !== token) throw cancelled();
    t.view = token;
    return this.page.showRuntime(this.visible(), token, bounds, t.manager.webEndpoint(t.innerId, docs), t.source);
  }
  async stop(id: string) {
    const t = this.trials.get(id);
    if (!t) return;
    await this.finish(t, { ...t.initial, phase: 'stopped' });
  }
  async stopProject(dir: string) {
    const jobs = [...this.trials.values()].filter((t) => t.source.dir === dir).map((t) => this.stop(t.initial.id));
    if (this.legacy?.source.dir === dir) jobs.push(this.release(this.legacy));
    await Promise.all(jobs);
  }
  async startVite(request: DevPageRequest) {
    this.closePage();
    const t: Trial = { source: request, view: request.token, controller: new AbortController() };
    this.legacy = t;
    try {
      if (request.runId) t.copying = this.prepareCopy(t);
      const root = await t.copying;
      t.controller.signal.throwIfAborted();
      await this.page.startDev(
        this.visible(),
        request,
        async () => {
          const original = await this.resolve(request);
          t.controller.signal.throwIfAborted();
          return root ?? original;
        },
        () => this.options.permission(request),
      );
    } catch (error) {
      this.release(t);
      throw error;
    }
  }
  closePage(token?: string) {
    if (!token || this.latestView === token) this.latestView = undefined;
    const cleanup = this.page.close(token);
    if (this.legacy && (!token || this.legacy.view === token)) this.release(this.legacy, cleanup);
    else if (cleanup) this.track(cleanup);
  }
  get busy() {
    return !!(this.trials.size || this.legacy || this.pending.size);
  }
  async closeAll() {
    this.closePage();
    const jobs = [...this.trials.keys()].map((id) => this.stop(id));
    const manager = this.manager;
    this.manager = new RuntimeManager(this.options);
    const disposed = Promise.resolve(manager.dispose());
    await Promise.allSettled([...jobs, ...this.pending, disposed]);
  }
}
