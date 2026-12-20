import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserCheck, BrowserStep, CheckCommand, CheckRequest } from '../../src/shared/checks.js';
import type { BrowserProbe } from './contract.js';
import { runScenarios } from './scenarios.js';
import { visualChecks, parseVision, visionPrompt } from './vision.js';
import { redact } from '../runtime/process.js';

type Options = Pick<CheckRequest, 'goal' | 'devices' | 'schemes' | 'interact' | 'vision' | 'fullPage' | 'runId'>;
export type InspectImage = (png: Uint8Array, prompt: string, signal: AbortSignal) => Promise<string>;

const live = new Set(['running', 'paused', 'manual', 'confirming']);
const cap = 8 * 1024 * 1024;

// Own exactly one isolated view. No selectors, page text, screenshots or DOM ids
// are included in polling responses. A shot is fetched separately by its opaque id.
export class CheckRun {
  readonly shots = new Map<string, Uint8Array>();
  readonly report: BrowserCheck;
  private readonly controller = new AbortController();
  private probe?: BrowserProbe;
  private bytes = 0;
  private sequence = Promise.resolve();
  private requestedPause = false;
  private wake?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private closing = false;

  constructor(
    private options: Options,
    title: string,
    rounds = 0,
  ) {
    this.report = {
      id: randomUUID(),
      startedAt: Date.now(),
      phase: 'confirming',
      steps: [],
      title,
      rounds,
      runId: options.runId,
    };
  }

  get active() {
    return live.has(this.report.phase);
  }
  get signal() {
    return this.controller.signal;
  }
  private stop = () => this.cancel();

  cancel(message = '已停止网页验收。') {
    if (!this.active) return;
    this.report.phase = 'stopped';
    this.report.message = message;
    this.controller.abort();
    void this.probe?.dispose().catch(() => {});
    this.wake?.();
  }

  async control(command: CheckCommand) {
    if (!this.active) return;
    if (command === 'stop') {
      this.cancel();
      return;
    }
    if (!this.probe || this.report.phase === 'confirming' || this.closing) throw Error('当前阶段不能切换操作权。');
    if (command !== 'resume') this.requestedPause = true;
    const task = this.sequence.then(async () => {
      if (!this.active || this.closing) return;
      const manual = command !== 'resume';
      await this.probe?.takeover?.(manual);
      if (!this.active) return;
      this.report.phase = command === 'takeover' ? 'manual' : manual ? 'paused' : 'running';
      this.requestedPause = manual;
      if (!manual) this.wake?.();
    });
    this.sequence = task.catch(() => this.cancel('操作权切换失败，请重新验收。'));
    return task;
  }

  private checkpoint = async () => {
    this.signal.throwIfAborted();
    while (this.requestedPause) {
      await this.sequence;
      this.signal.throwIfAborted();
      if (this.requestedPause)
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      this.wake = undefined;
      this.signal.throwIfAborted();
    }
    this.probe?.signal.throwIfAborted();
  };

  // A handoff invalidates in-flight CDP operations. Retry only read operations
  // and device configuration, never repeat a click or input after a takeover.
  private async read<T>(work: () => Promise<T>): Promise<T> {
    while (true) {
      await this.checkpoint();
      try {
        return await work();
      } catch (error) {
        if (!this.requestedPause) throw error;
      }
    }
  }

  private emit = (step: BrowserStep) => {
    if (!this.active) return;
    const steps = this.report.steps;
    const last = steps.at(-1);
    const next = {
      ...step,
      ...(step.kind === 'function' ? { device: this.options.devices.at(-1), scheme: this.options.schemes.at(-1) } : {}),
      title: redact(step.title).slice(0, 120),
      detail: step.detail && redact(step.detail),
    };
    if (last?.state === 'running' && last.kind === next.kind && last.title === next.title)
      steps[steps.length - 1] = next;
    else if (steps.length < 120) steps.push(next);
  };

  retain(png?: Uint8Array) {
    if (!png?.byteLength || this.bytes + png.byteLength > cap) return;
    const shot = randomUUID();
    this.bytes += png.byteLength;
    this.shots.set(shot, png);
    return shot;
  }

  private async inspect(probe: BrowserProbe, review?: InspectImage) {
    const { devices, schemes, interact, vision, goal } = this.options;
    let first = true;
    for (const device of devices)
      for (const scheme of schemes) {
        await this.checkpoint();
        const item = {
          device,
          scheme,
          kind: 'page' as const,
          title:
            { desktop: '桌面', tablet: '平板', phone: '手机' }[device] + (scheme === 'dark' ? ' · 深色' : ' · 浅色'),
        };
        this.emit({ ...item, state: 'running' });
        // The newly attached compositor can still be initializing. Reapply the
        // idempotent device settings once if the view is alive, never an action.
        try {
          await this.read(() => probe.viewport(device, scheme));
        } catch {
          await delay(120, undefined, { signal: this.signal });
          await this.read(() => probe.viewport(device, scheme));
        }
        await this.checkpoint();
        const page = await this.read(() => probe.observe());
        await this.checkpoint();
        let shot: string | undefined;
        let detail = page.sensitive ? '可能含有敏感信息，未截图。' : '';
        if (!page.sensitive) {
          const png = await this.read(() => probe.capture(this.options.fullPage)).catch(() => undefined);
          shot = this.retain(png);
          if (!shot) detail = '截图不可用或超出本次容量限制。';
        }
        this.emit({
          ...item,
          state: shot ? 'passed' : 'skipped',
          shot,
          detail: detail || (this.options.fullPage ? '整页截图 · 视口 ' : '') + page.width + ' × ' + page.height,
        });
        for (const step of visualChecks(page)) this.emit({ ...step, device, scheme });
        if (first && vision) {
          await this.checkpoint();
          const title = '模型检查首张截图';
          if (!shot || !review)
            this.emit({ title, kind: 'model', state: 'skipped', detail: '没有可用的截图或视觉成员。' });
          else {
            this.emit({ title, kind: 'model', state: 'running' });
            try {
              const text = await review(this.shots.get(shot)!, visionPrompt(goal ?? ''), this.signal);
              const results = parseVision(text);
              for (const [i, step] of results.entries())
                this.emit({ ...step, title: i === 0 ? title : step.title, device, scheme });
            } catch {
              this.emit({
                title,
                kind: 'model',
                state: 'skipped',
                detail: '未完成模型复核。请检查授权、接收成员或项目预算。',
              });
            }
          }
        }
        first = false;
      }
    await this.checkpoint();
    if (interact) {
      if ((await this.read(() => probe.observe())).sensitive) {
        this.emit({ kind: 'function', title: '功能交互', state: 'attention', detail: '发现敏感字段，请手动操作。' });
      } else {
        await runScenarios(probe, { signal: this.signal, checkpoint: this.checkpoint, goal, emit: this.emit });
      }
    } else this.emit({ kind: 'function', title: '功能交互', state: 'skipped', detail: '未启用自动操作。' });
    await delay(160, undefined, { signal: this.signal });
    await this.checkpoint();
    const issues = probe.issues();
    for (const kind of ['console', 'network'] as const) {
      const found = issues.filter((i) => i.kind === kind);
      this.emit({
        kind,
        title: kind === 'console' ? '控制台错误' : '页面请求错误',
        state: found.length ? 'failed' : 'passed',
        detail: found.length
          ? found
              .slice(0, 3)
              .map((i) => redact(i.detail))
              .join('\n')
          : '检查期间未捕获错误。',
      });
    }
  }

  async run(
    probe: BrowserProbe,
    authorize: (signal: AbortSignal) => Promise<boolean>,
    review?: InspectImage,
    outer?: AbortSignal,
  ) {
    if (this.probe || this.closing) throw Error('验收已开始。');
    this.probe = probe;
    probe.signal.addEventListener('abort', this.stop, { once: true });
    outer?.addEventListener('abort', this.stop, { once: true });
    this.timer = setTimeout(() => this.cancel('网页验收超时，已停止。'), 180000);
    try {
      if (probe.signal.aborted || outer?.aborted || this.signal.aborted || !(await authorize(this.signal))) {
        this.cancel('已取消网页验收。');
        return;
      }
      await this.checkpoint();
      this.report.phase = 'running';
      await this.inspect(probe, review);
      this.signal.throwIfAborted();
      this.report.phase = this.report.steps.some((s) => s.state === 'failed')
        ? 'failed'
        : this.report.steps.some((s) => s.state !== 'passed')
          ? 'incomplete'
          : 'passed';
    } catch {
      if (this.active) {
        this.report.phase = 'incomplete';
        this.report.message = '页面状态已改变或检查无法完成，请核对页面后重试。';
      }
    } finally {
      this.closing = true;
      clearTimeout(this.timer);
      probe.signal.removeEventListener('abort', this.stop);
      outer?.removeEventListener('abort', this.stop);
      for (const step of this.report.steps)
        if (step.state === 'running' || step.state === 'pending') step.state = 'skipped';
      this.report.endedAt = Date.now();
      this.controller.abort();
      await this.sequence;
      await probe.dispose().catch(() => {});
      this.probe = undefined;
    }
  }
}
