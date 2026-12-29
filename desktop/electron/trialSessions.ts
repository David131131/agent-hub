import { tr } from '../src/i18n/index.js';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';
import { reviewRecord } from '../../src/core/review.js';
import { distribution, trackedPaths, type Distribution } from './desktopChecks/distribution.js';
import { ReplayFailure } from './desktopChecks/replayFiles.js';
import { randomUUID } from 'node:crypto';
import { redact } from './runtime/process.js';
import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';
import { RuntimeManager, webProvider } from './runtime/manager.js';
import { pythonProvider } from './runtime/python/index.js';
import { electronProvider } from './runtime/electron/index.js';
import type { RuntimeOptions } from './runtime/contract.js';
import type { RuntimeRequest, RuntimeStatus } from '../src/shared/runtime.js';
import type { DevPageRequest, PreviewBounds, PreviewSource } from '../src/shared/previews.js';
import type { RecordTrialFailure } from './trialResidue.js';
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
  origin?: string;
  validate?: () => Promise<void>;
  manager: RuntimeManager;
  initial: RuntimeStatus;
  innerId?: string;
  preparation?: Promise<void>;
  closing?: Promise<void>;
};
const cancelled = () => new ReplayFailure('cancelled', '试运行已取消，请重新打开成果。');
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
    private readonly origin?: (source: PreviewSource) => Promise<string | undefined>,
    private readonly onTrialFailure?: RecordTrialFailure,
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
        await trial.validate?.();
        trial.controller.signal.throwIfAborted();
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
        const trial = [...this.trials.values()].find(
          (t) => t.source.dir === target.dir && t.source.runId === target.runId,
        );
        const signal = trial?.controller.signal;
        if (!level || !signal || signal.aborted) return false;
        const details = [
          target.runId ? tr("待审阅版本的临时副本 · ") + target.runId : tr("当前项目 · ") + target.dir,
          plan.cwd,
          [plan.executable, ...plan.args].map((a) => JSON.stringify(a)).join(' '),
          tr("当前权限 · ") + ({ ask: tr("请求批准"), auto: tr("自动批准"), full: tr("完全访问") }[level] ?? level),
          detection.kind === 'electron'
            ? tr("这会打开独立桌面应用。临时用户目录不能阻止应用访问真实数据库或其他应用。")
            : '',
          target.desktop ? tr("这次启动会启用桌面验收通道，仅连接本次应用。执行步骤和截取窗口前还需单独确认。") : '',
          tr("以当前用户身份运行本地代码。即使使用临时目录，程序仍可能读写文件、联网或调用外部服务。请仅启动你信任的项目。"),
        ]
          .filter(Boolean)
          .join('\n\n');
        const answer = await this.prompt(parent, {
          type: 'warning',
          message: tr("试运行 {0}？", detection.title),
          detail: details,
          signal,
          buttons: [tr("取消"), tr("信任并启动")],
          cancelId: 0,
          defaultId: 0,
        });
        if (answer.response === 1 && !signal.aborted) {
          await trial.validate?.();
          await trial.copy?.verify?.();
        }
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
  private async prepareCopy(
    t: Trial,
    electron = false,
    replay?: { installation: Distribution; head: string; validate: () => Promise<void> },
  ) {
    const src = await this.resolve(t.source);
    const signal = t.controller.signal;
    signal.throwIfAborted();
    const owner = this.visible();
    const choice = await this.prompt(owner, {
      type: 'question',
      message: tr("创建待审阅版本的临时试运行副本？"),
      detail: [
        t.source.dir,
        t.source.runId,
        replay
          ? [
              tr("仅复制该候选提交中的项目文件和原项目已安装的 Electron ") +
                replay.installation.version +
                tr(" 标准运行文件，以及已核对的 ") +
                (replay.installation.dependencies?.count ?? 0) +
                tr(" 个纯 JavaScript 运行依赖。"),
              tr("来源目录 ") + replay.installation.project + '/node_modules',
              tr("不会安装依赖或执行安装脚本。复制不改动原项目和候选，总计最多 1 GB，结束后移除副本。运行时程序仍可读写本机文件或联网，请仅使用可信项目和脱敏数据。"),
            ].join('\n')
          : tr("会复制必要的项目文件和本地依赖，最多 1 GB。排除 Git 目录、普通链接、常用凭证和数据库文件，部分项目可能无法运行。停止后移除副本。"),
      ].join('\n'),
      buttons: [tr("取消"), tr("创建临时副本")],
      defaultId: 0,
      cancelId: 0,
      signal,
    });
    if (choice.response !== 1 || signal.aborted || this.visible() !== owner || src !== (await this.resolve(t.source)))
      throw cancelled();
    await replay?.validate();
    const copy = await trialCopy(
      src,
      signal,
      electron,
      replay
        ? {
            installation: replay.installation,
            tracked: await trackedPaths(src, replay.head, signal),
          }
        : undefined,
      this.onTrialFailure,
    );
    if (signal.aborted) {
      await copy.release();
      throw cancelled();
    }
    t.copy = copy;
    if ((await this.resolve(t.source)) !== src || signal.aborted) throw cancelled();
    await replay?.validate();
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
    return this.launch({ ...request });
  }
  startDesktopReplay(source: { dir: string; runId: string }, validate: () => Promise<void>): RuntimeStatus {
    if (!source.runId || typeof validate !== 'function') throw cancelled();
    return this.launch({ dir: source.dir, runId: source.runId, desktop: true, kind: 'electron' }, validate);
  }
  private launch(
    request: RuntimeRequest | { dir: string; runId: string; kind: 'electron'; desktop: true },
    validate?: () => Promise<void>,
  ): RuntimeStatus {
    this.visible();
    const { dir, runId, kind } = request;
    if ([...this.trials.values()].some((s) => s.source.dir === dir)) throw new Error('当前项目已有试运行，请先停止。');
    if (this.trials.size >= 12) throw Error('请先停止不再使用的试运行。');
    const id = randomUUID();
    const initial: RuntimeStatus = { id, kind, phase: 'checking', logs: [], web: false };
    const t: Launch = {
      validate,
      desktop: request.desktop,
      source: { dir, runId },
      controller: new AbortController(),
      initial,
      manager: this.manager,
    };
    this.trials.set(id, t);
    t.preparation = this.prepare(t, 'fingerprint' in request ? request : undefined).catch((error) => {
      if (t.controller.signal.aborted) return;
      t.initial = {
        ...initial,
        phase: 'failed',
        error: redact(error instanceof Error ? error.message : '准备试运行失败。'),
      };
      if (t.validate && error instanceof ReplayFailure) Object.assign(t.initial, { replayCode: error.code });
      void this.finish(t, t.initial);
    });
    return initial;
  }
  private async prepareReplay(t: Launch) {
    const { dir, runId } = t.source;
    const verify = t.validate;
    if (!runId || !verify || !t.desktop) throw cancelled();
    const signal = t.controller.signal;
    await verify();
    const candidate = await this.resolve(t.source);
    const project = this.sessions.previewRoot(dir);
    const identity = projectKey(candidate);
    const record = reviewRecord(runId);
    if (record.run.mode !== 'worktree' || record.d.outcome !== 'pending' || record.run.reviewRoot !== project)
      throw Error('只能对待审阅的 Git 工作树复验。');
    const { head } = record.range;
    const mode = this.options.permission(t.source);
    const installation = await distribution(project, candidate, head, signal);
    const validate = (t.validate = async () => {
      signal.throwIfAborted();
      await verify();
      assertProject(project, record.identity);
      assertProject(candidate, identity);
      const current = reviewRecord(runId);
      if (
        !mode ||
        this.options.permission(t.source) !== mode ||
        current.range.head !== head ||
        current.run.reviewRoot !== project ||
        current.run.mode !== 'worktree' ||
        current.d.outcome !== 'pending'
      )
        throw cancelled();
      signal.throwIfAborted();
    });
    await validate();
    await this.prepareCopy(t, true, { installation, head, validate });
    signal.throwIfAborted();
    const rows = await t.manager.detect(t.source);
    const next = rows.find((row) => row.kind === 'electron' && row.entry === installation.entry);
    if (!next || next.unavailable) throw Error(next?.unavailable || '临时副本未通过 Electron 入口和依赖复查。');
    await validate();
    this.visible();
    t.innerId = (
      await t.manager.start({ dir, runId, kind: 'electron', desktop: true, fingerprint: next.fingerprint })
    ).id;
  }
  private async prepare(t: Launch, request?: RuntimeRequest) {
    const signal = t.controller.signal;
    if (t.desktop && this.origin) {
      try {
        t.origin = await this.origin(t.source);
      } catch {
        /* An unknown origin disables repair, not the trial. */
      }
      signal.throwIfAborted();
    }
    if (!request) return this.prepareReplay(t);
    let target = request;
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
    if (
      !t?.desktop ||
      !t.innerId ||
      t.controller.signal.aborted ||
      t.initial.kind !== 'electron' ||
      t.source.dir !== source.dir ||
      t.source.runId !== source.runId ||
      this.status(id).phase !== 'running'
    )
      throw Error('请在当前项目启用桌面验收并重新试运行。');
    this.visible();
    const innerId = t.innerId;
    const probe = t.manager.windowProbe(innerId);
    const signal = AbortSignal.any([t.controller.signal, probe.signal]);
    return {
      probe,
      signal,
      origin: t.origin,
      validate: async () => {
        signal.throwIfAborted();
        await this.resolve(t.source);
        await t.validate?.();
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
  async stop(id: string, reason?: string) {
    const t = this.trials.get(id);
    if (!t) return;
    await this.finish(t, { ...t.initial, phase: 'stopped', ...(reason ? { error: reason } : {}) });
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
  async closeAll(reason?: string) {
    this.closePage();
    const jobs = [...this.trials.keys()].map((id) => this.stop(id, reason));
    const manager = this.manager;
    this.manager = new RuntimeManager(this.options);
    const disposed = Promise.resolve(manager.dispose());
    await Promise.allSettled([...jobs, ...this.pending, disposed]);
  }
}
