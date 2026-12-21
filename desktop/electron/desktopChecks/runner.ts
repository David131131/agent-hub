import { randomUUID } from 'node:crypto';
import type { CheckCommand } from '../../src/shared/checks.js';
import type { DesktopCheck, DesktopCheckRequest, DesktopStep } from '../../src/shared/desktopChecks.js';
import { redact } from '../runtime/process.js';
import type { DesktopProbe } from './contract.js';

interface Target {
  probe: DesktopProbe;
  signal: AbortSignal;
  validate(): Promise<void>;
}

const timeout = 15_000;
const pauseMs = 360;
type EndState = 'passed' | 'failed' | 'incomplete' | 'stopped';

// Each run gets one consent and one immutable runtime binding. Revoking either
// invalidates in-flight results, including a delayed native approval or capture.
export class DesktopRun {
  readonly report: DesktopCheck;
  readonly shots = new Map<string, Uint8Array>();
  private readonly lifetime = new AbortController();
  private action?: AbortController;
  private timer?: NodeJS.Timeout;
  private index = 0;
  private verifyOnly = false;
  private changing = false;
  private started = false;
  private authorized = false;
  private bytes = 0;

  constructor(
    request: DesktopCheckRequest,
    private target: Target,
  ) {
    this.report = {
      ...request,
      id: randomUUID(),
      phase: 'confirming',
      message: '等待你确认检查范围',
      startedAt: Date.now(),
      steps: request.steps.map((s) => ({ ...s, state: 'pending' })),
    };
  }
  private closing?: Promise<void>;
  get active() {
    return this.report.endedAt === undefined;
  }
  private lost = () => {
    this.finish('stopped', '窗口或试运行已结束，请重新确认后再检查。');
    this.shots.clear();
  };

  async start(confirm: (signal: AbortSignal) => Promise<boolean>) {
    if (this.started || !this.active) return;
    this.started = true;
    if (this.target.signal.aborted) return this.lost();
    this.target.signal.addEventListener('abort', this.lost, { once: true });
    try {
      await this.validate();
      if (!(await confirm(this.lifetime.signal))) return this.finish('stopped', '已取消，没有执行验收。');
      await this.validate();
      this.authorized = true;
      await this.automatic();
    } catch {
      this.finish('incomplete', '无法确认本次试运行窗口，请在原项目重新启动。');
    }
  }

  private async validate() {
    this.lifetime.signal.throwIfAborted();
    await this.target.validate();
    this.lifetime.signal.throwIfAborted();
    this.target.signal.throwIfAborted();
  }

  private async automatic() {
    await this.target.probe.takeover(false);
    await this.validate();
    this.report.phase = 'running';
    this.report.message = '正在检查本次试运行的窗口';
    this.next();
  }

  private next() {
    if (this.index === this.report.steps.length) {
      this.finish('passed', this.report.steps.length === 1 ? '窗口已就绪，尚未验证其他功能。' : '所选步骤全部通过。');
      return;
    }
    this.timer = setTimeout(() => void this.perform(), pauseMs);
  }

  private interrupt() {
    clearTimeout(this.timer);
    this.action?.abort();
    this.action = undefined;
  }

  private finish(phase: EndState, message: string) {
    if (this.closing) return this.closing;
    this.target.signal.removeEventListener('abort', this.lost);
    this.lifetime.abort();
    this.interrupt();
    this.report.message = '正在结束验收，等待窗口交还操作权。';
    return (this.closing = this.release(phase, message));
  }

  private async release(phase: EndState, message: string) {
    if (!this.target.signal.aborted && this.authorized) {
      try {
        // The child must drain already dispatched actions before the renderer
        // advertises that it is safe to take over. The pipe has its own timeout.
        await this.target.probe.takeover(true);
      } catch {
        phase = 'incomplete';
        message = '未收到窗口停止确认。请关闭本次试运行，确认应用状态。';
      }
    }
    for (const step of this.report.steps) {
      if (step.state === 'pending') step.state = 'skipped';
      if (step.state === 'running') step.state = 'attention';
    }
    Object.assign(this.report, { phase, message, endedAt: Date.now() });
  }
  stop() {
    return this.finish('stopped', '已停止验收，应用可继续手动试用。');
  }

  async control(command: CheckCommand) {
    if (this.closing) return this.closing;
    if (command === 'stop') return this.stop();
    if (this.changing || this.report.phase === 'confirming') throw Error('请先完成当前确认。');
    const resume = command === 'resume';
    if (resume && this.report.phase === 'running') return;
    if (!resume && this.report.phase !== 'running') {
      // Pausing already acquired manual control. Let the user explicitly take
      // over from this state without unlocking the child or replaying a step.
      if (command === 'takeover' && this.report.phase === 'paused') {
        this.report.phase = 'manual';
        this.report.message = '已交给你操作，完成后点「继续」。';
      }
      return;
    }
    this.changing = true;
    try {
      if (resume) {
        await this.validate();
        await this.automatic();
      } else {
        this.interrupt();
        const step = this.report.steps[this.index];
        if (step?.state === 'running') step.state = 'attention';
        await this.target.probe.takeover(true);
        if (this.closing) return this.closing;
        this.report.phase = command === 'pause' ? 'paused' : 'manual';
        this.report.message =
          command === 'pause'
            ? '已暂停，继续后重新核对窗口。'
            : '已交给你操作。完成后点「继续」，已发出的操作不会重复。';
      }
    } catch {
      return this.finish('incomplete', '窗口已变化或未能交接操作权，请手动检查。');
    } finally {
      this.changing = false;
    }
  }

  private isManual() {
    return this.report.phase === 'manual';
  }

  private async perform() {
    if (this.closing || this.report.phase !== 'running') return;
    const step = this.report.steps[this.index];
    const controller = (this.action = new AbortController());
    const { signal } = controller;
    const startedAt = Date.now();
    step.state = 'running';
    const deadline = setTimeout(() => {
      if (signal.aborted) return;
      step.elapsedMs = Date.now() - startedAt;
      step.actual = '等待窗口响应超时。';
      this.finish('incomplete', '检查超时，请手动检查应用。');
    }, timeout);
    try {
      await this.validate();
      signal.throwIfAborted();
      const { action, target, expected } = step;
      const verify = this.verifyOnly;
      // Set before issuing an action. A takeover may race the reply from the child.
      this.verifyOnly = true;
      const result = await this.target.probe.check({ action, target, expected }, verify, signal);
      signal.throwIfAborted();
      await this.validate();
      signal.throwIfAborted();
      step.elapsedMs = Date.now() - startedAt;
      step.actual = redact(result.actual).slice(0, 300);
      if (result.state === 'manual') {
        clearTimeout(deadline);
        await this.control('takeover');
        if (!this.closing && this.isManual())
          this.report.message = step.actual + ' 请手动处理后点「继续」，只复核本步结果。';
        return;
      }
      if (result.state !== 'passed' && result.state !== 'failed') {
        this.finish('incomplete', '无法可靠核对本步，请手动检查。');
        return;
      }
      if (this.report.capture) await this.capture(step, signal);
      signal.throwIfAborted();
      step.state = result.state;
      if (result.state === 'failed') {
        this.finish('failed', '检查未通过，后续步骤已跳过。');
        return;
      }
      this.action = undefined;
      this.index++;
      this.verifyOnly = false;
      this.next();
    } catch {
      if (!signal.aborted) {
        step.actual = '无法确认原窗口、应用状态或权限。';
        this.finish('incomplete', '窗口不可用或已变更，请手动检查。');
      }
    } finally {
      clearTimeout(deadline);
    }
  }

  private async capture(step: DesktopStep, signal: AbortSignal) {
    let image: Uint8Array | undefined;
    try {
      image = await this.target.probe.capture(signal);
    } catch {
      /* Evidence is optional. */
    }
    signal.throwIfAborted();
    await this.validate();
    signal.throwIfAborted();
    if (image && isWindowPng(image) && this.bytes + image.byteLength <= 16 * 1024 * 1024) {
      const id = randomUUID();
      this.bytes += image.byteLength;
      this.shots.set(id, new Uint8Array(image));
      step.shot = id;
    } else {
      step.actual += ' 未保存截图，请手动核对。';
    }
  }
}

function isWindowPng(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 33 || bytes.byteLength > 8 * 1024 * 1024) return false;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || buf.toString('ascii', 12, 16) !== 'IHDR')
    return false;
  const pixels = buf.readUInt32BE(16) * buf.readUInt32BE(20);
  return pixels > 0 && pixels <= 8_000_000;
}
